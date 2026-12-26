// Usage: npm run test:agent
// Experimental agent: poe.ninja sync, game tools, the local MCP server, and the Codex and Antigravity conversations with fake programs.
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { createRequire } from 'node:module';
import { collector, installTsHarness } from './fixtures/test-harness.mjs';

const { ok, same, done } = collector('agente');
const require = createRequire(import.meta.url);
const A = '../main/src/agent/';
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'exilado-agent-'));
const tick = (ms = 5) => new Promise((r) => setTimeout(r, ms));

// --- poe.ninja sync ---
const { accountSlug, listCharacters, pickCharacter, syncCharacter } = require(A + 'ninja-sync.cjs');
const { FollowError } = require('../main/src/follow/follow-errors.cjs');
same(['Fulano#1234', ' Fulano-1234 ', 'Fulano', 'a/b#1234', 'Fu lano#1234', '', null].map(accountSlug), ['Fulano-1234', 'Fulano-1234', '', '', '', '', ''], 'conta');
const T1 = '2026-12-20T00:00:00Z';
const T2 = '2026-12-24T00:00:00Z';
const LIST = [
  { name: 'Arqueira', level: 90, updated: T1, league: 'Velha', leagueUrl: 'velha' },
  { name: 'Arqueira', level: 40, updated: T2, league: 'Nova', leagueUrl: 'nova' },
  { name: 'Bruxa', level: 10, updated: T2, league: 'Nova', leagueUrl: 'nova' },
  null,
  { name: 5 },
];
same(pickCharacter([{ name: 'A', updated: 1 }, { name: 'a', updated: 2 }], 'A').updated, 2, 'nome repetido: o mais novo');
const calls = [];
const site = (over = {}) => ({
  pageFetch: async (_s, page, api, opts) => {
    calls.push([page, api, opts.silent]);
    if (over.fail) throw over.fail;
    if (api.includes('/api/profile/characters/')) return { status: over.list ?? 200, body: JSON.stringify(LIST) };
    return { status: 200, body: JSON.stringify({ charModel: { pathOfBuildingExport: over.code ?? 'CODIGO', updatedUtc: T2 } }) };
  },
  save: async (code) => (code === 'CODIGO' ? { ok: true, xmlPath: 'x.xml', meta: { level: 40, className: 'Ranger', ascendancy: 'Deadeye' } } : { ok: false, code: 'invalid' }),
});
const sync = (opts, over) => syncCharacter({ account: 'Fulano#1234', name: 'arqueira', newerThan: 0, silent: true, ...opts }, site(over));
const got = await sync();
same([got.ok, got.url, got.league, got.updated], [true, 'https://poe.ninja/poe2/profile/Fulano-1234/nova/character/Arqueira', 'Nova', Date.parse(T2)], 'personagem da liga atual');
ok(calls.length === 2 && calls.every((c) => c[2] === true), 'automático não abre a verificação do site');
calls.length = 0;
same([(await sync({ newerThan: Date.parse(T2) })).code, calls.length], ['same', 1], 'nada novo: não baixa de novo');
same((await sync({ name: 'Outro' })).code, 'no-character', 'personagem fora do site');
same((await sync({ account: 'Fulano' })).code, 'account', 'conta sem número');
same((await sync({ name: '' })).code, 'name', 'sem nome');
same((await sync({}, { list: 404 })).code, 'no-account', 'conta fora do site');
same((await sync({}, { list: 429 })).code, 'blocked', 'limite do site');
same((await sync({}, { code: ' ' })).code, 'no-character', 'sem código do PoB');
same((await sync({}, { code: 'ruim' })).code, 'invalid', 'código que não abre');
same((await sync({}, { fail: new FollowError('blocked') })).code, 'blocked', 'verificação do site');
same((await sync({}, { fail: new Error('x') })).code, 'network', 'erro qualquer');
same((await listCharacters({ account: 'Fulano#1234', silent: true }, site())).list.map((c) => [c.name, c.league]), [['Arqueira', 'Nova'], ['Bruxa', 'Nova']], 'seletor: um de cada nome, o mais novo');
same([(await listCharacters({ account: 'x' }, site())).code, (await listCharacters({ account: 'Fulano#1234' }, site({ list: 404 }))).code], ['account', 'no-account'], 'seletor: conta errada');

installTsHarness({ virtual: {}, only: {} });
const { knownSince, age, bestPick, mentioned } = await import('../renderer/src/web/agent/character-sync.ts');
const ninja = { profileId: 'character', pastedAt: 900, sourceUrl: 'https://poe.ninja/poe2/profile/F-1/nova/character/Arqueira', ninjaUpdated: 500 };
same([knownSince(ninja, 'arqueira'), knownSince(ninja, 'Bruxa'), knownSince({ ...ninja, sourceUrl: '' }, 'Bruxa'), knownSince(null, 'x'), knownSince({ ...ninja, profileId: '' }, 'x')], [500, 0, 900, 0, 0], 'colado à mão só perde para algo mais novo');
const three = [{ name: 'Arqueira' }, { name: 'Bruxa' }];
same([bestPick(three, 'bruxa', 'Arqueira'), bestPick(three, '', 'bruxa'), bestPick(three, '', 'Outra'), bestPick(three, 'Outra', 'Bruxa'), bestPick([], '', '')], ['Bruxa', 'Bruxa', 'Arqueira', '', ''], 'seletor: abre no personagem citado, senão no que está jogando');
same([mentioned(three, 'Qual a arma da bruxa?'), mentioned(three, 'Bruxaria?'), mentioned(three, '')], ['Bruxa', '', ''], 'seletor: nome na pergunta');
const H = 3_600_000;
same([0, 3, 47, 48, 80].map((h) => age(0, h * H)).map((a) => a.unit + a.n), ['now0', 'h3', 'h47', 'd2', 'd3'], 'idade dos dados');

// --- tools ---
const { createTools, TOOL_NAMES } = require(A + 'tools.cjs');
const stage = { title: '', items: [{ slot: 'ring1', name: 'Loath Nail', base: 'Ruby Ring', rarity: 'rare', mods: ['+30 to maximum Life'] }], groups: [{ enabled: true, gems: [{ name: 'Ice Shot', level: 20, support: false }] }], tree: { nodes: [1, 2] }, notes: '' };
const config = { price: { league: 'Nova' }, pob: { pobPath: 'P' }, follow: { activeId: 'b1' }, character: { sourceUrl: 'https://poe.ninja/poe2/profile/F-1/nova/character/Arqu%C3%A9ira', ascendancy: 'Deadeye', level: 90, pastedAt: 1, ninjaUpdated: 1000 } };
const asked = [];
let profile = { xmlPath: 'c.xml', context: 'MAP' };
const META = { slots: [{ slot_name: 'Ring 1', supported: true, equipped: { title: 'Loath Nail' } }, { slot_name: 'X', supported: false }], default_weights: [{ stat: 'FullDPS', weightMult: 1 }] };
const deps = {
  config: () => config,
  log: () => ({ character: 'Arqueira', level: 91 }),
  characterStage: async () => (profile ? stage : null),
  upgraderProfile: () => profile,
  loadBuilds: () => [{ id: 'b1', name: 'Build', className: 'Ranger', ascendancy: '', stages: [{ ...stage, title: 'Ato 1' }, { ...stage, title: 'Fim' }] }],
  appBuilds: () => [{ name: 'Guia', class: 'Shadow', links: [{ url: 'https://a' }] }],
  pob: {
    loadBuild: async (o) => (asked.push(o), { ok: true, data: { context: o.context, build: { build: { main_skill_identity: { skill_name: 'Ice Shot' } }, normalized: { offense: { primary_dps: 1234.6 }, defense: { ehp: 10, resists: { fire: 75 } }, resources: {} } } } }),
    evaluateItem: async (o) => (asked.push(o), { ok: true, data: { recommended_slot: 'Ring 1', slots: [{ pob_slot: 'Ring 1', presentation: { baseline_line: 'Loath Nail', verdict: 'UPGRADE', rows: [{ key: 'life', label: 'Life', cur: 100.04, cand: 90, percent_delta: -10.04, direction: 'negative' }], warnings: [] } }] } }),
    traderGetMeta: async () => ({ ok: true, data: META }),
  },
  searchUpgrades: async (o) => (asked.push(o), { ok: true, data: { league: o.league, equippedLabel: 'Loath Nail', total: 1, items: [{ name: 'Anel', price_label: '1 divine', price_div: 1, dps_delta: 10, card: { explicit_mods: [{ text: '+90 to maximum Life' }] } }] } }),
  trade: {
    leagues: async () => ({ list: [{ id: 'Nova' }, { id: 'Standard' }], suggested: 'Nova' }),
    ninja: async (_l, type) => (type === 'Currency' ? { rates: { exalted: 300 }, lines: { divine: { name: 'Divine Orb', value: 1 }, chaos: { name: 'Chaos Orb', value: 0.04 } } } : { lines: {} }),
  },
};
const tools = createTools(deps);
const call = async (name, args) => {
  const r = await tools.call(name, args);
  return r.isError ? r.text : JSON.parse(r.text);
};
ok(tools.list().every((t) => t.description && t.inputSchema.type === 'object' && t.annotations.readOnlyHint === true), 'toda ferramenta só lê e tem descrição');
same(tools.names(), TOOL_NAMES, 'nomes das ferramentas');
const me = await call('get_character');
same(me.name, 'Arquéira', 'nome do personagem');
same([me.class, me.league, me.items[0].name, me.skills[0][0].name, me.passive_points, me.playing_now.level], ['Deadeye', 'Nova', 'Loath Nail', 'Ice Shot', 2, 91], 'personagem');
same([(await call('get_stats', { context: 'BOSS' })).dps, asked.at(-1).context], [1235, 'BOSS'], 'números do PoB2');
same((await call('get_stats')).main_skill, 'Ice Shot', 'skill principal');
const tested = (await call('test_item', { item_text: 'Rarity: RARE\nAnel\nRuby Ring' })).slots[0];
same([tested.replaces, tested.changes], ['Loath Nail', [{ stat: 'Life', now: 100, with_item: 90, percent: -10 }]], 'testar item');
ok(/Ctrl\+C/.test(await call('test_item', { item_text: 'um anel' })), 'item sem texto completo');
same(await call('test_item', {}), 'Missing: item_text', 'argumento que falta');
same((await call('list_upgrade_slots')).length, 1, 'só slots pesquisáveis');
const up = await call('find_upgrades', { slot: 'ring 1', max_price: 5, league: 'nova' });
same([up.best[0].mods, asked.at(-1).slotName, asked.at(-1).maxPrice, asked.at(-1).maxPriceType, asked.at(-1).league], [['+90 to maximum Life'], 'Ring 1', 5, 'divine', 'Nova'], 'busca de upgrade');
ok(/Unknown slot/.test(await call('find_upgrades', { slot: 'X' })), 'slot que não existe');
ok(/Unknown league/.test(await call('find_upgrades', { slot: 'Ring 1', league: 'Outra' })), 'liga que não existe');
same((await call('get_price', { name: 'chaos orb' })).prices, [{ name: 'Chaos Orb', category: 'Currency', divine: 0.04, exalted: 12 }], 'preço');
ok(/Nothing called/.test(await call('get_price', { name: 'nada disso' })), 'sem preço');
same((await call('list_builds')).library[0].following, true, 'build seguida');
same([(await call('get_build', { id: 'b1' })).stage, (await call('get_build', { id: 'b1', stage: 1 })).title], [2, 'Ato 1'], 'etapa da build');
ok(/No build/.test(await call('get_build', { id: '../config' })), 'id que não existe');
same((await tools.call('rm', {})).isError, true, 'ferramenta que não existe');
profile = null;
ok(/no character/.test(await call('get_stats')) && /no character/.test(await call('get_character')), 'sem personagem: diz o que fazer');
const picks = [];
deps.pickCharacter = (name) => (picks.push(name), true);
ok(/right here in the chat/.test(await call('get_character')) && /right here in the chat/.test(await call('get_stats')), 'no chat: abre o seletor e manda parar');
profile = { xmlPath: 'c.xml' };
await call('choose_character', { name: 'ContagiGante' });
same((await call('get_character', { name: 'Outra' })).items, undefined, 'outro personagem: não responde com o equipamento errado');
same((await call('get_character', { name: 'arquéira' })).items.length, 1, 'mesmo personagem: responde');
same(picks, ['', '', 'ContagiGante', 'Outra'], 'seletor já no personagem citado');
delete deps.pickCharacter;
ok(/Meu personagem/.test(await call('choose_character')), 'fora do chat: diz aonde ir');

// --- MCP server ---
const { McpServer } = require(A + 'mcp-server.cjs');
const server = new McpServer({ version: '1', instructions: 'oi', tools });
const { url, token } = await server.start();
ok(/^http:\/\/127\.0\.0\.1:\d+\/mcp$/.test(url) && token.length >= 40, 'só neste computador, com chave');
const post = (body, headers = {}, method = 'POST') =>
  new Promise((resolve, reject) => {
    const req = http.request(url, { method, headers: { 'content-type': 'application/json', authorization: `Bearer ${token}`, ...headers } }, (res) => {
      let text = '';
      res.on('data', (c) => (text += c));
      res.on('end', () => resolve({ status: res.statusCode, json: text ? JSON.parse(text) : null }));
    });
    req.on('error', reject);
    req.end(method === 'POST' ? (typeof body === 'string' ? body : JSON.stringify(body)) : undefined);
  });
const rpc = (method, params, id = 1) => ({ jsonrpc: '2.0', id, method, params });
same((await post(rpc('initialize', { protocolVersion: '2025-06-18' }))).json.result.protocolVersion, '2025-06-18', 'versão do cliente');
same((await post(rpc('initialize', { protocolVersion: '1900-01-01' }))).json.result.protocolVersion, '2025-11-25', 'versão desconhecida');
same((await post({ jsonrpc: '2.0', method: 'notifications/initialized' })).status, 202, 'aviso não tem resposta');
same((await post(rpc('tools/list'))).json.result.tools.length, tools.names().length, 'lista de ferramentas');
same((await post(rpc('tools/call', { name: 'list_builds', arguments: {} }))).json.result.isError, false, 'chama ferramenta');
same((await post(rpc('outra'))).json.error.code, -32601, 'método que não existe');
same((await post('{')).status, 400, 'JSON quebrado');
same((await post(rpc('ping'), { authorization: 'Bearer errada' })).status, 401, 'chave errada');
same((await post(rpc('ping'), { host: 'evil.example' })).status, 403, 'outro endereço (DNS rebinding)');
same((await post(rpc('ping'), { origin: 'https://evil.example' })).status, 403, 'página da internet');
same((await post(null, {}, 'GET')).status, 405, 'só POST');
server.stop();
ok(await post(rpc('ping')).then(() => false, () => true), 'fechado: ninguém responde');

// --- fake programs ---
function fakeChild() {
  const c = new EventEmitter();
  c.stdout = new PassThrough();
  c.stdin = new PassThrough();
  c.killed = false;
  c.kill = () => {
    if (c.killed) return;
    c.killed = true;
    c.stdout.end();
    setImmediate(() => (c.emit('exit', null), c.emit('close', null)));
  };
  return c;
}
const PIC = { mime: 'image/jpeg', data: Buffer.from('foto').toString('base64') };
const mcp = async () => ({ url: 'http://127.0.0.1:5/mcp', token: 'segredo' });

const { CodexProvider } = require(A + 'providers/codex.cjs');
{
  const spawned = [];
  const heard = [];
  let child;
  let script = 'ok';
  let account = null;
  const say = (m) => child.stdout.write(JSON.stringify(m) + '\n');
  const spawnFn = (exe, args, opts) => {
    spawned.push({ exe, args, opts });
    child = fakeChild();
    let rest = '';
    child.stdin.on('data', (d) => {
      const lines = (rest + d).split('\n');
      rest = lines.pop();
      for (const l of lines) {
        const m = JSON.parse(l);
        heard.push(m);
        const reply = (result) => say({ id: m.id, result });
        if (m.method === 'initialize') reply({});
        if (m.method === 'account/read') reply({ account });
        if (m.method === 'account/login/start') {
          reply({ type: 'chatgpt', loginId: 'l', authUrl: script === 'bad-url' ? 'https://evil.example/x' : 'https://auth.openai.com/x' });
          if (script !== 'bad-url') setTimeout(() => say({ method: 'account/login/completed', params: { loginId: 'l', success: true } }), 5);
        }
        if (m.method === 'thread/start') reply({ thread: { id: 't1' } });
        if (m.method === 'turn/interrupt') {
          reply({});
          say({ method: 'turn/completed', params: { threadId: 't1', turn: { id: 'u1', status: 'interrupted' } } });
        }
        if (m.method === 'turn/start') {
          reply({ turn: { id: 'u1' } });
          if (script === 'hang') return;
          say({ id: 900, method: 'item/commandExecution/requestApproval', params: { threadId: 't1' } });
          say({ method: 'item/started', params: { threadId: 't1', item: { type: 'mcpToolCall', tool: 'get_character' } } });
          say({ method: 'item/agentMessage/delta', params: { threadId: 'outra', itemId: 'z', delta: 'NÃO' } });
          // A letter cut in half between two chunks.
          const raw = Buffer.from(JSON.stringify({ method: 'item/agentMessage/delta', params: { threadId: 't1', itemId: 'a', delta: 'Olá' } }) + '\n');
          const cut = raw.indexOf(0xc3) + 1;
          child.stdout.write(raw.subarray(0, cut));
          child.stdout.write(raw.subarray(cut));
          say({ method: 'turn/completed', params: { threadId: 't1', turn: script === 'fail' ? { id: 'u1', status: 'failed', error: { message: 'limite' } } : { id: 'u1', status: 'completed' } } });
        }
      }
    });
    return child;
  };
  const opened = [];
  const p = new CodexProvider({ dir: path.join(tmp, 'codex'), mcp, openUrl: (u) => (opened.push(u), true), spawnFn, env: { OPENAI_API_KEY: 'k', PATH: 'p' } });
  p.exe = 'C:/codex.exe';
  same((await p.status()).signedIn, false, 'codex: sem conta');
  const { args, opts } = spawned[0];
  same([args[0], opts.env.OPENAI_API_KEY, opts.env.GUIA_AGENT_TOKEN, opts.env.CODEX_HOME], ['app-server', undefined, 'segredo', path.join(tmp, 'codex', 'home')], 'codex: pasta própria, sem chave da API');
  ok(!args.join(' ').includes('segredo'), 'codex: a chave local não aparece na linha de comando');
  for (const f of ['features.shell_tool=false', 'features.browser_use=false', 'sandbox_mode="read-only"', 'web_search="disabled"']) ok(args.includes(f), 'codex: ' + f);
  account = { type: 'apiKey' };
  same((await p.status()).signedIn, false, 'codex: chave da API não conta como plano');
  account = { type: 'chatgpt', planType: 'plus' };
  same([await p.signIn(500), opened], [true, ['https://auth.openai.com/x']], 'codex: login no navegador');
  same(await p.status(), { signedIn: true, plan: 'plus' }, 'codex: conta do ChatGPT');
  script = 'bad-url';
  ok(await p.signIn(50).then(() => false, () => true), 'codex: página de login estranha é recusada');
  same(opened.length, 1, 'codex: e não abre');
  script = 'ok';
  const events = [];
  same([await p.send('oi', (e) => events.push(e)), events], [{ ok: true }, [{ type: 'tool', name: 'get_character' }, { type: 'text', text: 'Olá', part: 'a' }]], 'codex: resposta');
  await tick();
  same(heard.find((m) => m.id === 900)?.result, { decision: 'decline' }, 'codex: comando sempre negado');
  const sent = [];
  const real = p.request.bind(p);
  p.request = (method, params) => (method === 'turn/start' && sent.push(params.input.map((i) => (i.path ? fs.readFileSync(i.path, 'utf8') : i.type))), real(method, params));
  await p.send('de novo', () => {}, [PIC]);
  same([sent[0], fs.readdirSync(path.join(tmp, 'codex', 'work'))], [['foto', 'text'], []], 'codex: imagem vai junto e o arquivo some depois');
  same(heard.filter((m) => m.method === 'thread/start').length, 1, 'codex: mesma conversa');
  p.reset();
  script = 'fail';
  same(await p.send('x', () => {}), { ok: false, code: 'provider', message: 'limite' }, 'codex: falha com o motivo');
  same(heard.filter((m) => m.method === 'thread/start').length, 2, 'codex: conversa nova');
  script = 'hang';
  let going = p.send('x', () => {});
  await tick();
  p.stop();
  same(await going, { ok: true, stopped: true }, 'codex: parar');
  going = p.send('x', () => {});
  await tick();
  child.kill();
  same((await going).code, 'closed', 'codex: programa fechou no meio');
  script = 'ok';
  same((await p.send('x', () => {})).ok, true, 'codex: abre de novo sozinho');
  p.close();
}

const { AntigravityProvider, SETTINGS } = require(A + 'providers/antigravity.cjs');
{
  const runs = [];
  const heard = [];
  let status = 1;
  let script = 'ok';
  const spawnFn = (_exe, args, opts) => {
    const c = fakeChild();
    runs.push({ args, opts, c });
    if (args[0] === 'login' || args[0] === 'logout') return setTimeout(() => c.emit('exit', args.includes('--status') ? status : 0), 2), c;
    const say = (m) => c.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...m }) + '\n');
    const update = (u, sessionId = 's1') => say({ method: 'session/update', params: { sessionId, update: u } });
    c.stdin.on('data', (d) => {
      for (const l of String(d).split('\n').filter(Boolean)) {
        const m = JSON.parse(l);
        heard.push(m);
        if (m.method === 'initialize') say({ id: m.id, result: { protocolVersion: 1 } });
        if (m.method === 'session/new') say({ id: m.id, result: { sessionId: 's1' } });
        if (m.method === 'session/cancel') say({ id: heard.findLast((x) => x.method === 'session/prompt').id, result: { stopReason: 'cancelled' } });
        if (m.method !== 'session/prompt' || script === 'hang') continue;
        if (script === 'fail') return say({ id: m.id, error: { code: 1, message: 'cota' } });
        const ask = (id, toolCall, sessionId = 's1', options = [{ optionId: 'nao', kind: 'reject_once' }, { optionId: 'sempre', kind: 'allow_always' }, { optionId: 'sim', kind: 'allow_once' }]) => say({ id, method: 'session/request_permission', params: { sessionId, toolCall, options } });
        const tool = (ServerName, ToolName, name = 'call_mcp_tool') => ({ name, rawInput: { ServerName, ToolName } });
        ask('p1', undefined);
        for (const n of TOOL_NAMES) ask('ok-' + n, tool('guia', n));
        ask('p2', tool('outro', 'get_stats'));
        ask('p3', tool('guia', 'apagar'));
        ask('p4', tool('guia', 'get_stats', 'run_command'));
        ask('p5', { name: 'read_file', title: 'get_stats', rawInput: { Path: 'get_stats' } });
        ask('p6', tool('guia', 'get_stats'), 'outra');
        ask('p7', tool('guia', 'get_stats'), 's1', [{ optionId: 'sempre', kind: 'allow_always' }]);
        update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'NÃO' } }, 'outra');
        update({ sessionUpdate: 'tool_call', name: 'read_file', args: { Path: 'x' } });
        update({ sessionUpdate: 'tool_call', name: 'call_mcp_tool', args: { ServerName: 'guia', ToolName: 'get_stats' } });
        update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Oi' } });
        say({ id: m.id, result: { stopReason: 'end_turn' } });
      }
    });
    return c;
  };
  const p = new AntigravityProvider({ dir: path.join(tmp, 'agy'), mcp, spawnFn, env: {} });
  p.exe = 'C:/agy.exe';
  same((await p.status()).signedIn, false, 'agy: sem conta');
  status = 0;
  same([(await p.status()).signedIn, await p.signIn(500)], [true, true], 'agy: login');
  same(JSON.parse(SETTINGS).permissions, { allow: ['mcp(guia/*)'], deny: ['command(*)', 'read_file(*)', 'write_file(*)', 'read_url(*)', 'execute_url(*)'] }, 'agy: só as ferramentas do jogo');
  const events = [];
  same([await p.send('olha', (e) => events.push(e), [PIC]), events], [{ ok: true }, [{ type: 'tool', name: 'get_stats' }, { type: 'text', text: 'Oi', part: '2' }]], 'agy: resposta');
  same([runs.at(-1).args[0], runs.at(-1).args[2]], ['--settings', 'acp'], 'agy: modo oficial, com as travas');
  await tick();
  const said = (id) => heard.find((m) => m.id === id)?.result?.outcome;
  for (const n of TOOL_NAMES) same(said('ok-' + n), { outcome: 'selected', optionId: 'sim' }, 'agy: ferramenta do Guia liberada: ' + n);
  for (const id of ['p1', 'p2', 'p3', 'p4', 'p5', 'p6', 'p7']) same(said(id), { outcome: 'cancelled' }, 'agy: o resto continua negado: ' + id);
  const prompts = () => heard.filter((m) => m.method === 'session/prompt').map((m) => m.params.prompt);
  same(prompts()[0][0], { type: 'image', mimeType: PIC.mime, data: PIC.data }, 'agy: imagem dentro da mensagem');
  const opened = heard.find((m) => m.method === 'session/new').params.mcpServers[0];
  same([opened.url, opened.headers[0].value], ['http://127.0.0.1:5/mcp', 'Bearer segredo'], 'agy: ferramentas ligadas');
  ok(!runs.at(-1).args.join(' ').includes('segredo') && !fs.readdirSync(path.join(tmp, 'agy', 'work')).length, 'agy: a chave local não vai para o disco nem para a linha de comando');
  await p.send('mais', () => {});
  same([prompts()[1], heard.filter((m) => m.method === 'session/new').length], [[{ type: 'text', text: 'mais' }], 1], 'agy: continua a conversa');
  p.reset();
  await p.send('outra', () => {});
  same(heard.filter((m) => m.method === 'session/new').length, 2, 'agy: conversa nova');
  script = 'fail';
  same(await p.send('x', () => {}), { ok: false, code: 'provider', message: 'cota' }, 'agy: falha com o motivo');
  script = 'hang';
  let going = p.send('x', () => {});
  await tick();
  p.stop();
  same(await going, { ok: true, stopped: true }, 'agy: parar');
  going = p.send('x', () => {});
  await tick();
  runs.at(-1).c.kill();
  same((await going).code, 'closed', 'agy: programa fechou no meio');
  script = 'ok';
  same((await p.send('x', () => {})).ok, true, 'agy: abre de novo sozinho');
  p.close();
}

const { ClaudeProvider, OPEN, LOGIN, MCP } = require(A + 'providers/claude.cjs');
const { installLines, openInstaller, INSTALLERS } = require(A + 'providers/console.cjs');
{
  const runs = [];
  let signed = false;
  const spawnFn = (exe, args, opts) => {
    runs.push({ exe, args, opts });
    const c = new EventEmitter();
    c.kill = () => undefined;
    const status = args.join(' ').includes('auth status');
    setImmediate(() => c.emit('exit', status && !signed ? 1 : 0));
    return c;
  };
  const dir = path.join(tmp, 'claude');
  const p = new ClaudeProvider({ dir, mcp, spawnFn, env: { SystemRoot: 'C:\\Windows' }, pollMs: 5 });
  p.exe = 'C:\\Users\\Zé & Cia\\claude.exe';
  same((await p.status()).signedIn, false, 'claude: sem conta');
  const waiting = p.signIn(2000);
  await tick(20);
  signed = true;
  same(await waiting, true, 'claude: login na janela dele, o app só espera');
  ok(/auth login/.test(fs.readFileSync(path.join(dir, 'work', 'login.cmd'), 'utf8')), 'claude: login do próprio Claude Code');
  signed = false;
  same(await p.signIn(30), false, 'claude: login que não termina');
  same(await p.open(), true, 'claude: abre a janela');
  const run = runs.at(-1);
  same([run.opts.env.GUIA_CLAUDE, run.opts.env.GUIA_AGENT_TOKEN], [p.exe, 'segredo'], 'claude: caminho e chave pelo ambiente');
  same(run.args.at(-1), '.\\claude.cmd', 'janela: roda mesmo onde o Windows não procura na pasta atual');
  const files = fs.readdirSync(path.join(dir, 'work')).map((f) => fs.readFileSync(path.join(dir, 'work', f), 'utf8')).join();
  ok(!runs.some((r) => r.args.join(' ').includes('Cia')) && !files.includes('Cia') && !files.includes('segredo') && !MCP.includes('segredo'), 'claude: nada do computador vira comando, nem a chave vai para o disco');
  ok(/--tools ""/.test(OPEN.join()) && /--strict-mcp-config/.test(OPEN.join()) && LOGIN.length, 'claude: só as ferramentas do jogo');
  const ipc = fs.readFileSync(new URL('../main/src/agent/agent-ipc.cjs', import.meta.url), 'utf8');
  ok(/claude: \{ Class: ClaudeProvider, chat: !app\.isPackaged \}/.test(ipc), 'claude: chat dentro do app só no protótipo local, nunca no instalador (falta o aceite da Anthropic)');
  {
    const ID = '0a1b2c3d-0000-4000-8000-00000000000a';
    const chats = [];
    let lines = [];
    const q = new ClaudeProvider({
      dir: path.join(tmp, 'claude-chat'),
      mcp,
      env: { SystemRoot: 'C:\\Windows', ANTHROPIC_API_KEY: 'k' },
      spawnFn: (exe, args, opts) => {
        if (/taskkill/.test(exe)) {
          chats.at(-1).c.kill();
          return new EventEmitter();
        }
        const c = fakeChild();
        c.pid = 7;
        const chat = { args: args.join(' '), opts, c, said: '' };
        chats.push(chat);
        c.stdin.on('data', (d) => (chat.said += d));
        if (lines) setImmediate(() => (lines.forEach((l) => c.stdout.write(JSON.stringify(l) + '\n')), c.kill()));
        return c;
      },
    });
    q.exe = 'C:\\claude.cmd';
    const se = (event) => ({ type: 'stream_event', event });
    lines = [
      se({ type: 'message_start', message: { id: 'm1' } }),
      se({ type: 'content_block_start', index: 0, content_block: { type: 'tool_use', name: 'mcp__guia__get_stats' } }),
      se({ type: 'message_start', message: { id: 'm2' } }),
      se({ type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: 'NÃO' } }),
      se({ type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: 'Oi' } }),
      { type: 'result', is_error: false, session_id: ID, result: 'Oi' },
    ];
    const events = [];
    same([await q.send('" & calc.exe', (e) => events.push(e), [PIC]), events], [{ ok: true }, [{ type: 'tool', name: 'get_stats' }, { type: 'text', text: 'Oi', part: 'm2:1' }]], 'claude: resposta');
    const first = chats[0];
    const content = JSON.parse(first.said).message.content;
    same(content[0], { type: 'image', source: { type: 'base64', media_type: PIC.mime, data: PIC.data } }, 'claude: imagem dentro da mensagem');
    same([content[1].text, first.args.includes('calc'), first.opts.env.ANTHROPIC_API_KEY], ['" & calc.exe', false, undefined], 'claude: mensagem nunca vira comando, e a chave da API não é usada');
    ok(/--tools ""/.test(first.args) && !/--resume/.test(first.args), 'claude: conversa nova, só com as ferramentas do jogo');
    await q.send('mais', () => {});
    same([/--resume %GUIA_CLAUDE_SESSION%/.test(chats[1].args), chats[1].opts.env.GUIA_CLAUDE_SESSION], [true, ID], 'claude: continua a conversa');
    q.reset();
    lines = [{ type: 'result', is_error: true, session_id: 'x & calc', result: 'limite' }];
    same([await q.send('x', () => {}), q.session], [{ ok: false, code: 'provider', message: 'limite' }, ''], 'claude: falha com o motivo, e id estranho não vale');
    lines = null;
    const going = q.send('x', () => {});
    await tick();
    q.stop();
    same(await going, { ok: true, stopped: true }, 'claude: parar');
  }
  p.close();
  same(await p.signIn(2000), false, 'claude: fechar o app encerra a espera');

  for (const id of ['codex', 'antigravity', 'claude']) ok(installLines(id).some((l) => l.includes(`irm ${INSTALLERS[id]} | iex`)), 'instalador oficial: ' + id);
  same(Object.values(INSTALLERS).map((u) => new URL(u).hostname), ['chatgpt.com', 'antigravity.google', 'claude.ai'], 'instaladores só dos sites oficiais');
  same(await openInstaller('codex', dir, { spawnFn, env: {} }), true, 'instalador abre numa janela');
}

// --- pictures ---
{
  const Module = require('node:module');
  const load = Module._load;
  const image = (size) => ({ isEmpty: () => !size, getSize: () => size, resize: (o) => image({ width: o.width, height: o.height }), toJPEG: () => Buffer.from(`${size.width}x${size.height}`) });
  Module._load = (name, ...rest) => (name === 'electron' ? { nativeImage: { createFromDataURL: (u) => image(u.includes('ruim') ? null : { width: 4000, height: 1000 }) } } : load(name, ...rest));
  const { cleanPictures, gamePicture } = require(A + 'pictures.cjs');
  Module._load = load;
  const png = 'data:image/png;base64,AAAA';
  same([cleanPictures(undefined), Buffer.from(cleanPictures([png])[0].data, 'base64').toString()], [[], '2000x500'], 'imagem grande diminui');
  same([['data:image/svg+xml;base64,AA'], ['C:/x.png'], ['data:image/png;base64,ruim'], [png, png, png, png, png], 'x', [5]].map(cleanPictures), [null, null, null, null, null, null], 'só imagem de verdade, e até 4');
  const log = [];
  const win = { isDestroyed: () => false, setContentProtection: (v) => log.push(v) };
  const shot = (capture) => gamePicture({ capture, windows: () => [win, null], wait: async () => log.push('espera') });
  ok((await shot(async () => (log.push('foto'), image({ width: 100, height: 50 })))).startsWith('data:image/jpeg;base64,'), 'foto do jogo');
  same(log, [true, 'espera', 'foto', false], 'foto sem as janelas do Guia na frente');
  same(await shot(async () => null), '', 'jogo fechado');
  await shot(async () => { throw new Error('x'); }).catch(() => undefined);
  same(log.at(-1), false, 'falhou: as janelas voltam a aparecer em gravações');
}

// --- which program runs ---
const { locate } = require(A + 'providers/locate.cjs');
{
  const bin = path.join(tmp, 'bin');
  const npm = path.join(tmp, 'roaming', 'npm', 'node_modules', '@openai', 'codex', 'vendor');
  fs.mkdirSync(bin);
  fs.mkdirSync(npm, { recursive: true });
  same(locate('codex', { PATH: bin }), '', 'programa que não existe');
  fs.writeFileSync(path.join(bin, 'agy.exe'), '');
  same([locate('antigravity', { PATH: bin }), locate('antigravity', { PATH: '.' })], [path.join(bin, 'agy.exe'), ''], 'só pasta completa do PATH');
  fs.writeFileSync(path.join(npm, 'codex.exe'), '');
  same(locate('codex', { PATH: bin, APPDATA: path.join(tmp, 'roaming') }), path.join(npm, 'codex.exe'), 'codex instalado pelo npm');
}

// --- settings and page ---
const { sanitizeConfig } = require('../main/src/app/security.cjs');
same(sanitizeConfig({ agent: { enabled: 'sim', provider: 'C:/mal.exe', sync: 1, account: ' A#1 ', extra: 1 } }, {}).agent, { enabled: false, provider: 'codex', sync: false, account: 'A#1' }, 'configuração estranha fica desligada');
const service = fs.readFileSync(new URL('../renderer/src/web/agent/agent.service.ts', import.meta.url), 'utf8');
const withEvent = new Function('m', 'ev', 'lastPart', /export function withEvent[^{]*\{([\s\S]*?)\n\}/.exec(service)[1]);
let m = { who: 'agent', text: '', tools: [] };
m = withEvent(m, { type: 'tool', name: 'a' }, '');
m = withEvent(m, { type: 'tool', name: 'a' }, '');
m = withEvent(m, { type: 'text', text: 'um', part: '1' }, '');
m = withEvent(m, { type: 'text', text: ' dois', part: '1' }, '1');
m = withEvent(m, { type: 'text', text: 'três', part: '2' }, '1');
same([m.text, m.tools], ['um dois\n\ntrês', ['a']], 'texto da resposta');
m = withEvent(withEvent(m, { type: 'pick-character', name: 'X' }, ''), { type: 'pick-character', name: '' }, '');
same(m.pick, { name: 'X' }, 'seletor na resposta');
const boldParts = new Function('text', /export function boldParts[^{]*\{ text: string; bold: boolean \}\[\] \{([\s\S]*?)\n\}/.exec(service)[1]);
same(boldParts('a **b** c 2**3'), [{ text: 'a ', bold: false }, { text: 'b', bold: true }, { text: ' c 2**3', bold: false }], 'negrito');
const defaults = fs.readFileSync(new URL('../renderer/src/web/background/config.service.ts', import.meta.url), 'utf8');
ok(/agent: \{ enabled: false, provider: 'codex', sync: false, account: '' \}/.test(defaults), 'tudo desligado por padrão');

fs.rmSync(tmp, { recursive: true, force: true });
done();
