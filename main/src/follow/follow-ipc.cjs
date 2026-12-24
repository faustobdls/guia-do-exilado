'use strict';
// Minha build tab: import, the followed build and the player's stage levels. Replies are FollowReply (never throws over IPC).
// Its PoB file, when it has one, is the one Caps and Alt+T read, and the Upgrader can use it too.
const fs = require('node:fs');
const path = require('node:path');
const { app, ipcMain, shell } = require('electron');
const shared = require('../app/shared.cjs');
const { dlog } = require('../app/debug-log.cjs');
const { tr } = require('../app/lang.cjs');
const { isPobXml } = require('../pob/pob-build-data.cjs');
const { pobXmlOf, withPobXml } = require('./pob-follow.cjs');
const followPob = require('./follow-pob.cjs');
// Loaded on use: it needs a running Electron app, and this module also loads in plain Node checks.
const overlays = () => require('../windowing/overlays.cjs');
const buildFile = require('./build-file.cjs');
const store = require('./follow-store.cjs');
const library = require('./follow-library.cjs');
const { importBuild, silentDeps } = require('./follow-import.cjs');
const { canRefresh, classifyInput } = require('./import-input.cjs');
const { FollowError, fail, toReply } = require('./follow-errors.cjs');
const { CHARACTER_PROFILE_ID } = require('../character/character-profile.cjs');

const MAX_POB_BYTES = 16 * 1024 * 1024;
const WATCH_MS = 1500;
// poe.ninja asks apps not to hammer its character pages: one refresh per click, with a gap.
const REFRESH_GAP_MS = 30000;
// Check-on-start waits for the app to settle (log reading, overlays) before going online.
const START_CHECK_DELAY_MS = 8000;
// Longest name of an Upgrader build (pob.service.ts).
const MAX_PROFILE_NAME = 50;

let importing = false;
let lastRefresh = 0;
let pobDir = '';
let watched = '';
let lastBuildFile = '';
// Bumped by stop: an import that was already running does not bring the build back.
let generation = 0;

function activeId() {
  return String(shared.config?.follow?.activeId || '');
}

const character = () => library.readLibrary(shared.config?.follow).character;

function setFollow(follow) {
  if (JSON.stringify(follow) === JSON.stringify(shared.config?.follow)) return;
  shared.config = { ...shared.config, follow };
  shared.configStore.write(shared.config);
  overlays().broadcastConfig();
}

// The build followed by the character on screen.
const setActiveId = (id) => setFollow(library.setActive(shared.config?.follow, character(), id));

let adopted = false;

// The library is also the Upgrader's list. The first read of each run brings in what only the Upgrader had
// (builds added there before the lists were one, or whose file could not be read last time).
function libraryView() {
  if (!adopted) {
    adopted = true;
    adoptProfiles();
  }
  return library.libraryView(shared.config?.follow, store.loadAll());
}

function sendLibrary() {
  overlays().send(shared.mainWin, 'follow:library-changed', libraryView());
}

function changed(build) {
  overlays().send(shared.mainWin, 'follow:changed', build);
  sendLibrary();
}

// Changes come only from the main window (overlays only read).
function fromMain(e) {
  return Boolean(
    shared.mainWin &&
      !shared.mainWin.isDestroyed() &&
      e.sender === shared.mainWin.webContents &&
      e.senderFrame === shared.mainWin.webContents.mainFrame,
  );
}

async function reply(work) {
  try {
    return { ok: true, data: await work() };
  } catch (err) {
    // Only the error code goes to the log: links can carry account and character names.
    dlog('seguir build: falha', { code: err instanceof FollowError ? err.code : 'error' });
    return toReply(err);
  }
}

const pobProfiles = () => (Array.isArray(shared.config?.pob?.profiles) ? shared.config.pob.profiles : []);

// null when the file is gone, not allowed or not a PoB build.
function readPob(xmlPath) {
  if (!followPob.pobPathAllowed(xmlPath, pobProfiles(), pobDir)) return null;
  try {
    const st = fs.statSync(xmlPath);
    if (st.size > MAX_POB_BYTES) return null;
    const xml = fs.readFileSync(xmlPath, 'utf8');
    return isPobXml(xml) ? { xml, mtimeMs: st.mtimeMs } : null;
  } catch {
    return null;
  }
}

// Every Upgrader build gets a place in the library, under "no character"; one that cannot be read stays as it was.
function adoptProfiles() {
  const saved = store.loadAll();
  let added = 0;
  for (const p of pobProfiles()) {
    // The player's own character is not a build to follow.
    if (!p?.id || !p.xmlPath || p.id === CHARACTER_PROFILE_ID) continue;
    const mine = saved.filter((b) => b.pob?.profileId === p.id);
    if (mine.length) {
      // Name typed in the Upgrader's old list: the library had its own.
      const [b] = mine;
      const typed = mine.length === 1 && !b.renamed && b.name && p.name !== b.name.slice(0, MAX_PROFILE_NAME);
      const named = typed && store.withName(b, p.name);
      if (named) store.saveBuild(named);
      continue;
    }
    const pob = readPob(p.xmlPath);
    if (!pob || !store.hasRoom('')) continue;
    try {
      const importedAt = Number.isFinite(p.updatedAt) ? p.updatedAt : Date.now();
      if (store.saveBuild(followPob.fromProfile(p, pob.xml, { id: store.newId(), importedAt, mtimeMs: pob.mtimeMs }))) added++;
    } catch {
      /* not a build the app can read */
    }
  }
  if (added) dlog('seguir build: builds do Upgrader na biblioteca', { quantas: added });
}

const pobFileName = (id) => `follow-${id}.xml`;

const MAX_EDITED = 3;

// What the player changed in PoB2 stays beside the new file: the last few versions.
function keepEdited(id, xmlPath) {
  const pob = store.loadBuild(id)?.pob;
  if (!pob || !fs.existsSync(xmlPath) || (!pob.edited && fs.statSync(xmlPath).mtimeMs === pob.mtimeMs)) return;
  const prefix = `follow-${id}.old-`;
  fs.copyFileSync(xmlPath, path.join(pobDir, `${prefix}${Date.now()}.xml`));
  const kept = fs.readdirSync(pobDir).filter((f) => f.startsWith(prefix)).sort();
  for (const f of kept.slice(0, -MAX_EDITED)) fs.unlinkSync(path.join(pobDir, f));
}

// The imported PoB goes to the app's builds folder; the page then lists it in the saved builds (profile id = build id).
function withPobFile(build) {
  const xml = pobXmlOf(build);
  // Same cap as reading it back, so a written file is never refused later.
  if (!xml || !pobDir || Buffer.byteLength(xml, 'utf8') > MAX_POB_BYTES) return build;
  try {
    fs.mkdirSync(pobDir, { recursive: true });
    const xmlPath = path.join(pobDir, pobFileName(build.id));
    keepEdited(build.id, xmlPath);
    fs.writeFileSync(xmlPath, xml, 'utf8');
    return { ...build, pob: { profileId: build.id, xmlPath, mtimeMs: fs.statSync(xmlPath).mtimeMs } };
  } catch (err) {
    dlog('seguir build: PoB não gravado', { code: err?.code || 'erro' });
    return build;
  }
}

function follow(build) {
  generation++;
  if (!store.hasRoom(build.id)) fail('full');
  if (!store.saveBuild(build)) fail('invalid');
  // Opening a build also shows its character.
  const follow = library.selectCharacter(shared.config?.follow, build.character) ?? library.selectCharacter(shared.config?.follow, '');
  setFollow(library.setActive(follow, follow.character, build.id));
  changed(build);
  watchPob(build);
  return build;
}

// The same link imported again by the same character updates that build (same id); typed start levels and names stay.
// Another character gets its own copy. target = the saved build being updated, when there is one.
function sameAsSaved(build, owner = character(), target = null) {
  if (target) return keepPlayerChanges(build, target);
  const url = build.source.url;
  // A planner link that carries the whole build keeps only the site address: it does not say which build it is.
  const known =
    url && !classifyInput(url).error
      ? store.loadAll().find((b) => b.source.url === url && b.source.kind === build.source.kind && library.sameName(b.character, owner))
      : null;
  if (known) return keepPlayerChanges(build, known);
  const mine = withPobXml({ ...build, character: owner }, pobXmlOf(build));
  return url && !classifyInput(url).error ? asLinkedProfile(mine) : mine;
}

// An Upgrader build with this link that has no place in the library (full, for example): following it again reuses it.
function asLinkedProfile(build) {
  const inLibrary = new Set(store.loadAll().map((b) => b.pob?.profileId));
  const linked = (p) =>
    p?.sourceRef === build.source.url && p.id !== CHARACTER_PROFILE_ID && !inLibrary.has(p.id) && path.basename(String(p.xmlPath)) === pobFileName(p.id);
  const profile = pobProfiles().filter(linked).at(-1);
  if (!profile) return build;
  // Its record is only busy, or its file is not what the site gives (maybe edited in PoB2): a new entry, nothing is written over.
  if (store.loadBuild(profile.id, { busy: true }) === undefined) return build;
  if (fs.existsSync(profile.xmlPath) && readPob(profile.xmlPath)?.xml !== pobXmlOf(build)) return build;
  // Its name there is cut at 50.
  const name = profile.name && profile.name !== build.name.slice(0, MAX_PROFILE_NAME) ? profile.name : build.name;
  return withPobXml({ ...build, id: profile.id, name }, pobXmlOf(build));
}

function keepPlayerChanges(build, known) {
  const mine = new Map(known.stages.map((s) => [s.id, s]));
  const stages = build.stages.map((s) => {
    const old = mine.get(s.id);
    return old ? { ...s, userLevel: old.userLevel ?? s.userLevel, skipped: old.skipped === true } : s;
  });
  return withPobXml({ ...build, ...followPob.ownedBy(known), id: known.id, name: known.name || build.name, stages }, pobXmlOf(build));
}

async function importAndFollow(input, deps, target = null) {
  if (importing) fail('busy');
  importing = true;
  const started = generation;
  const owner = character();
  try {
    const imported = sameAsSaved(await importBuild(input, deps), owner, target);
    // Checked before writing the PoB file, so a cancelled import leaves nothing behind.
    if (started !== generation) fail('cancelled');
    if (!store.hasRoom(imported.id)) fail('full');
    const build = withPobFile(imported);
    follow(build);
    dlog('seguir build: importada', { fonte: build.source.kind, etapas: build.stages.length, pob: Boolean(build.pob) });
    return build;
  } finally {
    importing = false;
  }
}

// Builds from a link, not changed by the player in PoB2; pasted codes and Upgrader builds update from their file.
function checksOnStart(build) {
  return Boolean(build?.source?.url) && !build.pob?.edited && !classifyInput(build.source.url).error;
}

// Key order differs between a fresh import and the saved file: compared with sorted keys.
const sorted = (v) =>
  Array.isArray(v) ? v.map(sorted) : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, sorted(v[k])])) : v;
const contentOf = (b) => JSON.stringify(sorted([b.name, b.className, b.ascendancy, b.notes, b.stages]));

// App start: the followed build is imported again from its link without any window; a failure keeps the saved one.
// Catches site updates and importer fixes (e.g. weapon set points) without "stop and follow again".
async function checkOnStart() {
  const before = activeBuild();
  if (!checksOnStart(before) || importing) return;
  const started = generation;
  lastRefresh = Date.now();
  try {
    const fresh = sameAsSaved(await importBuild(before.source.url, silentDeps()), before.character, before);
    // A build the player is importing right now wins: following this one would cancel it.
    if (importing || started !== generation || activeId() !== before.id || fresh.id !== before.id) return;
    if (contentOf(fresh) === contentOf(before)) return dlog('seguir build: conferida ao abrir, sem mudança', { fonte: before.source.kind });
    // The PoB XML is tied to the object it came with: the copy must carry it, or the build loses its PoB file.
    const build = withPobFile(withPobXml({ ...fresh, importedAt: before.importedAt }, pobXmlOf(fresh)));
    follow(build);
    dlog('seguir build: atualizada ao abrir', { fonte: build.source.kind, etapas: build.stages.length });
  } catch (err) {
    dlog('seguir build: conferência ao abrir falhou, mantida a salva', { code: err instanceof FollowError ? err.code : 'error' });
  }
}

// Update button (poe.ninja character): the same link imported again; changed = the PoB the site gives is different now.
async function refreshActive() {
  const before = activeBuild();
  if (!before) fail('not-found');
  if (!canRefresh(before)) fail('unsupported');
  if (importing) fail('busy');
  if (Date.now() - lastRefresh < REFRESH_GAP_MS) fail('wait');
  lastRefresh = Date.now();
  const oldXml = (before.pob && readPob(before.pob.xmlPath)?.xml) || '';
  const build = await importAndFollow(before.source.url, undefined, before);
  const newXml = (build.pob && readPob(build.pob.xmlPath)?.xml) || '';
  return { build, changed: !oldXml || oldXml !== newXml };
}

// Build added from a PoB file: it goes to the character on screen and is followed (the same saved build when it has this file).
function followProfile(profileId) {
  const id = String(profileId || '');
  // The player's own character is never followed: stop would leave it as the followed build.
  if (id === CHARACTER_PROFILE_ID) fail('invalid');
  const profile = pobProfiles().find((p) => p && p.id === id && p.xmlPath);
  if (!profile) fail('not-found');
  const pob = readPob(profile.xmlPath);
  if (!pob) fail('invalid');
  const owner = character();
  const known = store.loadAll().find((b) => b.pob?.profileId === id && library.sameName(b.character, owner));
  let build;
  if (!known) build = followPob.fromProfile(profile, pob.xml, { id: store.newId(), importedAt: Date.now(), mtimeMs: pob.mtimeMs, character: owner });
  else if (known.pob.mtimeMs === pob.mtimeMs && known.pob.xmlPath === profile.xmlPath) build = known;
  else {
    const read = followPob.refreshFromXml({ ...known, pob: { ...known.pob, xmlPath: profile.xmlPath } }, pob.xml, pob.mtimeMs);
    // Changed in PoB2 while it was not the followed one: the check on app start must not undo it.
    build = known.pob.mtimeMs === pob.mtimeMs ? read : { ...read, pob: { ...read.pob, edited: true } };
  }
  // Renamed in the saved builds (its name there is cut at 50); a name typed in the library wins.
  const renamed = profile.name && !build.renamed && profile.name !== build.name.slice(0, MAX_PROFILE_NAME);
  return follow(renamed ? { ...build, name: profile.name } : build);
}

const unlink = (build) => {
  const unlinked = { ...build, pob: null };
  store.saveBuild(unlinked);
  return unlinked;
};

// The PoB file was edited (PoB2): stages read again, typed levels kept. A deleted file drops the Upgrader link.
function refreshed(build) {
  if (!build?.pob) return build;
  const file = build.pob.xmlPath;
  if (!followPob.pobPathAllowed(file, pobProfiles(), pobDir)) return unlink(build);
  let mtimeMs;
  try {
    mtimeMs = fs.statSync(file).mtimeMs;
  } catch (err) {
    return err?.code === 'ENOENT' ? unlink(build) : build;
  }
  if (mtimeMs === build.pob.mtimeMs) return build;
  // Unreadable now (PoB2 still saving it): the next change tries again.
  const pob = readPob(file);
  if (!pob) return build;
  try {
    const read = followPob.refreshFromXml(build, pob.xml, pob.mtimeMs);
    const next = { ...read, pob: { ...read.pob, edited: true } };
    store.saveBuild(next);
    dlog('seguir build: PoB editado, etapas lidas de novo', { etapas: next.stages.length });
    return next;
  } catch {
    return build;
  }
}

function watchPob(build) {
  const file = build?.pob?.xmlPath || '';
  if (file === watched) return;
  if (watched) fs.unwatchFile(watched);
  watched = file;
  if (!file) return;
  fs.watchFile(file, { interval: WATCH_MS }, () => {
    const before = store.loadBuild(activeId());
    const after = refreshed(before);
    if (after && after !== before) {
      changed(after);
      watchPob(after);
    }
  });
}

// A missing or damaged file stops following it; a file busy for a moment does not.
function activeBuild() {
  const id = activeId();
  if (!id) return null;
  const saved = store.loadBuild(id, { busy: true });
  if (saved === undefined) {
    dlog('seguir build: arquivo ocupado, mantida', { id });
    return null;
  }
  if (!saved) {
    setActiveId('');
    watchPob(null);
    return null;
  }
  const build = refreshed(saved);
  watchPob(build);
  return build;
}

// Caps on a gem and Alt+T: the followed build, one set per stage, opening on the stage of the character level.
function followBuildData() {
  const build = activeBuild();
  if (!build) {
    return { ok: false, code: 'NO_BUILD', error: tr('Você ainda não escolheu a sua build. Escolha uma na aba Build do guia.', 'You have not picked your build yet. Pick one in the Guide build tab.') };
  }
  const { publishedBuild, publishedStage, publishedBases } = require('../windowing/follow-window.cjs');
  const name = (n) => tr(`Etapa ${n}`, `Stage ${n}`);
  const data = followPob.toBuildData(followPob.inShownOrder(build, publishedBuild()), publishedStage(), name, publishedBases());
  return { ok: true, data: { ...data, treeSpecs: data.treeSpecs.map((t) => withTreeClass(t, build)) } };
}

// Mobalytics and Maxroll trees bring neither the tree version nor the class id: the newest PoB2 tree and the class name fill them.
function withTreeClass(spec, build) {
  if (spec.treeVersion && spec.classId) return spec;
  const res = require('../pob/pob2-data.cjs').treeJson(shared.config?.pob?.pobPath, spec.treeVersion);
  if (!res.ok) return spec;
  const out = { ...spec, treeVersion: spec.treeVersion || res.data.version };
  if (out.classId) return out;
  const fold = (v) => String(v || '').toLowerCase().replace(/[^a-z0-9]+/g, '');
  const cls = res.data.classes.find((c) => fold(c.name) === fold(build.className));
  if (!cls) return out;
  const asc = cls.ascendancies.findIndex((a) => fold(a.name) === fold(build.ascendancy) || fold(a.id) === fold(build.ascendancy));
  return { ...out, classId: cls.id, ascendClassId: asc >= 0 ? asc + 1 : 0 };
}

function setStageLevel(stageId, level) {
  const lv = level == null ? null : Number(level);
  if (lv !== null && !(Number.isInteger(lv) && lv >= 1 && lv <= 100)) fail('invalid');
  const build = activeBuild();
  if (!build) fail('not-found');
  const next = store.withStageLevel(build, String(stageId ?? ''), lv);
  if (!next) fail('not-found');
  if (!store.saveBuild(next)) fail('invalid');
  changed(next);
  return next;
}

function setStageSkip(stageId, skipped) {
  const build = activeBuild();
  if (!build) fail('not-found');
  const next = store.withStageSkip(build, String(stageId ?? ''), skipped === true);
  if (!next) fail('not-found');
  if (!store.saveBuild(next)) fail('invalid');
  changed(next);
  return next;
}

// The stage on screen as a Build Planner file in the game's folder. title = the name the page shows ("Etapa 2" when it has none).
function saveBuildFile(stageId, title) {
  const build = activeBuild();
  const stage = build?.stages.find((s) => s.id === String(stageId ?? ''));
  if (!stage) fail('not-found');
  if (!stage.tree && !stage.groups.length && !stage.items.length) fail('no-stage');
  const dir = require('../lootfilter/lootfilter-ipc.cjs').gameDir();
  if (!dir) fail('no-game');
  let saved;
  try {
    saved = buildFile.writeBuildFile(dir, build, stage, String(title ?? ''));
  } catch (err) {
    dlog('seguir build: arquivo do jogo não gravado', { code: err?.code || 'erro' });
    fail('not-saved');
  }
  lastBuildFile = saved.path;
  dlog('seguir build: arquivo do jogo gravado', { ...saved.counts, semId: saved.missing.passives, gemasFora: saved.missing.gems.length });
  return { fileName: saved.fileName, name: saved.file.name, counts: saved.counts, missing: saved.missing };
}

function showBuildFile() {
  if (!lastBuildFile) fail('not-found');
  if (fs.existsSync(lastBuildFile)) shell.showItemInFolder(lastBuildFile);
  else void shell.openPath(path.dirname(lastBuildFile));
  return true;
}

// Another character on screen: its own followed build (or none) takes over everywhere.
function showCharacter(follow) {
  if (!follow) fail('not-found');
  generation++;
  setFollow(follow);
  const build = activeBuild();
  if (!build) watchPob(null);
  changed(build);
  return libraryView();
}

const selectCharacter = (name) => showCharacter(library.selectCharacter(shared.config?.follow, name));

function addCharacter(name) {
  const follow = library.addCharacter(shared.config?.follow, name);
  if (!follow) fail(library.cleanName(name) ? 'full' : 'empty');
  return showCharacter(follow);
}

// The builds stay in the library, under "no character".
function removeCharacter(name) {
  const follow = library.removeCharacter(shared.config?.follow, name);
  if (!follow) fail('not-found');
  for (const b of store.loadAll()) {
    if (library.sameName(b.character, name) && !store.saveBuild({ ...b, character: '' })) fail('invalid');
  }
  return showCharacter(follow);
}

function savedBuild(id) {
  return store.loadBuild(String(id ?? '')) ?? fail('not-found');
}

function openBuild(id) {
  follow(savedBuild(id));
  // Read again when its PoB file changed while another build was followed.
  const build = activeBuild();
  changed(build);
  return libraryView();
}

function renameBuild(id, name) {
  const next = store.withName(savedBuild(id), name);
  if (!next) fail('empty');
  if (!store.saveBuild(next)) fail('invalid');
  if (next.id === activeId()) changed(next);
  else sendLibrary();
  return libraryView();
}

// Moved builds leave the character that had them; the new one only starts following it when the player opens it.
function moveBuild(id, name) {
  const build = savedBuild(id);
  const to = library.readLibrary(shared.config?.follow).characters.find((c) => library.sameName(c.name, name));
  if (!to) fail('not-found');
  if (library.sameName(build.character, to.name)) return libraryView();
  if (!store.saveBuild({ ...build, character: to.name })) fail('invalid');
  return dropFromCharacter(build.id);
}

function dropFromCharacter(id) {
  const wasActive = id === activeId();
  setFollow(library.forgetBuild(shared.config?.follow, id));
  if (wasActive) stop();
  else sendLibrary();
  return libraryView();
}

// profileId = its Upgrader settings, to be dropped too ('' when another build uses them).
function deleteBuild(id) {
  const build = savedBuild(id);
  if (!store.removeBuild(build.id)) fail('invalid');
  const profileId = build.pob?.profileId ?? '';
  const usedElsewhere = store.loadAll().some((b) => b.pob?.profileId === profileId);
  return { library: dropFromCharacter(build.id), profileId: usedElsewhere ? '' : profileId };
}

function stop() {
  generation++;
  setActiveId('');
  watchPob(null);
  changed(null);
}

function registerFollowIpc() {
  store.initFollowStore(path.join(app.getPath('userData'), 'follow'));
  pobDir = path.join(app.getPath('userData'), 'pob-builds');
  setTimeout(() => void checkOnStart(), START_CHECK_DELAY_MS);
  ipcMain.handle('follow:import', (e, input) =>
    fromMain(e) ? reply(() => importAndFollow(input)) : reply(() => fail('invalid')),
  );
  ipcMain.handle('follow:refresh', (e) => (fromMain(e) ? reply(refreshActive) : reply(() => fail('invalid'))));
  ipcMain.handle('follow:active', () => reply(async () => activeBuild()));
  ipcMain.handle('follow:stage-skip', (e, stageId, skipped) =>
    fromMain(e) ? reply(async () => setStageSkip(stageId, skipped)) : reply(() => fail('invalid')),
  );
  ipcMain.handle('follow:stage-level', (e, stageId, level) =>
    fromMain(e) ? reply(async () => setStageLevel(stageId, level)) : reply(() => fail('invalid')),
  );
  ipcMain.handle('follow:from-profile', (e, profileId) =>
    fromMain(e) ? reply(async () => followProfile(profileId)) : reply(() => fail('invalid')),
  );
  const fromMainOnly =
    (work) =>
    (e, ...args) =>
      fromMain(e) ? reply(async () => work(...args)) : reply(() => fail('invalid'));
  ipcMain.handle('follow:library', fromMainOnly(libraryView));
  ipcMain.handle('follow:character-select', fromMainOnly(selectCharacter));
  ipcMain.handle('follow:character-add', fromMainOnly(addCharacter));
  ipcMain.handle('follow:character-remove', fromMainOnly(removeCharacter));
  ipcMain.handle('follow:build-open', fromMainOnly(openBuild));
  ipcMain.handle('follow:build-rename', fromMainOnly(renameBuild));
  ipcMain.handle('follow:build-move', fromMainOnly(moveBuild));
  ipcMain.handle('follow:build-delete', fromMainOnly(deleteBuild));
  ipcMain.handle('follow:build-file', fromMainOnly(saveBuildFile));
  ipcMain.handle('follow:build-file-show', fromMainOnly(showBuildFile));
  ipcMain.handle('follow:stop', (e) => {
    if (fromMain(e)) stop();
  });
}

Object.assign(exports, { registerFollowIpc, followBuildData, activeBuild, checksOnStart, followProfile, sameAsSaved, keepPlayerChanges, stop });
