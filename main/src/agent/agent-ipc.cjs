'use strict';
// Experimental and off by default (Settings › Agent). Nothing starts, and no program is looked for, until it is on.
const { app, ipcMain } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const shared = require('../app/shared.cjs');
const { dlog } = require('../app/debug-log.cjs');
const { openExternalHttps } = require('../app/security.cjs');
const { RENDERER_DIR } = require('../app/constants.cjs');
const overlays = require('../windowing/overlays.cjs');
const { INSTRUCTIONS } = require('./prompt.cjs');
const { McpServer } = require('./mcp-server.cjs');
const { cleanPictures, gamePicture } = require('./pictures.cjs');
const { createTools } = require('./tools.cjs');
const { locate } = require('./providers/locate.cjs');
const { CodexProvider } = require('./providers/codex.cjs');
const { AntigravityProvider } = require('./providers/antigravity.cjs');
const { ClaudeProvider } = require('./providers/claude.cjs');
const { openInstaller } = require('./providers/console.cjs');

// chat = answers inside the app; the others open in the program's own window.
// Claude's chat waits for Anthropic's approval: only from the source, for the prototype that goes with the request. Never packaged.
const PROVIDERS = { codex: { Class: CodexProvider, chat: true }, antigravity: { Class: AntigravityProvider, chat: true }, claude: { Class: ClaudeProvider, chat: !app.isPackaged } };
const IDS = Object.keys(PROVIDERS);
const MAX_MESSAGE = 12_000;
const SIGN_IN_TIMEOUT_MS = 5 * 60 * 1000;

const running = new Map();
let server = null;
let answering = null;
let syncing = false;

const settings = () => shared.config?.agent ?? {};
const enabled = () => settings().enabled === true;
const chosen = () => (IDS.includes(settings().provider) ? settings().provider : IDS[0]);
const refuse = (code) => ({ ok: false, code });

function appBuilds() {
  try {
    const list = JSON.parse(fs.readFileSync(path.join(RENDERER_DIR, 'data', 'builds.json'), 'utf8'));
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}

function mcp() {
  server ??= new McpServer({
    version: app.getVersion(),
    instructions: INSTRUCTIONS,
    onCall: (name) => dlog('agente: ferramenta', { nome: name.slice(0, 40) }),
    tools: createTools({
      dlog,
      config: () => shared.config ?? {},
      log: () => shared.game.player ?? { character: '', level: null },
      characterStage: () => require('../character/character-ipc.cjs').characterStage(),
      upgraderProfile: require('../character/character-profile.cjs').characterProfile,
      loadBuilds: () => require('../follow/follow-store.cjs').loadAll(),
      appBuilds,
      pob: shared.pobWorker,
      searchUpgrades: (o) => require('../pob/pob-ipc.cjs').searchUpgrades(o),
      trade: shared.trade,
      // Only while an answer is being written in the chat: Claude's own window has no picker.
      pickCharacter: (name) => {
        if (!answering) return false;
        overlays.send(shared.mainWin, 'agent:event', { type: 'pick-character', name });
        return true;
      },
    }),
  });
  return server.start();
}

// The program is looked for again each time: the player may have just installed it.
function provider(id = chosen()) {
  const exe = locate(id);
  if (!exe) return null;
  let p = running.get(id);
  if (!p) {
    p = new PROVIDERS[id].Class({ dir: path.join(app.getPath('userData'), 'agent', id), mcp, openUrl: openExternalHttps, dlog });
    running.set(id, p);
  }
  p.exe = exe;
  return p;
}

async function state() {
  const id = chosen();
  const base = { provider: id, chat: PROVIDERS[id].chat, installed: false, signedIn: false, plan: '', failed: false };
  if (!enabled()) return base;
  const p = provider(id);
  if (!p) return base;
  try {
    return { ...base, installed: true, ...(await p.status()) };
  } catch (err) {
    dlog('agente: programa não respondeu', { provedor: id, msg: String(err?.message || err).slice(0, 120) });
    return { ...base, installed: true, failed: true };
  }
}

async function withProvider(run) {
  if (!enabled()) return refuse('off');
  const id = chosen();
  const p = provider(id);
  if (!p) return refuse('not-installed');
  try {
    return await run(p, id);
  } catch (err) {
    dlog('agente: falhou', { provedor: id, msg: String(err?.message || err).slice(0, 120) });
    return refuse('provider');
  }
}

function send(text, pictures, emit) {
  const message = String(text ?? '').trim();
  if (!message) return refuse('empty');
  if (message.length > MAX_MESSAGE) return refuse('too-long');
  if (answering) return refuse('busy');
  const images = cleanPictures(pictures);
  if (!images) return refuse('bad-image');
  if (!PROVIDERS[chosen()].chat) return refuse('no-chat');
  return withProvider(async (p) => {
    answering = p;
    try {
      return await p.send(message, emit, images);
    } finally {
      answering = null;
    }
  });
}

// One picture for one click (or for one message, with that option on). It goes to the page, and from there only with the message.
async function picture() {
  if (!enabled()) return refuse('off');
  try {
    const image = await gamePicture({ capture: () => require('../rewards-scan/rewards-scan.cjs').captureGame(), windows: overlays.appWindows });
    return image ? { ok: true, image } : refuse('no-game');
  } catch (err) {
    dlog('agente: foto do jogo falhou', { msg: String(err?.message || err).slice(0, 120) });
    return refuse('no-game');
  }
}

// The maker's own installer, in a window the player follows; it runs only on this click.
async function install() {
  if (!enabled()) return refuse('off');
  const id = chosen();
  dlog('agente: instalador aberto', { provedor: id });
  const opened = await openInstaller(id, path.join(app.getPath('userData'), 'agent', id)).catch(() => false);
  return opened ? { ok: true } : refuse('provider');
}

async function sync(opts) {
  // A click of the player works even with the automatic sync off.
  if (settings().sync !== true && opts?.silent === true) return refuse('off');
  if (syncing) return refuse('busy');
  syncing = true;
  try {
    const { syncCharacter } = require('./ninja-sync.cjs');
    const res = await syncCharacter(
      { account: settings().account, name: opts?.name, newerThan: Number(opts?.newerThan) || 0, silent: opts?.silent === true },
      { pageFetch: require('../follow/page-window.cjs').pageFetch, save: (code) => require('../character/character-ipc.cjs').importCharacter(code) },
    );
    // Only the outcome: account and character names stay out of the log.
    dlog('poe.ninja: personagem', res.ok ? { ok: true } : { code: res.code });
    return res;
  } finally {
    syncing = false;
  }
}

function characters(opts) {
  if (!enabled()) return refuse('off');
  return require('./ninja-sync.cjs').listCharacters({ account: opts?.account, silent: opts?.silent === true }, { pageFetch: require('../follow/page-window.cjs').pageFetch });
}

function closeAll() {
  for (const p of running.values()) p.close();
  running.clear();
  server?.stop();
  server = null;
}

// Turned off, or another program picked: what was running ends now.
function onConfig(prev) {
  const was = prev?.agent ?? {};
  if (was.enabled === true && !enabled()) return closeAll();
  if (was.provider !== settings().provider && answering) answering.stop?.();
}

function registerAgentIpc() {
  ipcMain.handle('agent:state', () => state());
  ipcMain.handle('agent:sign-in', () => withProvider(async (p) => ((await p.signIn(SIGN_IN_TIMEOUT_MS)) ? { ok: true } : refuse('sign-in'))));
  ipcMain.handle('agent:sign-out', () => withProvider(async (p) => (p.signOut ? (await p.signOut(), { ok: true }) : refuse('no-chat'))));
  ipcMain.handle('agent:send', (_e, text, pictures) => send(text, pictures, (ev) => overlays.send(shared.mainWin, 'agent:event', ev)));
  ipcMain.handle('agent:game-picture', () => picture());
  ipcMain.on('agent:stop', () => answering?.stop());
  ipcMain.on('agent:new-chat', () => running.get(chosen())?.reset?.());
  ipcMain.handle('agent:install', () => install());
  ipcMain.handle('agent:open-window', () => withProvider(async (p) => (p.open && (await p.open()) ? { ok: true } : refuse('provider'))));
  ipcMain.handle('agent:characters', (_e, opts) => characters(opts && typeof opts === 'object' ? opts : {}));
  ipcMain.handle('agent:sync', (_e, opts) => sync(opts && typeof opts === 'object' ? opts : {}));
}

Object.assign(exports, { registerAgentIpc, onConfig, closeAll });
