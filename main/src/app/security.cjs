'use strict';
// Pure security rules (no Electron here, so the tests run them in plain Node).
const path = require('node:path');
const { fileURLToPath } = require('node:url');

// --- navigation ---------------------------------------------------------------------------------

// Development: the Angular dev server, splash (data:) and the built files.
const DEV_NAV = /^(gde:\/\/|file:\/\/|data:|https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?\/)/i;

/**
 * Whether an app window (one with the preload bridge) may navigate to `url`.
 * The installed app only moves between its own pages: `gde://` and the built renderer folder.
 * A local web server (another program, or the app's own OBS server) never gets the bridge.
 */
function isAllowedNavigation(url, { packaged, rendererDir }) {
  if (!packaged) return DEV_NAV.test(String(url));
  let u;
  try {
    u = new URL(String(url));
  } catch {
    return false;
  }
  if (u.protocol === 'gde:') return true;
  if (u.protocol !== 'file:' || !rendererDir) return false;
  let file;
  try {
    file = path.normalize(fileURLToPath(u));
  } catch {
    return false;
  }
  const root = path.normalize(rendererDir);
  return file === root || file.toLowerCase().startsWith((root + path.sep).toLowerCase());
}

// Test switches that loosen checks or fake data; a release build ignores them.
const TEST_ENV = ['GDE_SNAPSHOT_DIR', 'GDE_FAKE_ELEVATED', 'GDE_FAKE_LIVE', 'GDE_FAKE_VERSION', 'GDE_USER_DATA'];

function stripTestEnv(env) {
  for (const name of Object.keys(env)) if (TEST_ENV.includes(name) || name.startsWith('GDE_SNAPSHOT_')) delete env[name];
  return env;
}

// --- secrets in logs ----------------------------------------------------------------------------

const SECRET_COOKIES = 'POESESSID|cf_clearance|__cf_bm|_cfuvid|PHPSESSID';
const REDACTIONS = [
  // name=value inside a Cookie/Set-Cookie header or any string.
  [new RegExp(`\\b(${SECRET_COOKIES})(\\s*[=:]\\s*)(\\\\?["']?)[^;,\\s"'\\\\]+`, 'gi'), '$1$2$3[redacted]'],
  // JSON keys holding a cookie or token: "POESESSID":"...", "hideout_token":"...", "token":"...".
  [new RegExp(`(\\\\?"(?:${SECRET_COOKIES}|[a-z_]*token|cookie|authorization)\\\\?"\\s*:\\s*\\\\?")[^"\\\\]*`, 'gi'), '$1[redacted]'],
  // Raw headers.
  [/\b((?:set-)?cookie|authorization)(\s*:\s*)[^\r\n"]+/gi, '$1$2[redacted]'],
  // Signed one-shot tokens in trade URLs (live fetch batches, hideout travel).
  [/(\/api\/trade2\/(?:fetch|whisper)\/)[A-Za-z0-9._~+/=-]{40,}/gi, '$1[redacted]'],
];

/** Removes session cookies and signed tokens from a log line (logs are sent for support). */
function redactSecrets(line) {
  let out = String(line);
  for (const [re, to] of REDACTIONS) out = out.replace(re, to);
  return out;
}

// --- live search socket -------------------------------------------------------------------------

const LIVE_ORIGIN = 'wss://www.pathofexile.com';
const LIVE_PATH = '/api/trade2/live/';
// Only what the site needs on the socket: the session and Cloudflare's cookies.
const isLiveCookie = (name) => name === 'POESESSID' || /^(cf_|__cf|_cf)/i.test(name);

function assertLiveSocketUrl(url) {
  let u;
  try {
    u = new URL(String(url));
  } catch {
    throw new Error('live socket: invalid URL');
  }
  if (u.origin !== LIVE_ORIGIN || !u.pathname.startsWith(LIVE_PATH)) throw new Error('live socket: unexpected address');
  return u.toString();
}

function liveCookieHeader(cookies, now = Date.now()) {
  return (cookies || [])
    .filter((c) => c && isLiveCookie(String(c.name)) && !(c.expirationDate && c.expirationDate * 1000 <= now))
    .map((c) => `${c.name}=${c.value}`)
    .join('; ');
}

// --- trade session lifetime ---------------------------------------------------------------------

const DAY_S = 24 * 60 * 60;
/** "Keep me signed in": each renewal lasts this long... */
const KEEP_RENEW_S = 7 * DAY_S;
/** ...and never past this long after the sign-in itself. */
const KEEP_MAX_S = 14 * DAY_S;

/**
 * When the saved session cookie should expire, in seconds since epoch.
 * Returns null when it must stay a session cookie (gone when the app closes).
 */
function sessionExpiry({ keep, loginAt, nowS }) {
  if (!keep) return null;
  const start = Number(loginAt) > 0 ? Math.floor(Number(loginAt)) : nowS;
  const cap = start + KEEP_MAX_S;
  if (nowS >= cap) return 0; // already past the cap: drop it
  return Math.min(nowS + KEEP_RENEW_S, cap);
}

module.exports = {
  isAllowedNavigation,
  stripTestEnv,
  TEST_ENV,
  redactSecrets,
  assertLiveSocketUrl,
  liveCookieHeader,
  sessionExpiry,
  KEEP_RENEW_S,
  KEEP_MAX_S,
};
