// Usage: npm run test:security
import assert from 'node:assert/strict';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { isAllowedNavigation, stripTestEnv, redactSecrets, assertLiveSocketUrl, liveCookieHeader, sessionExpiry, KEEP_RENEW_S, KEEP_MAX_S } = require('../main/src/app/security.cjs');

let checked = 0;
let errors = 0;
const test = (name, fn) => {
  checked++;
  try {
    fn();
  } catch (err) {
    errors++;
    console.error(`FALHOU: ${name}\n  ${err.message}`);
  }
};

const RENDERER = path.join('C:\\', 'App', 'resources', 'app.asar', 'dist', 'guia-do-exilado', 'browser');
const rel = { packaged: true, rendererDir: RENDERER };
const dev = { packaged: false, rendererDir: RENDERER };
const fileUrl = (p) => pathToFileURL(p).toString();

// --- navigation ---
test('release: gde:// pages are allowed', () => {
  assert.equal(isAllowedNavigation('gde://overlay/index.html#/hud', rel), true);
  assert.equal(isAllowedNavigation('gde://item/index.html#/item', rel), true);
});
test('release: the built renderer folder is allowed', () => {
  assert.equal(isAllowedNavigation(fileUrl(path.join(RENDERER, 'index.html')) + '#/campanha', rel), true);
});
test('release: other files are refused', () => {
  assert.equal(isAllowedNavigation(fileUrl(path.join('C:\\', 'Users', 'x', 'Downloads', 'evil.html')), rel), false);
  assert.equal(isAllowedNavigation(fileUrl(RENDERER + '-evil\\index.html'), rel), false);
  assert.equal(isAllowedNavigation(fileUrl(path.join(RENDERER, '..', '..', 'evil.html')), rel), false);
});
test('release: local web servers, data: and the web are refused', () => {
  for (const url of ['http://localhost:4300/', 'http://127.0.0.1:47631/', 'http://[::1]:9999/', 'data:text/html,<script>1</script>', 'https://www.pathofexile.com/', 'javascript:alert(1)', 'not a url']) {
    assert.equal(isAllowedNavigation(url, rel), false, url);
  }
});
test('dev: the Angular dev server still works', () => {
  assert.equal(isAllowedNavigation('http://localhost:4300/#/campanha', dev), true);
  assert.equal(isAllowedNavigation('https://evil.example/', dev), false);
});

// --- test switches ---
test('release drops every test switch', () => {
  const env = { GDE_USER_DATA: 'x', GDE_FAKE_LIVE: '1', GDE_FAKE_VERSION: '0.1', GDE_FAKE_ELEVATED: '1', GDE_SNAPSHOT_DIR: 'x', GDE_SNAPSHOT_PRICE: '1', PATH: 'keep' };
  stripTestEnv(env);
  assert.deepEqual(env, { PATH: 'keep' });
});

// --- secrets in logs ---
const SID = 'a1b2c3d4e5f60718293a4b5c6d7e8f90';
test('cookie values are removed from log lines', () => {
  const lines = [
    `Cookie: POESESSID=${SID}; cf_clearance=abc.def-123`,
    `{"headers":{"cookie":"POESESSID=${SID}"}}`,
    `erro {"msg":"POESESSID=${SID} recusado"}`,
    `{"POESESSID":"${SID}"}`,
    `set-cookie: POESESSID=${SID}; path=/; secure`,
  ];
  for (const line of lines) {
    const out = redactSecrets(line);
    assert.ok(!out.includes(SID), out);
    assert.ok(!out.includes('abc.def-123'), out);
  }
});
test('signed tokens are removed', () => {
  const token = 'eyJhbGciOiJIUzI1NiJ9.' + 'x'.repeat(60);
  assert.ok(!redactSecrets(`{"hideout_token":"${token}"}`).includes(token));
  assert.ok(!redactSecrets(`GET /api/trade2/fetch/${token}?query=abc`).includes(token));
});
test('ordinary log lines are untouched', () => {
  const line = '{"path":"/api/trade2/search/poe2","ms":120,"status":200,"signed":true}';
  assert.equal(redactSecrets(line), line);
  assert.equal(redactSecrets('trade login: saiu {"site":true}'), 'trade login: saiu {"site":true}');
});

// --- live search socket ---
test('the socket only opens to the official live search', () => {
  assert.equal(assertLiveSocketUrl('wss://www.pathofexile.com/api/trade2/live/poe2/Standard/abc'), 'wss://www.pathofexile.com/api/trade2/live/poe2/Standard/abc');
  for (const url of ['wss://evil.example/api/trade2/live/', 'ws://www.pathofexile.com/api/trade2/live/x', 'wss://www.pathofexile.com.evil.io/api/trade2/live/x', 'wss://www.pathofexile.com/other']) {
    assert.throws(() => assertLiveSocketUrl(url), url);
  }
});
test('the socket gets only the session and Cloudflare cookies', () => {
  const now = 1_000_000_000_000;
  const header = liveCookieHeader(
    [
      { name: 'POESESSID', value: 's' },
      { name: 'cf_clearance', value: 'c' },
      { name: '__cf_bm', value: 'b' },
      { name: '_ga', value: 'tracking' },
      { name: 'cf_old', value: 'gone', expirationDate: now / 1000 - 1 },
    ],
    now,
  );
  assert.equal(header, 'POESESSID=s; cf_clearance=c; __cf_bm=b');
});

// --- session lifetime ---
const T = 1_700_000_000;
test('off: stays a session cookie', () => {
  assert.equal(sessionExpiry({ keep: false, loginAt: T, nowS: T }), null);
});
test('on: renews for a few days', () => {
  assert.equal(sessionExpiry({ keep: true, loginAt: T, nowS: T }), T + KEEP_RENEW_S);
});
test('on: never past the cap from sign-in', () => {
  const late = T + KEEP_MAX_S - 3600;
  assert.equal(sessionExpiry({ keep: true, loginAt: T, nowS: late }), T + KEEP_MAX_S);
});
test('on: past the cap the cookie is dropped', () => {
  assert.equal(sessionExpiry({ keep: true, loginAt: T, nowS: T + KEEP_MAX_S }), 0);
});
test('on without a sign-in time: counts from now', () => {
  assert.equal(sessionExpiry({ keep: true, loginAt: 0, nowS: T }), T + KEEP_RENEW_S);
});

console.log(`${checked - errors}/${checked} testes de segurança ok`);
if (errors) process.exit(1);
