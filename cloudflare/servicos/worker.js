// Services tab Worker (Discord login, characters, services, requests, vouches). Secrets live only in the Cloudflare dashboard.
// One file on purpose: it is pasted into the dashboard editor, with no build step.

const API = 'https://discord.com/api/v10';
const MAX_BODY = 4096;
const MAX_DISCORD_BODY = 65536;
const MINUTE = 60e3;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const STATE_TTL = 10 * MINUTE;
const SESSION_TTL = 30 * DAY;
const SERVICE_TTL = 7 * DAY;
const CODE_TTL = 30 * MINUTE;
const VOUCH_MIN = 15 * MINUTE;
const VOUCH_MAX = 14 * DAY;
const MAX_LINKS = 3;
// Active listings per person, by kind.
const MAX_ACTIVE = { service: 2, sell: 4 };
const LIST_MAX = 100;
const LIST_CACHE_MS = 60e3;
const VOUCH_REPEAT = 30 * DAY;
// Logins started in the last STATE_TTL; above this /oauth/start answers 429 instead of writing.
const MAX_OPEN_STATES = 2000;
const MIN_VOTER_AGE = 30 * DAY;
const INTERACTION_SKEW_S = 300;
const VERIFIER_COOKIE = 'gde_v';
const DAILY = { service: 10, renew: 10, request: 20, vouch: 20, link: 5, login: 30 };
const KINDS = ['service', 'sell'];
const SERVICE_TYPES = ['ascendancy', 'boss', 'atlas', 'maps', 'campaign', 'craft', 'other'];
const BULK_TYPES = ['abyss', 'gold', 'bases', 'expedition', 'relic', 'fragment', 'gem', 'tablet', 'trial', 'waystone', 'other'];
const CURRENCIES = { exalted: 'Exalted', chaos: 'Chaos', divine: 'Divine', mirror: 'Mirror' };
const ETAS = ['15m', '30m', '1h', 'deal'];
const CURRENCY_IMAGES = {
  exalted: 'https://web.poecdn.com/gen/image/WzI1LDE0LHsiZiI6IjJESXRlbXMvQ3VycmVuY3kvQ3VycmVuY3lBZGRNb2RUb1JhcmUiLCJzY2FsZSI6MSwicmVhbG0iOiJwb2UyIn1d/ad7c366789/CurrencyAddModToRare.png',
  chaos: 'https://web.poecdn.com/gen/image/WzI1LDE0LHsiZiI6IjJESXRlbXMvQ3VycmVuY3kvQ3VycmVuY3lSZXJvbGxSYXJlIiwic2NhbGUiOjEsInJlYWxtIjoicG9lMiJ9XQ/c0ca392a78/CurrencyRerollRare.png',
  divine: 'https://web.poecdn.com/gen/image/WzI1LDE0LHsiZiI6IjJESXRlbXMvQ3VycmVuY3kvQ3VycmVuY3lNb2RWYWx1ZXMiLCJzY2FsZSI6MSwicmVhbG0iOiJwb2UyIn1d/2986e220b3/CurrencyModValues.png',
  mirror: 'https://web.poecdn.com/gen/image/WzI1LDE0LHsiZiI6IjJESXRlbXMvQ3VycmVuY3kvQ3VycmVuY3lEdXBsaWNhdGUiLCJzY2FsZSI6MSwicmVhbG0iOiJwb2UyIn1d/26bc31680e/CurrencyDuplicate.png',
};
const TYPE_LABELS = {
  ascendancy: 'Ascensão',
  boss: 'Chefes',
  atlas: 'Atlas',
  maps: 'Mapas',
  campaign: 'Campanha',
  craft: 'Craft',
  abyss: 'Abismo',
  gold: 'Raros por ouro',
  bases: 'Bases',
  expedition: 'Expedição',
  relic: 'Relíquias',
  fragment: 'Fragmentos',
  gem: 'Gemas',
  tablet: 'Tábuas',
  trial: 'Chaves de provação',
  waystone: 'Waystones',
  other: 'Outros',
};
const ETA_LABELS = { '15m': 'Até 15 min', '30m': 'Até 30 min', '1h': 'Até 1 hora', deal: 'A combinar' };
const TIER_LABELS = { bronze: '🥉 Bronze', silver: '🥈 Prata', gold: '🥇 Ouro', platinum: '💎 Platina' };
const EMBED_COLOR = 0xc47a3a;
const MAX_AMOUNT = 1e6;
const MAX_QTY = 100000;
const TIERS = [
  ['platinum', 100, 'ROLE_PLATINUM'],
  ['gold', 40, 'ROLE_GOLD'],
  ['silver', 15, 'ROLE_SILVER'],
  ['bronze', 5, 'ROLE_BRONZE'],
];
const STATUS = { bad_input: 400, login: 401, banned: 403, not_found: 404, taken: 409, limit: 409, full_service: 409, full_sell: 409, too_soon: 409, young: 409, not_verified: 409, self: 409, already: 409, server: 500 };
const RE = {
  character: /^[\p{L}\p{N}_]{3,23}$/u,
  account: /^[^#\s]{1,32}#\d{4}$/u,
  league: /^[\p{L}\p{N} '\-]{2,40}$/u,
  token: /^[A-Za-z0-9_-]{43}$/,
  snowflake: /^\d{17,20}$/,
};
// Same list as main/src/services/services-model.cjs.
const LINK_RE =
  /https?:|www\.|discord\s*\.\s*(?:gg|com|io)|bit\s*\.\s*ly|@(?:everyone|here)\b|\p{L}[\p{L}\p{N}_-]*\.(?:com|net|org|gg|io|ly|me|br|xyz|co|app|shop|store|site|link|tv|info|ru|cn|top|live|online|club|dev|us|uk|to|cc|biz|gl|ws|sh|pw|click|icu|vip|fun)(?![\p{L}\p{N}])/iu;
// Zero-width and bidi marks too: they can hide a link inside a title.
const CONTROL_RE = /[\p{Cc}\u200b-\u200f\u202a-\u202e\u2066-\u2069]/gu;
const enc = new TextEncoder();

class ApiError extends Error {
  constructor(code, status) {
    super(code);
    this.code = code;
    this.status = status;
  }
}
function fail(code, status = STATUS[code] || 400) {
  throw new ApiError(code, status);
}

// ---------- small helpers ----------

function json(body, status = 200, headers = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', ...headers },
  });
}

function redirect(location, headers = {}) {
  return new Response(null, { status: 302, headers: { location, 'cache-control': 'no-store', 'referrer-policy': 'no-referrer', ...headers } });
}

function cookieOf(request, name) {
  for (const part of (request.headers.get('cookie') || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === name) return part.slice(i + 1).trim();
  }
  return '';
}

function b64url(bytes) {
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
const randomToken = () => b64url(crypto.getRandomValues(new Uint8Array(32)));
// Discord IDs carry their creation time (ms since the 2015 Discord epoch, top 42 bits).
const snowflakeTime = (id) => Number(BigInt(id) >> 22n) + 1420070400000;
async function sha256(text) {
  return b64url(new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode(text))));
}
function hexBytes(hex) {
  if (!/^(?:[0-9a-f]{2})+$/i.test(hex)) return null;
  return Uint8Array.from(hex.match(/../g), (x) => parseInt(x, 16));
}
const utcDay = (ms) => new Date(ms).toISOString().slice(0, 10);
const isConstraint = (err) => /constraint/i.test(String(err && err.message));

async function readBody(request, max) {
  if (Number(request.headers.get('content-length') || 0) > max) return null;
  if (!request.body) return '';
  const reader = request.body.getReader();
  const chunks = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  const buf = new Uint8Array(size);
  let off = 0;
  for (const ch of chunks) {
    buf.set(ch, off);
    off += ch.byteLength;
  }
  return new TextDecoder().decode(buf);
}

async function readJson(request) {
  const text = await readBody(request, MAX_BODY);
  if (text == null) fail('bad_input');
  let value;
  try {
    value = JSON.parse(text || '{}');
  } catch {
    fail('bad_input');
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) fail('bad_input');
  return value;
}

// ---------- validation ----------

function field(value, re) {
  if (typeof value !== 'string' || value.length > 200) fail('bad_input');
  const s = value.normalize('NFC').trim();
  if (!re.test(s)) fail('bad_input');
  return s;
}

function cleanText(value, min, max) {
  if (value == null) value = '';
  if (typeof value !== 'string' || value.length > 2000) fail('bad_input');
  const s = value.normalize('NFC').replace(CONTROL_RE, ' ').replace(/\s+/g, ' ').trim();
  const len = [...s].length;
  if (len < min || len > max || LINK_RE.test(s) || /^[/@]/.test(s)) fail('bad_input');
  return s;
}

function intId(value) {
  const n = typeof value === 'string' && /^\d{1,15}$/.test(value) ? Number(value) : value;
  if (!Number.isSafeInteger(n) || n < 1) fail('bad_input');
  return n;
}

const absent = (v) => v === undefined || v === null;
const blank = (v) => absent(v) || v === '';

function intIn(value, min, max) {
  if (!Number.isInteger(value) || value < min || value > max) fail('bad_input');
  return value;
}

function amountOf(value) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0 || value > MAX_AMOUNT) fail('bad_input');
  // Float error of value * 100 stays far below 1e-6 up to MAX_AMOUNT.
  if (Math.abs(value * 100 - Math.round(value * 100)) > 1e-6) fail('bad_input');
  return Math.round(value * 100) / 100;
}

// All four or none: a partial schedule cannot be shown in the viewer's time zone.
function scheduleOf(input, required) {
  const parts = [input.days, input.fromMin, input.toMin, input.tz];
  if (parts.every(absent)) {
    if (required) fail('bad_input');
    return { days: null, fromMin: null, toMin: null, tz: null };
  }
  return { days: intIn(input.days, 1, 127), fromMin: intIn(input.fromMin, 0, 1439), toMin: intIn(input.toMin, 0, 1439), tz: intIn(input.tz, -720, 840) };
}

function adOf(input, fromApp) {
  const kind = input.kind;
  if (!KINDS.includes(kind)) fail('bad_input');
  const service = kind === 'service';
  if (!(service ? SERVICE_TYPES : BULK_TYPES).includes(input.type)) fail('bad_input');
  if (typeof input.currency !== 'string' || !Object.hasOwn(CURRENCIES, input.currency)) fail('bad_input');
  const ad = {
    kind,
    type: input.type,
    title: cleanText(input.title, 3, 60),
    amount: amountOf(input.amount),
    currency: input.currency,
    details: cleanText(input.details, 0, 300),
    ...scheduleOf(input, fromApp),
  };
  if (service) {
    if (!absent(input.qty) || !absent(input.minQty)) fail('bad_input');
    if (!blank(input.eta) && !ETAS.includes(input.eta)) fail('bad_input');
    return { ...ad, qty: null, minQty: null, eta: blank(input.eta) ? null : input.eta, needs: cleanText(input.needs, 0, 80) };
  }
  if (!blank(input.eta) || !blank(input.needs)) fail('bad_input');
  const qty = intIn(input.qty, 1, MAX_QTY);
  const minQty = absent(input.minQty) ? 1 : intIn(input.minQty, 1, qty);
  return { ...ad, qty, minQty, eta: null, needs: null };
}

function displayName(u) {
  const s = String((u && (u.global_name || u.username)) || 'user').replace(CONTROL_RE, '').trim();
  return [...s].slice(0, 32).join('') || 'user';
}

// ---------- reputation and shapes ----------

// Kept on users so lists never scan vouches. Each voter counts once per provider: their latest vouch.
// Recomputed for the users whose ids are in the bound JSON array.
const REP_RECOMPUTE =
  'UPDATE users SET (rep_total, rep_good, rep_sum) = (SELECT COUNT(*), COALESCE(SUM(v.stars >= 4), 0), COALESCE(SUM(v.stars), 0) FROM vouches v ' +
  'WHERE v.provider_id = users.discord_id AND v.request_id = (SELECT w.request_id FROM vouches w WHERE w.provider_id = v.provider_id AND w.voter_id = v.voter_id ' +
  'ORDER BY w.created_at DESC, w.request_id DESC LIMIT 1)) WHERE discord_id IN (SELECT value FROM json_each(?))';

function toRep(row) {
  const count = Number((row && row.rep_good) || 0);
  const total = Number((row && row.rep_total) || 0);
  const tier = (TIERS.find(([, min]) => count >= min) || ['none'])[0];
  const average = total >= 3 ? Math.round((Number(row.rep_sum) / total) * 10) / 10 : null;
  return { count, average, tier };
}

const repStmt = (c, id) => c.env.DB.prepare('SELECT rep_total, rep_good, rep_sum FROM users WHERE discord_id = ?').bind(id);

async function repOf(c, id) {
  return toRep(await repStmt(c, id).first());
}

const linkOut = (r) => ({
  id: r.id,
  character: r.character,
  account: r.account,
  league: r.league,
  verified: r.verified_at != null,
  verifiedAt: r.verified_at ?? null,
});

const SERVICE_COLS = 'id, kind, type, title, amount, currency, qty, min_qty, eta, needs, days, from_min, to_min, tz, details, league, created_at, expires_at';
const SERVICE_SELECT =
  `SELECT ${SERVICE_COLS.replace(/(\w+)/g, 's.$1')}, l.character, l.verified_at, ` +
  'u.discord_id AS owner_id, u.name AS owner_name, u.rep_total, u.rep_good, u.rep_sum ' +
  'FROM services s JOIN links l ON l.id = s.link_id JOIN users u ON u.discord_id = s.discord_id';

const serviceOut = (r, rep = toRep(r)) => ({
  id: r.id,
  kind: r.kind,
  type: r.type,
  title: r.title,
  amount: r.amount,
  currency: r.currency,
  qty: r.qty ?? null,
  minQty: r.min_qty ?? null,
  eta: r.eta ?? null,
  needs: r.needs ?? null,
  details: r.details,
  schedule: r.days == null ? null : { days: r.days, fromMin: r.from_min, toMin: r.to_min, tz: r.tz },
  league: r.league,
  character: r.character,
  verified: r.verified_at != null,
  owner: { id: r.owner_id, name: r.owner_name },
  rep,
  createdAt: r.created_at,
  expiresAt: r.expires_at,
});

function requestOut(r, now) {
  const age = now - r.created_at;
  const vouched = !!r.vouched;
  return {
    id: r.id,
    serviceId: r.service_id,
    character: r.character,
    title: r.title,
    qty: r.qty ?? null,
    createdAt: r.created_at,
    canVouch: !vouched && age >= VOUCH_MIN && age <= VOUCH_MAX,
    vouched,
  };
}

// ---------- limits and auth ----------

async function useLimit(c, userId, kind) {
  const row = await c.env.DB.prepare(
    'INSERT INTO limits (discord_id, day, kind, count) VALUES (?, ?, ?, 1) ' +
      'ON CONFLICT (discord_id, day, kind) DO UPDATE SET count = count + 1 RETURNING count',
  )
    .bind(userId, utcDay(c.now), kind)
    .first();
  if (!row || row.count > DAILY[kind]) fail('limit', 429);
}

async function sessionUser(c, request) {
  const m = /^Bearer ([A-Za-z0-9_-]{43})$/.exec(request.headers.get('authorization') || '');
  if (!m) fail('login');
  const tokenHash = await sha256(m[1]);
  const user = await c.env.DB.prepare(
    'SELECT u.discord_id AS id, u.name, u.status FROM sessions s JOIN users u ON u.discord_id = s.discord_id WHERE s.token_hash = ? AND s.expires_at > ?',
  )
    .bind(tokenHash, c.now)
    .first();
  if (!user) fail('login');
  return { ...user, tokenHash };
}

function writer(user) {
  if (user.status !== 'ok') fail('banned');
  return user;
}

// ---------- Discord REST ----------

async function discordApi(env, method, path, body) {
  if (!env.DISCORD_BOT_TOKEN) return null;
  try {
    const res = await fetch(API + path, {
      method,
      headers: { authorization: `Bot ${env.DISCORD_BOT_TOKEN}`, 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    // 404 means "not a member of the server", which is expected for many users.
    if (!res.ok && res.status !== 404) console.error(`discord ${method} ${path.split('/')[1]} -> ${res.status}`);
    return res;
  } catch (err) {
    console.error(`discord ${method} failed: ${err && err.message}`);
    return null;
  }
}

async function setRole(env, userId, roleVar, on) {
  const roleId = env[roleVar];
  if (!roleId || !env.GUILD_ID) return;
  await discordApi(env, on ? 'PUT' : 'DELETE', `/guilds/${env.GUILD_ID}/members/${userId}/roles/${roleId}`);
}

async function postMessage(env, channelId, message) {
  if (!channelId) return;
  const payload = typeof message === 'string' ? { content: message } : message;
  await discordApi(env, 'POST', `/channels/${channelId}/messages`, { ...payload, allowed_mentions: { parse: [] } });
}

// `<` too, so a title cannot render as a mention, channel or emoji in the post.
const md = (s) => String(s).replace(/[\\*_~`|>#<]/g, '\\$&');

const priceText = (s) => `${s.amount} ${CURRENCIES[s.currency]}`;
const DAY_NAMES = ['Dom', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb'];
const hhmm = (m) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;

function utcLabel(tz) {
  const a = Math.abs(tz);
  const m = a % 60;
  return `UTC${tz < 0 ? '-' : '+'}${Math.floor(a / 60)}${m ? `:${String(m).padStart(2, '0')}` : ''}`;
}

// Discord shows <t:…:t> in each reader's own clock.
function scheduleText(sch, now) {
  const on = DAY_NAMES.filter((_, i) => sch.days & (1 << i));
  const days = on.length === 7 ? 'Todo dia' : on.join(' ');
  if (sch.fromMin === sch.toMin) return `${days}\nDia todo (${utcLabel(sch.tz)})`;
  const dayStart = Math.floor((now + sch.tz * MINUTE) / DAY) * DAY - sch.tz * MINUTE;
  const from = dayStart + sch.fromMin * MINUTE;
  const to = dayStart + sch.toMin * MINUTE + (sch.toMin < sch.fromMin ? DAY : 0);
  return `${days}\n<t:${Math.floor(from / 1000)}:t>–<t:${Math.floor(to / 1000)}:t>`;
}

const fmtNum = (n) => String(Math.round(n * 100) / 100);

function repText(rep) {
  if (!rep.count) return 'Novo';
  const avg = rep.average == null ? '' : ` ${'★'.repeat(Math.round(rep.average))} ${rep.average}`;
  const tier = TIER_LABELS[rep.tier] ? `\n${TIER_LABELS[rep.tier]}` : '';
  return `${rep.count} ${rep.count === 1 ? 'avaliação boa' : 'avaliações boas'}${avg}${tier}`;
}

// Channel post: a card with the price picture and a button that records the request (needed to rate later).
function serviceMessage(s, now) {
  const cur = CURRENCIES[s.currency];
  const service = s.kind === 'service';
  const fields = [];
  const add = (name, value, inline = true) => fields.push({ name, value: String(value).slice(0, 1024), inline });
  if (service) {
    add('Preço', `**${fmtNum(s.amount)}** ${cur}`);
    if (s.eta) add('Prazo', ETA_LABELS[s.eta]);
  } else {
    add('Por unidade', `**${fmtNum(s.amount)}** ${cur}`);
    add('Estoque', `${s.qty} (mín. ${s.minQty})`);
    add('Lote inteiro', `${fmtNum(s.amount * s.qty)} ${cur}`);
  }
  if (s.needs) add('Precisa de', md(s.needs), false);
  if (s.schedule) add('Horário', scheduleText(s.schedule, now));
  add(service ? 'Jogador' : 'Vendedor', `${md(s.character)}\n<@${s.owner.id}>`);
  add('Reputação', repText(s.rep));
  const embed = {
    color: EMBED_COLOR,
    author: { name: `${service ? 'Serviço' : 'Venda'} — ${TYPE_LABELS[s.type] || s.type}` },
    title: md(s.title).slice(0, 256),
    description: s.details ? md(s.details).slice(0, 1000) : undefined,
    thumbnail: { url: CURRENCY_IMAGES[s.currency] },
    fields,
    footer: { text: `${s.league} · ID ${s.id}` },
    timestamp: new Date(s.createdAt).toISOString(),
  };
  const button = { type: 2, style: 1, label: 'Pedir', emoji: { name: '💬' }, custom_id: `ask:${s.id}` };
  return { embeds: [embed], components: [{ type: 1, components: [button] }] };
}

const VOUCH_COLORS = [0xb54a3a, 0xb54a3a, 0xc9893a, 0xc9a23a, 0x6fa84a, 0x4fae6a];

async function afterVouch(env, v, before, after) {
  const stars = '★'.repeat(v.stars) + '☆'.repeat(5 - v.stars);
  const up = TIER_LABELS[after.tier] && after.tier !== before.tier ? `\n🎉 Subiu para **${TIER_LABELS[after.tier]}**` : '';
  const embed = {
    color: VOUCH_COLORS[v.stars],
    description: `<@${v.voterId}> avaliou <@${v.providerId}>\n**${stars}** · ${md(v.title)}${v.text ? `\n> ${md(v.text)}` : ''}${up}`,
    footer: { text: `Reputação: ${repText(after).replace(/\n/g, ' · ')}` },
    timestamp: new Date().toISOString(),
  };
  await postMessage(env, env.CHANNEL_VOUCHES, { embeds: [embed] });
  await syncTier(env, v.providerId, before.tier, after.tier);
}

async function syncTier(env, userId, oldTier, newTier) {
  if (oldTier === newTier) return;
  const oldRole = TIERS.find(([t]) => t === oldTier);
  const newRole = TIERS.find(([t]) => t === newTier);
  if (oldRole) await setRole(env, userId, oldRole[2], false);
  if (newRole) await setRole(env, userId, newRole[2], true);
}

const userRoles = (env, id, on, vars) => Promise.all(vars.map((r) => setRole(env, id, r, on)));
const ALL_ROLES = ['ROLE_LINKED', 'ROLE_VERIFIED', ...TIERS.map((t) => t[2])];

// ---------- list cache ----------

// Per-isolate copy that writes can clear; no HTTP caching, so a player sees their own change right away.
const listMemo = new Map();

const memoKey = (league, kind) => `${kind}\n${league}`;

// Without a kind every list of that league goes (link moves and deletions touch all kinds).
function invalidate(c, league, kind) {
  for (const k of kind ? [kind] : KINDS) listMemo.delete(memoKey(league, k));
}

const listResponse = (body) =>
  new Response(body, { headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' } });

async function listServices(c, url) {
  const league = field(url.searchParams.get('league') || '', RE.league);
  const kind = url.searchParams.get('kind') || 'service';
  if (!KINDS.includes(kind)) fail('bad_input');
  const key = memoKey(league, kind);
  const memo = listMemo.get(key);
  if (memo && memo.until > c.now) return listResponse(memo.body);
  const list = await c.env.DB.prepare(
    `${SERVICE_SELECT} WHERE s.league = ? AND s.kind = ? AND s.expires_at > ? AND u.status = 'ok' AND l.verified_at IS NOT NULL ORDER BY s.created_at DESC LIMIT ${LIST_MAX}`,
  )
    .bind(league, kind, c.now)
    .all();
  const body = JSON.stringify({ services: list.results.map((r) => serviceOut(r)), at: c.now });
  if (listMemo.size >= 192) listMemo.delete(listMemo.keys().next().value);
  listMemo.set(key, { until: c.now + LIST_CACHE_MS, body });
  return listResponse(body);
}

// ---------- core actions (shared by the app API and Discord commands) ----------

async function addLink(c, user, input) {
  writer(user);
  const character = field(input.character, RE.character);
  const account = field(input.account, RE.account);
  const league = field(input.league, RE.league);
  const key = character.toLowerCase();
  const DB = c.env.DB;
  const existing = await DB.prepare('SELECT id, discord_id, league, account FROM links WHERE character_key = ?').bind(key).first();
  if (existing && existing.discord_id !== user.id) fail('taken');
  if (!existing) {
    const { n } = await DB.prepare('SELECT COUNT(*) AS n FROM links WHERE discord_id = ?').bind(user.id).first();
    if (n >= MAX_LINKS) fail('limit');
  }
  await useLimit(c, user.id, 'link');
  if (existing) {
    // A new account name means the old check no longer proves anything; its services follow it to the new league.
    const [links] = await DB.batch([
      DB.prepare(
        'UPDATE links SET character = ?, account = ?, league = ?, verified_at = CASE WHEN account = ? THEN verified_at END, ' +
          'verified_by = CASE WHEN account = ? THEN verified_by END WHERE id = ? RETURNING id, character, account, league, verified_at',
      ).bind(character, account, league, account, account, existing.id),
      DB.prepare('UPDATE services SET league = ? WHERE link_id = ? AND league <> ?').bind(league, existing.id, league),
    ]);
    // A league move or a lost check changes what the public lists show.
    if (existing.league !== league || existing.account !== account) {
      invalidate(c, existing.league);
      invalidate(c, league);
    }
    return linkOut(links.results[0]);
  }
  try {
    // The count inside the insert keeps two parallel adds from passing the cap together.
    const row = await DB.prepare(
      'INSERT INTO links (discord_id, character, character_key, account, league, created_at) SELECT ?, ?, ?, ?, ?, ? ' +
        'WHERE (SELECT COUNT(*) FROM links WHERE discord_id = ?) < ? RETURNING id, character, account, league, verified_at',
    )
      .bind(user.id, character, key, account, league, c.now, user.id, MAX_LINKS)
      .first();
    if (!row) fail('limit');
    return linkOut(row);
  } catch (err) {
    if (isConstraint(err)) fail('taken');
    throw err;
  }
}

async function removeLink(c, user, linkId) {
  const DB = c.env.DB;
  const [, services, links] = await DB.batch([
    DB.prepare('DELETE FROM verify_codes WHERE link_id IN (SELECT id FROM links WHERE id = ? AND discord_id = ?)').bind(linkId, user.id),
    DB.prepare('DELETE FROM services WHERE link_id = ? AND discord_id = ? RETURNING league').bind(linkId, user.id),
    DB.prepare('DELETE FROM links WHERE id = ? AND discord_id = ? RETURNING id').bind(linkId, user.id),
  ]);
  if (!links.results.length) fail('not_found');
  for (const league of new Set(services.results.map((r) => r.league))) invalidate(c, league);
}

// fromApp: the app always sends the schedule; Discord's /servico has no fields for it.
async function createService(c, user, input, fromApp) {
  writer(user);
  const linkId = intId(input.linkId);
  const ad = adOf(input, fromApp);
  const DB = c.env.DB;
  const [links, active] = await DB.batch([
    DB.prepare('SELECT id, character, league, verified_at FROM links WHERE id = ? AND discord_id = ?').bind(linkId, user.id),
    DB.prepare('SELECT COUNT(*) AS n FROM services WHERE discord_id = ? AND kind = ? AND expires_at > ?').bind(user.id, ad.kind, c.now),
  ]);
  const link = links.results[0];
  if (!link) fail('not_found');
  // Only a character proven by the in-game whisper may advertise; otherwise anyone could post as someone else.
  if (link.verified_at == null) fail('not_verified');
  const full = `full_${ad.kind}`;
  if (active.results[0].n >= MAX_ACTIVE[ad.kind]) fail(full);
  await useLimit(c, user.id, 'service');
  // price is the old free-text column, kept NOT NULL for existing databases.
  const row = await DB.prepare(
    'INSERT INTO services (link_id, discord_id, kind, type, title, price, amount, currency, qty, min_qty, eta, needs, days, from_min, to_min, tz, details, league, created_at, expires_at) ' +
      "SELECT ?, ?, ?, ?, ?, '', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ? " +
      `WHERE (SELECT COUNT(*) FROM services WHERE discord_id = ? AND kind = ? AND expires_at > ?) < ? RETURNING ${SERVICE_COLS}`,
  )
    .bind(
      link.id,
      user.id,
      ad.kind,
      ad.type,
      ad.title,
      ad.amount,
      ad.currency,
      ad.qty,
      ad.minQty,
      ad.eta,
      ad.needs,
      ad.days,
      ad.fromMin,
      ad.toMin,
      ad.tz,
      ad.details,
      link.league,
      c.now,
      c.now + SERVICE_TTL,
      user.id,
      ad.kind,
      c.now,
      MAX_ACTIVE[ad.kind],
    )
    .first();
  if (!row) fail(full);
  const service = serviceOut(
    { ...row, character: link.character, verified_at: link.verified_at, owner_id: user.id, owner_name: user.name },
    await repOf(c, user.id),
  );
  invalidate(c, link.league, ad.kind);
  const channel = ad.kind === 'service' ? c.env[`CHANNEL_${ad.type}`] : c.env.CHANNEL_MARKET;
  c.ctx.waitUntil(postMessage(c.env, channel, serviceMessage(service, c.now)));
  return service;
}

async function renewService(c, user, id) {
  writer(user);
  const DB = c.env.DB;
  const own = await DB.prepare('SELECT id FROM services WHERE id = ? AND discord_id = ? AND expires_at > ?').bind(id, user.id, c.now).first();
  if (!own) fail('not_found');
  await useLimit(c, user.id, 'renew');
  const [updated, rows] = await DB.batch([
    DB.prepare('UPDATE services SET expires_at = ? WHERE id = ? AND discord_id = ? AND expires_at > ? RETURNING league, kind').bind(c.now + SERVICE_TTL, id, user.id, c.now),
    DB.prepare(`${SERVICE_SELECT} WHERE s.id = ? AND s.discord_id = ?`).bind(id, user.id),
  ]);
  const row = updated.results[0];
  if (!row || !rows.results[0]) fail('not_found');
  invalidate(c, row.league, row.kind);
  return serviceOut(rows.results[0]);
}

async function deleteService(c, user, id) {
  const row = await c.env.DB.prepare('DELETE FROM services WHERE id = ? AND discord_id = ? RETURNING league, kind').bind(id, user.id).first();
  if (!row) fail('not_found');
  invalidate(c, row.league, row.kind);
}

async function createRequest(c, user, serviceId, qtyIn) {
  writer(user);
  const DB = c.env.DB;
  const s = await DB.prepare(`${SERVICE_SELECT} WHERE s.id = ? AND s.expires_at > ? AND u.status = 'ok' AND l.verified_at IS NOT NULL`).bind(serviceId, c.now).first();
  if (!s) fail('not_found');
  if (s.owner_id === user.id) fail('self');
  let qty = null;
  if (s.kind === 'service') {
    if (!absent(qtyIn)) fail('bad_input');
  } else {
    qty = intIn(qtyIn, s.min_qty ?? 1, s.qty ?? MAX_QTY);
  }
  // One request per service and requester keeps vouches from being farmed on a single ad.
  const prev = await DB.prepare(
    'SELECT id, service_id, character, title, qty, created_at, vouched FROM requests WHERE requester_id = ? AND created_at > ? AND service_id = ? ORDER BY created_at DESC LIMIT 1',
  )
    .bind(user.id, c.now - VOUCH_MAX, serviceId)
    .first();
  if (prev) return { request: requestOut(prev, c.now), service: s };
  await useLimit(c, user.id, 'request');
  const row = await DB.prepare(
    'INSERT INTO requests (service_id, provider_id, requester_id, character, title, qty, created_at) VALUES (?, ?, ?, ?, ?, ?, ?) ' +
      'RETURNING id, service_id, character, title, qty, created_at, vouched',
  )
    .bind(s.id, s.owner_id, user.id, s.character, s.title, qty, c.now)
    .first();
  return { request: requestOut(row, c.now), service: s };
}

async function vouchFor(c, user, requestId, starsIn, textIn, source) {
  writer(user);
  const stars = Number(starsIn);
  if (!Number.isInteger(stars) || stars < 1 || stars > 5) fail('bad_input');
  const text = cleanText(textIn, 0, 300);
  const DB = c.env.DB;
  const r = await DB.prepare('SELECT id, provider_id, requester_id, title, created_at, vouched FROM requests WHERE id = ?').bind(requestId).first();
  if (!r || r.requester_id !== user.id) fail('not_found');
  if (r.provider_id === user.id) fail('self');
  if (r.vouched) fail('already');
  // Brand-new Discord accounts can't vote: makes farming a reputation with throwaway alts slow.
  if (c.now - snowflakeTime(user.id) < MIN_VOTER_AGE) fail('young');
  if (c.now - r.created_at < VOUCH_MIN) fail('too_soon');
  if (c.now - r.created_at > VOUCH_MAX) fail('not_found');
  const [providers, recent] = await DB.batch([
    DB.prepare('SELECT status, rep_total, rep_good, rep_sum FROM users WHERE discord_id = ?').bind(r.provider_id),
    DB.prepare('SELECT 1 AS x FROM vouches WHERE provider_id = ? AND voter_id = ? AND created_at > ? LIMIT 1').bind(r.provider_id, user.id, c.now - VOUCH_REPEAT),
  ]);
  const provider = providers.results[0];
  if (!provider || provider.status !== 'ok') fail('not_found');
  // One accomplice must not grow a reputation: one vouch per voter and provider every 30 days.
  if (recent.results.length) fail('already');
  await useLimit(c, user.id, 'vouch');
  let inserted;
  let reps;
  try {
    [inserted, , , reps] = await DB.batch([
      DB.prepare(
        'INSERT INTO vouches (request_id, provider_id, voter_id, stars, text, source, created_at) SELECT ?, ?, ?, ?, ?, ?, ? ' +
          'WHERE NOT EXISTS (SELECT 1 FROM vouches WHERE provider_id = ? AND voter_id = ? AND created_at > ?) RETURNING request_id',
      ).bind(r.id, r.provider_id, user.id, stars, text, source, c.now, r.provider_id, user.id, c.now - VOUCH_REPEAT),
      DB.prepare('UPDATE requests SET vouched = 1 WHERE id = ? AND vouched = 0 AND EXISTS (SELECT 1 FROM vouches WHERE request_id = ?)').bind(r.id, r.id),
      DB.prepare(REP_RECOMPUTE).bind(JSON.stringify([r.provider_id])),
      repStmt(c, r.provider_id),
    ]);
  } catch (err) {
    if (isConstraint(err)) fail('already');
    throw err;
  }
  if (!inserted.results.length) fail('already');
  const before = toRep(provider);
  const after = toRep(reps.results[0]);
  const v = { voterId: user.id, providerId: r.provider_id, stars, text, title: r.title };
  c.ctx.waitUntil(afterVouch(c.env, v, before, after));
  return after;
}

async function deleteUserData(c, id) {
  const DB = c.env.DB;
  const [leagues, voted] = await DB.batch([
    DB.prepare('SELECT DISTINCT league FROM services WHERE discord_id = ?').bind(id),
    DB.prepare(
      'SELECT discord_id AS provider_id, rep_total, rep_good, rep_sum FROM users WHERE discord_id IN (SELECT provider_id FROM vouches WHERE voter_id = ? AND provider_id <> ?)',
    ).bind(id, id),
  ]);
  const votedIds = JSON.stringify(voted.results.map((r) => r.provider_id));
  // Ratings they received stay (with their requests): leaving must not wipe a bad history. Login recomputes them.
  await DB.batch([
    DB.prepare('DELETE FROM vouches WHERE voter_id = ? OR request_id IN (SELECT id FROM requests WHERE requester_id = ?)').bind(id, id),
    DB.prepare('DELETE FROM requests WHERE requester_id = ? OR (provider_id = ? AND id NOT IN (SELECT request_id FROM vouches WHERE provider_id = ?))').bind(id, id, id),
    DB.prepare('DELETE FROM verify_codes WHERE link_id IN (SELECT id FROM links WHERE discord_id = ?)').bind(id),
    DB.prepare('DELETE FROM services WHERE discord_id = ?').bind(id),
    DB.prepare('DELETE FROM links WHERE discord_id = ?').bind(id),
    DB.prepare('DELETE FROM sessions WHERE discord_id = ?').bind(id),
    DB.prepare('DELETE FROM oauth_states WHERE discord_id = ?').bind(id),
    DB.prepare('DELETE FROM users WHERE discord_id = ?').bind(id),
    DB.prepare(REP_RECOMPUTE).bind(votedIds),
  ]);
  if (voted.results.length) {
    listMemo.clear();
    // Losing this voter can drop a provider a tier; the Discord role must follow.
    const now = await DB.prepare('SELECT discord_id, rep_total, rep_good, rep_sum FROM users WHERE discord_id IN (SELECT value FROM json_each(?))')
      .bind(votedIds)
      .all();
    const after = new Map(now.results.map((r) => [r.discord_id, toRep(r).tier]));
    c.ctx.waitUntil(Promise.all(voted.results.map((r) => syncTier(c.env, r.provider_id, toRep(r).tier, after.get(r.provider_id) || 'none'))));
  }
  for (const r of leagues.results) invalidate(c, r.league);
}

// ---------- OAuth (app login) ----------

const PAGES = {
  done: ['Pronto!', 'Sua conta do Discord foi ligada. Pode fechar esta janela.', 'Done!', 'Your Discord account is linked. You can close this window.'],
  expired: [
    'Link vencido',
    'Esse link venceu ou já foi usado. Tente de novo pelo app ou pelo /ligar.',
    'Link expired',
    'This link expired or was already used. Try again from the app or with /ligar.',
  ],
  denied: ['Não deu certo', 'O Discord não confirmou o login. Tente de novo.', 'It did not work', 'Discord did not confirm the login. Try again.'],
  server: ['Algo deu errado', 'Tente de novo daqui a pouco.', 'Something went wrong', 'Try again in a moment.'],
  busy: [
    'Muita gente entrando',
    'Muitos logins agora. Tente de novo em alguns minutos.',
    'Too many sign-ins',
    'Too many sign-ins right now. Try again in a few minutes.',
  ],
};

function page(kind, status = 200) {
  const [tp, pp, te, pe] = PAGES[kind];
  const html =
    '<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Guia do Exilado</title>' +
    '<style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#16110d;color:#e8d9c4;font:16px/1.5 Georgia,serif}' +
    'main{max-width:28rem;padding:2rem;text-align:center}h1{color:#d98a4a;font-size:1.4rem;margin:.2rem 0}p{margin:.2rem 0 1.4rem}.en{opacity:.7}</style></head>' +
    `<body><main><h1>${tp}</h1><p>${pp}</p><h1 class="en" lang="en">${te}</h1><p class="en" lang="en">${pe}</p></main></body></html>`;
  return new Response(html, {
    status,
    headers: {
      'content-type': 'text/html; charset=utf-8',
      'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'",
      'cache-control': 'no-store',
      'referrer-policy': 'no-referrer',
      'x-content-type-options': 'nosniff',
    },
  });
}

async function oauthStart(c, request, url) {
  const challenge = url.searchParams.get('challenge');
  if (challenge !== null && !RE.token.test(challenge)) return page('expired', 400);
  if (!c.env.DISCORD_CLIENT_ID) return page('server', 500);
  // Per-address cap so one script cannot fill the global cap; only a salted hash is kept, for two days.
  const ip = request.headers.get('cf-connecting-ip') || 'unknown';
  // Salted with a secret: the public key is public, so the stored hashes could be brute-forced back to IPs.
  const ipKey = `ip:${(await sha256(`${c.env.DISCORD_CLIENT_SECRET || c.env.DISCORD_PUBLIC_KEY}:${ip}`)).slice(0, 22)}`;
  try {
    await useLimit(c, ipKey, 'login');
  } catch (err) {
    if (err instanceof ApiError) return page('busy', 429);
    throw err;
  }
  const state = randomToken();
  const DB = c.env.DB;
  // Anyone can open this page, so old states go first and the insert is capped.
  const [, added] = await DB.batch([
    DB.prepare('DELETE FROM oauth_states WHERE created_at <= ?').bind(c.now - STATE_TTL),
    DB.prepare(
      'INSERT INTO oauth_states (state, challenge, discord_id, created_at) SELECT ?, ?, NULL, ? WHERE (SELECT COUNT(*) FROM oauth_states WHERE created_at > ?) < ?',
    ).bind(state, challenge, c.now, c.now - STATE_TTL, MAX_OPEN_STATES),
  ]);
  if (!added.meta || !added.meta.changes) return page('busy', 429);
  const q = new URLSearchParams({
    response_type: 'code',
    client_id: c.env.DISCORD_CLIENT_ID,
    scope: 'identify',
    redirect_uri: `${c.base}/oauth/callback`,
    state,
    prompt: 'consent',
  });
  return redirect(`https://discord.com/oauth2/authorize?${q}`);
}

async function discordIdentify(c, code) {
  const tokenRes = await fetch(`${API}/oauth2/token`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: c.env.DISCORD_CLIENT_ID || '',
      client_secret: c.env.DISCORD_CLIENT_SECRET || '',
      grant_type: 'authorization_code',
      code,
      redirect_uri: `${c.base}/oauth/callback`,
    }),
  });
  if (!tokenRes.ok) return null;
  const tok = await tokenRes.json();
  if (!tok || typeof tok.access_token !== 'string') return null;
  const meRes = await fetch(`${API}/users/@me`, { headers: { authorization: `Bearer ${tok.access_token}` } });
  if (!meRes.ok) return null;
  const me = await meRes.json();
  if (!me || !RE.snowflake.test(String(me.id))) return null;
  return { id: String(me.id), name: displayName(me) };
}

async function oauthCallback(c, request, url) {
  const state = url.searchParams.get('state') || '';
  const code = url.searchParams.get('code') || '';
  if (!RE.token.test(state)) return page('expired', 400);
  if (!code || code.length > 200) return page('denied', 400);
  const DB = c.env.DB;
  const row = await DB.prepare('SELECT challenge FROM oauth_states WHERE state = ? AND discord_id IS NULL AND created_at > ?')
    .bind(state, c.now - STATE_TTL)
    .first();
  if (!row) return page('expired', 400);
  // An app login must finish in the window that started it: that window holds the verifier cookie, a shared link does not.
  if (row.challenge) {
    const verifier = cookieOf(request, VERIFIER_COOKIE);
    if (!RE.token.test(verifier) || (await sha256(verifier)) !== row.challenge) return page('expired', 400);
  }
  const me = await discordIdentify(c, code);
  if (!me) return page('denied', 400);
  const [users] = await DB.batch([
    DB.prepare(
      "INSERT INTO users (discord_id, name, status, created_at, updated_at) VALUES (?, ?, 'ok', ?, ?) " +
        'ON CONFLICT (discord_id) DO UPDATE SET name = excluded.name, updated_at = excluded.updated_at RETURNING status',
    ).bind(me.id, me.name, c.now, c.now),
    DB.prepare(REP_RECOMPUTE).bind(JSON.stringify([me.id])),
    row.challenge
      ? DB.prepare('UPDATE oauth_states SET discord_id = ? WHERE state = ?').bind(me.id, state)
      : DB.prepare('DELETE FROM oauth_states WHERE state = ?').bind(state),
  ]);
  if (users.results[0] && users.results[0].status === 'ok') c.ctx.waitUntil(setRole(c.env, me.id, 'ROLE_LINKED', true));
  return redirect(`${c.base}/oauth/done?state=${encodeURIComponent(state)}`, {
    'set-cookie': `${VERIFIER_COOKIE}=; Max-Age=0; Path=/oauth; Secure; HttpOnly; SameSite=Lax`,
  });
}

async function oauthClaim(c, request) {
  const body = await readJson(request);
  if (typeof body.state !== 'string' || !RE.token.test(body.state)) fail('bad_input');
  if (typeof body.verifier !== 'string' || !RE.token.test(body.verifier)) fail('bad_input');
  const DB = c.env.DB;
  const challenge = await sha256(body.verifier);
  // Deleting with RETURNING makes the claim single-use even with two racing calls.
  const row = await DB.prepare(
    'DELETE FROM oauth_states WHERE state = ? AND challenge = ? AND discord_id IS NOT NULL AND created_at > ? RETURNING discord_id',
  )
    .bind(body.state, challenge, c.now - STATE_TTL)
    .first();
  if (!row) fail('login');
  const token = randomToken();
  const [, users] = await DB.batch([
    DB.prepare('INSERT INTO sessions (token_hash, discord_id, expires_at) VALUES (?, ?, ?)').bind(await sha256(token), row.discord_id, c.now + SESSION_TTL),
    DB.prepare('SELECT discord_id AS id, name FROM users WHERE discord_id = ?').bind(row.discord_id),
  ]);
  const user = users.results[0];
  if (!user) fail('login');
  return json({ token, user: { id: user.id, name: user.name } });
}

// ---------- app API ----------

async function getMe(c, request, user) {
  const DB = c.env.DB;
  const [links, services, rep] = await DB.batch([
    DB.prepare('SELECT id, character, account, league, verified_at FROM links WHERE discord_id = ? ORDER BY id').bind(user.id),
    DB.prepare(`${SERVICE_SELECT} WHERE s.discord_id = ? AND s.expires_at > ? ORDER BY s.created_at DESC`).bind(user.id, c.now),
    repStmt(c, user.id),
  ]);
  const r = toRep(rep.results[0]);
  return json({
    user: { id: user.id, name: user.name },
    links: links.results.map(linkOut),
    services: services.results.map((s) => serviceOut(s, r)),
    rep: r,
    verifyUrl: /^https:\/\/(discord\.com|discord\.gg)\//.test(c.env.VERIFY_URL || '') ? c.env.VERIFY_URL : null,
  });
}

async function getRequests(c, request, user) {
  const rows = await c.env.DB.prepare(
    'SELECT id, service_id, character, title, qty, created_at, vouched FROM requests WHERE requester_id = ? AND created_at > ? ORDER BY created_at DESC LIMIT 100',
  )
    .bind(user.id, c.now - VOUCH_MAX)
    .all();
  return json({ requests: rows.results.map((r) => requestOut(r, c.now)) });
}

const ROUTES = [
  ['GET', /^\/v1\/me$/, getMe],
  ['POST', /^\/v1\/links$/, async (c, req, user) => json({ link: await addLink(c, user, await readJson(req)) })],
  ['DELETE', /^\/v1\/links\/(\d{1,15})$/, async (c, req, user, m) => (await removeLink(c, writer(user), intId(m[1])), json({ ok: true }))],
  ['POST', /^\/v1\/services$/, async (c, req, user) => json({ service: await createService(c, user, await readJson(req), true) })],
  ['POST', /^\/v1\/services\/(\d{1,15})\/renew$/, async (c, req, user, m) => json({ service: await renewService(c, user, intId(m[1])) })],
  ['DELETE', /^\/v1\/services\/(\d{1,15})$/, async (c, req, user, m) => (await deleteService(c, writer(user), intId(m[1])), json({ ok: true }))],
  [
    'POST',
    /^\/v1\/requests$/,
    async (c, req, user) => {
      const body = await readJson(req);
      return json({ request: (await createRequest(c, user, intId(body.serviceId), body.qty)).request });
    },
  ],
  ['GET', /^\/v1\/requests$/, getRequests],
  [
    'POST',
    /^\/v1\/vouches$/,
    async (c, req, user) => {
      const body = await readJson(req);
      return json({ ok: true, rep: await vouchFor(c, user, intId(body.requestId), body.stars, body.text, 'app') });
    },
  ],
  [
    'POST',
    /^\/v1\/logout$/,
    async (c, req, user) => {
      // Signing out takes the ads down: nobody can answer for them anymore.
      const DB = c.env.DB;
      const [, gone] = await DB.batch([
        DB.prepare('DELETE FROM sessions WHERE token_hash = ?').bind(user.tokenHash),
        DB.prepare('DELETE FROM services WHERE discord_id = ? RETURNING league, kind').bind(user.id),
      ]);
      for (const r of gone.results) invalidate(c, r.league, r.kind);
      return json({ ok: true });
    },
  ],
];

async function route(c, request, url) {
  const { pathname: p } = url;
  const m = request.method;
  if (m === 'GET' && p === '/oauth/start') return oauthStart(c, request, url);
  if (m === 'GET' && p === '/oauth/callback') return url.searchParams.has('error') ? page('denied', 400) : oauthCallback(c, request, url);
  if (m === 'GET' && p === '/oauth/done') return page('done');
  if (m === 'POST' && p === '/oauth/claim') return oauthClaim(c, request);
  if (m === 'POST' && p === '/discord') return discordInteraction(c, request);
  if (m === 'GET' && p === '/v1/services') return listServices(c, url);
  const rep = m === 'GET' && /^\/v1\/rep\/(\d{17,20})$/.exec(p);
  if (rep) return json({ rep: await repOf(c, rep[1]) });
  const hit = ROUTES.find(([method, re]) => method === m && re.test(p));
  if (!hit) fail('not_found');
  const user = await sessionUser(c, request);
  return hit[2](c, request, user, hit[1].exec(p));
}

// ---------- Discord interactions ----------

let keyCache = { hex: '', key: null };

async function verifyDiscord(env, headers, raw) {
  const sig = hexBytes(headers.get('x-signature-ed25519') || '');
  const ts = headers.get('x-signature-timestamp') || '';
  const hex = env.DISCORD_PUBLIC_KEY || '';
  if (!sig || sig.length !== 64 || !/^\d{1,13}$/.test(ts) || !hex) return false;
  // A captured signed click (an approval, say) must not be replayable later.
  if (Math.abs(Date.now() / 1000 - Number(ts)) > INTERACTION_SKEW_S) return false;
  try {
    if (keyCache.hex !== hex) {
      const bytes = hexBytes(hex);
      if (!bytes || bytes.length !== 32) return false;
      keyCache = { hex, key: await crypto.subtle.importKey('raw', bytes, { name: 'Ed25519' }, false, ['verify']) };
    }
    return await crypto.subtle.verify({ name: 'Ed25519' }, keyCache.key, sig, enc.encode(ts + raw));
  } catch {
    return false;
  }
}

const MSG = {
  bad_input: ['Algum campo está inválido. Confira e tente de novo.', 'Some field is invalid. Check it and try again.'],
  login: ['Ligue sua conta primeiro com /ligar.', 'Link your account first with /ligar.'],
  banned: ['Sua conta está bloqueada aqui.', 'Your account is blocked here.'],
  not_found: ['Não encontrei isso.', 'I could not find that.'],
  taken: ['Esse personagem já está ligado a outra pessoa.', 'That character is already linked to someone else.'],
  limit: ['Você chegou ao limite. Tente mais tarde.', 'You reached the limit. Try again later.'],
  full_service: ['Você já tem 2 serviços no ar. Apague um para anunciar outro.', 'You already have 2 services up. Delete one to post another.'],
  full_sell: ['Você já tem 4 vendas no ar. Apague uma para anunciar outra.', 'You already have 4 sales up. Delete one to post another.'],
  too_soon: ['Ainda é cedo: espere 15 minutos depois do pedido.', 'Too soon: wait 15 minutes after the request.'],
  young: ['Sua conta do Discord é muito nova para avaliar.', 'Your Discord account is too new to rate.'],
  not_verified: ['Esse personagem ainda não foi conferido. Abra um ticket para a equipe conferir.', 'This character is not verified yet. Open a ticket so the team can verify it.'],
  self: ['Isso não vale para você mesmo.', 'You cannot do that to yourself.'],
  already: ['Isso já foi feito.', 'That was already done.'],
  server: ['Algo deu errado. Tente de novo.', 'Something went wrong. Try again.'],
  staff: ['Só a equipe pode usar isso.', 'Only staff can use this.'],
  noVouch: ['Não achei um pedido seu para essa pessoa nos últimos 14 dias.', 'I found no request of yours to that person in the last 14 days.'],
};
const TIER_NAMES = {
  none: ['Sem selo', 'No tier'],
  bronze: ['Bronze', 'Bronze'],
  silver: ['Prata', 'Silver'],
  gold: ['Ouro', 'Gold'],
  platinum: ['Platina', 'Platinum'],
};

const tr = (who, pair) => (String(who.locale || '').startsWith('pt') ? pair[0] : pair[1]);
const ephemeral = (content, extra = {}) => ({ type: 4, data: { content, flags: 64, allowed_mentions: { parse: [] }, ...extra } });
const publicReply = (content, extra = {}) => ({ type: 4, data: { content, allowed_mentions: { parse: [] }, ...extra } });

function readOptions(data) {
  let list = (data && data.options) || [];
  let sub = null;
  if (list[0] && list[0].type === 1) {
    sub = list[0].name;
    list = list[0].options || [];
  }
  return { sub, o: Object.fromEntries(list.map((x) => [x.name, x.value])) };
}

function isStaff(env, who) {
  const ids = String(env.STAFF_ROLES || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  return ids.length > 0 && who.roles.some((r) => ids.includes(r));
}

function requireStaff(c, who) {
  if (!isStaff(c.env, who)) throw new ApiError('staff', 403);
}

async function linkedUser(c, who) {
  const user = await c.env.DB.prepare('SELECT discord_id AS id, name, status FROM users WHERE discord_id = ?').bind(who.id).first();
  if (!user) fail('login');
  return user;
}

async function linkByName(c, name, ownerId) {
  const key = field(name, RE.character).toLowerCase();
  const sql = 'SELECT id, discord_id, character, league FROM links WHERE character_key = ?' + (ownerId ? ' AND discord_id = ?' : '');
  const link = await c.env.DB.prepare(sql)
    .bind(...(ownerId ? [key, ownerId] : [key]))
    .first();
  if (!link) fail('not_found');
  return link;
}

function resolvedName(data, id) {
  const u = data && data.resolved && data.resolved.users && data.resolved.users[id];
  return displayName(u);
}

function repCard(who, name, rep) {
  const avg = rep.average == null ? '' : ` · ${tr(who, ['média', 'average'])} ${rep.average}`;
  return {
    embeds: [
      {
        title: name,
        color: 0xd98a4a,
        description: `${tr(who, ['Reputação', 'Reputation'])}: **${rep.count}** · ${tr(who, TIER_NAMES[rep.tier])}${avg}`,
      },
    ],
  };
}

function newCode() {
  const out = [];
  while (out.length < 8) {
    for (const b of crypto.getRandomValues(new Uint8Array(16))) {
      // 234 = 9 * 26: drop the tail so every letter is equally likely.
      if (b < 234 && out.length < 8) out.push(String.fromCharCode(65 + (b % 26)));
    }
  }
  return out.join('');
}

const COMMAND_HANDLERS = {
  async ligar(c, who) {
    const url = `${c.base}/oauth/start`;
    return ephemeral(tr(who, ['Clique para ligar sua conta do Discord ao Guia do Exilado.', 'Click to link your Discord account to Guia do Exilado.']), {
      components: [{ type: 1, components: [{ type: 2, style: 5, label: tr(who, ['Ligar conta', 'Link account']), url }] }],
    });
  },

  async personagem(c, who, data) {
    const { sub, o } = readOptions(data);
    const user = await linkedUser(c, who);
    if (sub === 'adicionar') {
      const link = await addLink(c, user, { character: o.nome, account: o.conta, league: o.liga });
      return ephemeral(tr(who, [`Personagem **${md(link.character)}** ligado.`, `Character **${md(link.character)}** linked.`]));
    }
    writer(user);
    const link = await linkByName(c, o.nome, user.id);
    await removeLink(c, user, link.id);
    return ephemeral(tr(who, [`Personagem **${md(link.character)}** removido.`, `Character **${md(link.character)}** removed.`]));
  },

  async servico(c, who, data) {
    const { o } = readOptions(data);
    const user = writer(await linkedUser(c, who));
    const link = await linkByName(c, o.personagem, user.id);
    const s = await createService(
      c,
      user,
      { linkId: link.id, kind: 'service', type: o.tipo, title: o.titulo, amount: o.preco, currency: o.moeda, details: o.detalhes },
      false,
    );
    return ephemeral(tr(who, [`Serviço anunciado (ID ${s.id}). Ele some em 7 dias.`, `Service posted (ID ${s.id}). It expires in 7 days.`]));
  },

  async pedir(c, who, data) {
    const { o } = readOptions(data);
    const user = writer(await linkedUser(c, who));
    const key = field(o.personagem, RE.character).toLowerCase();
    const row = await c.env.DB.prepare(
      "SELECT s.id FROM services s JOIN links l ON l.id = s.link_id WHERE l.character_key = ? AND l.verified_at IS NOT NULL AND s.kind = 'service' AND s.expires_at > ? ORDER BY s.created_at DESC LIMIT 1",
    )
      .bind(key, c.now)
      .first();
    if (!row) fail('not_found');
    const { service: s } = await createRequest(c, user, row.id);
    const whisper = tr(who, [
      `@${s.character} Olá! Quero o seu serviço "${s.title}" (${priceText(s)}).`,
      `@${s.character} Hi! I would like your service "${s.title}" (${priceText(s)}).`,
    ]);
    return ephemeral(`${tr(who, ['Pedido anotado. Copie e mande no jogo:', 'Request saved. Copy and send it in game:'])}\n\`\`\`\n${whisper.replace(/`/g, "'")}\n\`\`\``);
  },

  async vouch(c, who, data) {
    const { o } = readOptions(data);
    const user = writer(await linkedUser(c, who));
    const providerId = String(o.usuario || '');
    if (!RE.snowflake.test(providerId)) fail('bad_input');
    if (providerId === user.id) fail('self');
    const rows = await c.env.DB.prepare(
      'SELECT id, created_at FROM requests WHERE requester_id = ? AND created_at > ? AND provider_id = ? AND vouched = 0 ORDER BY created_at DESC LIMIT 20',
    )
      .bind(user.id, c.now - VOUCH_MAX, providerId)
      .all();
    if (!rows.results.length) return ephemeral(tr(who, MSG.noVouch));
    const open = rows.results.find((r) => c.now - r.created_at >= VOUCH_MIN);
    if (!open) fail('too_soon');
    const rep = await vouchFor(c, user, open.id, o.estrelas, o.texto, 'discord');
    return ephemeral(tr(who, [`Avaliação enviada. Reputação de <@${providerId}>: ${rep.count}.`, `Rating sent. <@${providerId}> reputation: ${rep.count}.`]));
  },

  async rep(c, who, data) {
    const { sub, o } = readOptions(data);
    let id;
    let name;
    if (sub === 'personagem') {
      const link = await linkByName(c, o.nome, null);
      id = link.discord_id;
      name = link.character;
    } else {
      id = String(o.usuario || '');
      if (!RE.snowflake.test(id)) fail('bad_input');
      const row = await c.env.DB.prepare('SELECT name FROM users WHERE discord_id = ?').bind(id).first();
      name = row ? row.name : resolvedName(data, id);
    }
    return publicReply('', repCard(who, name, await repOf(c, id)));
  },

  async desligar(c, who) {
    const user = writer(await linkedUser(c, who));
    await deleteUserData(c, user.id);
    c.ctx.waitUntil(userRoles(c.env, user.id, false, ALL_ROLES));
    return ephemeral(tr(who, ['Seus dados foram apagados. As avaliações que você recebeu continuam guardadas.', 'Your data was deleted. Ratings you received are kept.']));
  },

  async conferir(c, who, data) {
    requireStaff(c, who);
    const { o } = readOptions(data);
    const target = String(o.usuario || '');
    if (!RE.snowflake.test(target)) fail('bad_input');
    const link = await linkByName(c, o.personagem, target);
    const code = newCode();
    await c.env.DB.prepare('INSERT INTO verify_codes (code, link_id, staff_id, expires_at) VALUES (?, ?, ?, ?)')
      .bind(code, link.id, who.id, c.now + CODE_TTL)
      .run();
    const ch = md(link.character);
    // The whisper needs an in-game name: the staff member's own declared character, if any.
    const mine = await c.env.DB.prepare('SELECT character FROM links WHERE discord_id = ? ORDER BY id LIMIT 1').bind(who.id).first();
    // Ready to paste in the game chat; without a staff character only the code goes.
    const line = mine ? `@${mine.character} GDE ${code}` : `GDE ${code}`;
    const to = mine ? ` (<@${who.id}>)` : ` para <@${who.id}>`;
    const text = `<@${target}>, entre no jogo com **${ch}**, copie a linha abaixo e cole no chat${to}. Vale por 30 minutos.\n\`\`\`\n${line}\n\`\`\``;
    return publicReply(text, {
      allowed_mentions: { parse: [], users: [target] },
      components: [{ type: 1, components: [{ type: 2, style: 3, label: 'Aprovar', custom_id: `approve:${code}` }] }],
    });
  },

  async banir(c, who, data) {
    requireStaff(c, who);
    const { o } = readOptions(data);
    const id = String(o.usuario || '');
    if (!RE.snowflake.test(id)) fail('bad_input');
    const reason = cleanText(o.motivo, 1, 300);
    const DB = c.env.DB;
    // A ban also ends their sessions and takes their ads down, not just future writes.
    await DB.batch([
      DB.prepare(
        "INSERT INTO users (discord_id, name, status, ban_reason, created_at, updated_at) VALUES (?, ?, 'banned', ?, ?, ?) " +
          "ON CONFLICT (discord_id) DO UPDATE SET status = 'banned', ban_reason = excluded.ban_reason, updated_at = excluded.updated_at",
      ).bind(id, resolvedName(data, id), reason, c.now, c.now),
      DB.prepare('DELETE FROM sessions WHERE discord_id = ?').bind(id),
      DB.prepare('DELETE FROM services WHERE discord_id = ?').bind(id),
    ]);
    listMemo.clear();
    c.ctx.waitUntil(userRoles(c.env, id, false, ALL_ROLES));
    return ephemeral(tr(who, [`<@${id}> bloqueado.`, `<@${id}> banned.`]));
  },

  async desbanir(c, who, data) {
    requireStaff(c, who);
    const { o } = readOptions(data);
    const id = String(o.usuario || '');
    const row = await c.env.DB.prepare(
      "UPDATE users SET status = 'ok', ban_reason = NULL, updated_at = ? WHERE discord_id = ? " +
        'RETURNING discord_id, rep_total, rep_good, rep_sum, EXISTS (SELECT 1 FROM links WHERE links.discord_id = users.discord_id AND verified_at IS NOT NULL) AS verified',
    )
      .bind(c.now, id)
      .first();
    if (!row) fail('not_found');
    listMemo.clear();
    const tier = TIERS.find(([t]) => t === toRep(row).tier);
    c.ctx.waitUntil(userRoles(c.env, id, true, ['ROLE_LINKED', ...(row.verified ? ['ROLE_VERIFIED'] : []), ...(tier ? [tier[2]] : [])]));
    return ephemeral(tr(who, [`<@${id}> desbloqueado.`, `<@${id}> unbanned.`]));
  },

  async apagar(c, who, data) {
    requireStaff(c, who);
    const { o } = readOptions(data);
    const row = await c.env.DB.prepare('DELETE FROM services WHERE id = ? RETURNING league, kind').bind(intId(o.servico_id)).first();
    if (!row) fail('not_found');
    invalidate(c, row.league, row.kind);
    return ephemeral(tr(who, ['Serviço apagado.', 'Service deleted.']));
  },
};

// "Pedir" on a channel post: records the request (so it can be rated) and hands back the whisper.
async function askButton(c, who, customId) {
  const id = Number(/^ask:(\d{1,12})$/.exec(customId)?.[1]);
  if (!id) fail('not_found');
  const user = await linkedUser(c, who);
  const ad = await c.env.DB.prepare('SELECT kind, min_qty FROM services WHERE id = ? AND expires_at > ?').bind(id, c.now).first();
  if (!ad) fail('not_found');
  const bulk = ad.kind !== 'service';
  const { service: s, request } = await createRequest(c, user, id, bulk ? ad.min_qty ?? 1 : undefined);
  const qty = request.qty ?? ad.min_qty ?? 1;
  const cur = CURRENCIES[s.currency];
  const price = s.amount > 0 && cur ? ` por ${fmtNum(s.amount)} ${cur}` : '';
  const whisper = (
    bulk
      ? `@${s.character} Olá, quero comprar ${qty}x ${s.title} por ${fmtNum(s.amount * qty)} ${cur} (Guia do Exilado).`
      : `@${s.character} Olá, quero contratar seu serviço "${s.title}"${price} (Guia do Exilado).`
  ).replace(/`/g, "'");
  return ephemeral(
    `Pedido anotado. Copie e cole no chat do jogo:\n\`\`\`\n${whisper}\n\`\`\`\nDaqui a 15 minutos você pode avaliar com \`/vouch\` ou no app.`,
  );
}

async function approveButton(c, who, customId) {
  if (!isStaff(c.env, who)) return ephemeral(tr(who, MSG.staff));
  const m = /^approve:([A-Z]{8})$/.exec(customId);
  if (!m) fail('not_found');
  const DB = c.env.DB;
  const row = await DB.prepare(
    'SELECT v.link_id, l.discord_id, l.character FROM verify_codes v JOIN links l ON l.id = v.link_id WHERE v.code = ? AND v.expires_at > ?',
  )
    .bind(m[1], c.now)
    .first();
  if (!row) return ephemeral('Esse código venceu. Use /conferir de novo.');
  await DB.batch([
    DB.prepare('UPDATE links SET verified_at = ?, verified_by = ? WHERE id = ?').bind(c.now, who.id, row.link_id),
    DB.prepare('DELETE FROM verify_codes WHERE code = ?').bind(m[1]),
  ]);
  c.ctx.waitUntil(setRole(c.env, row.discord_id, 'ROLE_VERIFIED', true));
  const ch = md(row.character);
  return {
    type: 7,
    data: {
      content: `**${ch}** de <@${row.discord_id}> conferido por <@${who.id}>.`,
      allowed_mentions: { parse: [] },
      components: [],
    },
  };
}

async function discordInteraction(c, request) {
  const raw = await readBody(request, MAX_DISCORD_BODY);
  if (raw == null || !(await verifyDiscord(c.env, request.headers, raw))) return json({ error: 'login' }, 401);
  let i;
  try {
    i = JSON.parse(raw);
  } catch {
    fail('bad_input');
  }
  if (i.type === 1) return json({ type: 1 });
  const user = (i.member && i.member.user) || i.user || {};
  const who = { id: String(user.id || ''), roles: (i.member && i.member.roles) || [], locale: i.locale || i.guild_locale || '' };
  try {
    if (!RE.snowflake.test(who.id)) fail('not_found');
    if (i.type === 2) {
      const handler = Object.hasOwn(COMMAND_HANDLERS, i.data && i.data.name) ? COMMAND_HANDLERS[i.data.name] : null;
      if (!handler) fail('not_found');
      return json(await handler(c, who, i.data));
    }
    if (i.type === 3) {
      const id = String((i.data && i.data.custom_id) || '');
      return json(await (id.startsWith('ask:') ? askButton(c, who, id) : approveButton(c, who, id)));
    }
    fail('not_found');
  } catch (err) {
    if (err instanceof ApiError && MSG[err.code]) return json(ephemeral(tr(who, MSG[err.code])));
    console.error(`interaction failed: ${err && err.message}`);
    return json(ephemeral(tr(who, MSG.server)));
  }
}

// ---------- slash command definitions ----------

const STRING = 3;
const INTEGER = 4;
const USER = 6;
const NUMBER = 10;
const SUB = 1;

function opt(type, name, pt, en, extra = {}) {
  return { type, name, description: pt, description_localizations: { 'en-US': en }, required: true, ...extra };
}
function sub(name, pt, en, options) {
  return { type: SUB, name, description: pt, description_localizations: { 'en-US': en }, options };
}
function command(name, pt, en, options = []) {
  return { name, type: 1, description: pt, description_localizations: { 'en-US': en }, options };
}

const charOpt = (name = 'personagem') => opt(STRING, name, 'Nome do personagem', 'Character name', { max_length: 23 });
const userOpt = () => opt(USER, 'usuario', 'Pessoa no Discord', 'Person on Discord');

export const COMMANDS = [
  command('ligar', 'Liga sua conta do Discord ao Guia do Exilado', 'Link your Discord account to Guia do Exilado'),
  command('personagem', 'Seus personagens', 'Your characters', [
    sub('adicionar', 'Liga um personagem seu', 'Link one of your characters', [
      charOpt('nome'),
      opt(STRING, 'conta', 'Sua conta do jogo (Nome#1234)', 'Your game account (Name#1234)', { max_length: 37 }),
      opt(STRING, 'liga', 'Liga do jogo', 'Game league', { max_length: 40 }),
    ]),
    sub('remover', 'Tira um personagem seu', 'Remove one of your characters', [charOpt('nome')]),
  ]),
  command('servico', 'Anuncia um serviço', 'Post a service', [
    opt(STRING, 'tipo', 'Tipo do serviço', 'Service type', {
      choices: [
        { name: 'Ascensão', name_localizations: { 'en-US': 'Ascendancy' }, value: 'ascendancy' },
        { name: 'Chefe', name_localizations: { 'en-US': 'Boss' }, value: 'boss' },
        { name: 'Atlas', name_localizations: { 'en-US': 'Atlas' }, value: 'atlas' },
        { name: 'Mapas', name_localizations: { 'en-US': 'Maps' }, value: 'maps' },
        { name: 'Campanha', name_localizations: { 'en-US': 'Campaign' }, value: 'campaign' },
        { name: 'Craft', name_localizations: { 'en-US': 'Craft' }, value: 'craft' },
        { name: 'Outro', name_localizations: { 'en-US': 'Other' }, value: 'other' },
      ],
    }),
    opt(STRING, 'titulo', 'O que você faz', 'What you offer', { min_length: 3, max_length: 60 }),
    opt(NUMBER, 'preco', 'Quanto custa (até 2 casas decimais)', 'How much it costs (up to 2 decimals)', { min_value: 0.01, max_value: MAX_AMOUNT }),
    opt(STRING, 'moeda', 'Moeda do preço', 'Price currency', {
      choices: Object.entries(CURRENCIES).map(([value, name]) => ({ name, value })),
    }),
    charOpt(),
    opt(STRING, 'detalhes', 'Mais detalhes (opcional)', 'More details (optional)', { required: false, max_length: 300 }),
  ]),
  command('pedir', 'Pede o serviço de um personagem', "Request a character's service", [charOpt()]),
  command('vouch', 'Avalia quem fez um serviço para você', 'Rate someone who did a service for you', [
    userOpt(),
    opt(INTEGER, 'estrelas', 'De 1 a 5', 'From 1 to 5', { min_value: 1, max_value: 5 }),
    opt(STRING, 'texto', 'Comentário (opcional)', 'Comment (optional)', { required: false, max_length: 300 }),
  ]),
  command('rep', 'Mostra a reputação', 'Show reputation', [
    sub('usuario', 'De uma pessoa', 'Of a person', [userOpt()]),
    sub('personagem', 'De um personagem', 'Of a character', [charOpt('nome')]),
  ]),
  command('desligar', 'Apaga seus dados do Guia do Exilado', 'Delete your Guia do Exilado data'),
  command('conferir', 'Equipe: confere o personagem de alguém', "Staff: verify someone's character", [userOpt(), charOpt()]),
  command('banir', 'Equipe: bloqueia alguém', 'Staff: ban someone', [
    userOpt(),
    opt(STRING, 'motivo', 'Motivo', 'Reason', { max_length: 300 }),
  ]),
  command('desbanir', 'Equipe: desbloqueia alguém', 'Staff: unban someone', [userOpt()]),
  command('apagar', 'Equipe: apaga um serviço', 'Staff: delete a service', [
    opt(INTEGER, 'servico_id', 'ID do serviço', 'Service ID', { min_value: 1 }),
  ]),
];

async function registerCommands(env) {
  if (!env.DISCORD_BOT_TOKEN || !env.DISCORD_CLIENT_ID || !env.GUILD_ID) return;
  await discordApi(env, 'PUT', `/applications/${env.DISCORD_CLIENT_ID}/guilds/${env.GUILD_ID}/commands`, COMMANDS);
}

async function cleanup(env, now) {
  const DB = env.DB;
  await DB.batch([
    DB.prepare('DELETE FROM services WHERE expires_at <= ?').bind(now),
    DB.prepare('DELETE FROM sessions WHERE expires_at <= ?').bind(now),
    DB.prepare('DELETE FROM oauth_states WHERE created_at < ?').bind(now - DAY),
    DB.prepare('DELETE FROM verify_codes WHERE expires_at <= ?').bind(now),
    DB.prepare('DELETE FROM limits WHERE day < ?').bind(utcDay(now - 2 * DAY)),
    // Past VOUCH_MAX an unrated request can never be rated again.
    DB.prepare('DELETE FROM requests WHERE vouched = 0 AND created_at < ?').bind(now - VOUCH_MAX - DAY),
  ]);
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const c = { env, ctx, now: Date.now(), base: url.origin };
    try {
      return await route(c, request, url);
    } catch (err) {
      if (err instanceof ApiError) return json({ error: err.code }, err.status);
      console.error(`request failed: ${err && err.message}`);
      return json({ error: 'server' }, 500);
    }
  },

  async scheduled(event, env, ctx) {
    try {
      await cleanup(env, Date.now());
    } catch (err) {
      console.error(`cleanup failed: ${err && err.message}`);
    }
    await registerCommands(env);
  },
};
