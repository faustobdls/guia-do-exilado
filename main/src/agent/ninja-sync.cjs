'use strict';
// Meu personagem kept in step with poe.ninja: account typed in Settings + character name from Client.txt → its PoB export.
const { modelPath } = require('../follow/import-ninja.cjs');
const { FollowError } = require('../follow/follow-errors.cjs');

const SITE = 'https://poe.ninja';
const ACCOUNT = /^[^\s#/\\?%]{2,60}[#-]\d{3,6}$/;
const MAX_NAME = 60;

// "Name#1234" → "Name-1234", the way poe.ninja writes it in addresses; '' when it is not an account name.
function accountSlug(raw) {
  const text = String(raw ?? '').trim();
  return ACCOUNT.test(text) ? text.replace(/#(\d+)$/, '-$1') : '';
}

const profileUrl = (account) => `${SITE}/poe2/profile/${encodeURIComponent(account)}`;
const characterUrl = (account, league, name) => `${profileUrl(account)}/${encodeURIComponent(league)}/character/${encodeURIComponent(name)}`;
const listPath = (account) => `/poe2/api/profile/characters/${encodeURIComponent(account)}/0`;

const timeOf = (v) => {
  const ms = Date.parse(String(v ?? ''));
  return Number.isFinite(ms) ? ms : 0;
};

function cleanList(json) {
  if (!Array.isArray(json)) return [];
  return json
    .filter((c) => c && typeof c.name === 'string' && typeof c.leagueUrl === 'string' && c.name && c.leagueUrl)
    .map((c) => ({
      name: c.name,
      level: Number.isInteger(c.level) ? c.level : null,
      className: typeof c.className === 'string' ? c.className : '',
      league: typeof c.league === 'string' ? c.league : c.leagueUrl,
      leagueUrl: c.leagueUrl,
      updated: timeOf(c.updated),
    }));
}

// A character keeps its old leagues in the list and a name can be used again: the newest entry is the one being played.
function pickCharacter(list, name) {
  const wanted = String(name ?? '').trim().toLowerCase();
  if (!wanted) return null;
  return list.filter((c) => c.name.toLowerCase() === wanted).sort((a, b) => b.updated - a.updated)[0] ?? null;
}

function parse(res) {
  if (res.status === 404) return null;
  if (res.status !== 200) throw new FollowError(res.status === 403 || res.status === 429 ? 'blocked' : 'network');
  try {
    return JSON.parse(res.body);
  } catch {
    throw new FollowError('invalid');
  }
}

/** Characters of the account for the picker, one entry per name (the newest), the last updated first. → { ok, list } or { ok: false, code }. */
async function listCharacters({ account: raw, silent }, deps) {
  const account = accountSlug(raw);
  if (!account) return { ok: false, code: 'account' };
  try {
    const json = parse(await deps.pageFetch('ninja', profileUrl(account), listPath(account), { silent: silent === true }));
    if (!json) return { ok: false, code: 'no-account' };
    const seen = new Set();
    const list = cleanList(json)
      .sort((a, b) => b.updated - a.updated)
      .filter((c) => !seen.has(c.name.toLowerCase()) && seen.add(c.name.toLowerCase()))
      .map(({ name, level, className, league, updated }) => ({ name, level, className, league, updated }));
    return { ok: true, list };
  } catch (err) {
    return { ok: false, code: err instanceof FollowError ? err.code : 'network' };
  }
}

/**
 * opts: account, name, newerThan (ms: what the app already has; 0 = always), silent (never opens the site's check).
 * → { ok, xmlPath, meta, url, updated, league } or { ok: false, code }.
 */
async function syncCharacter(opts, deps) {
  const account = accountSlug(opts.account);
  const name = String(opts.name ?? '').trim();
  if (!account) return { ok: false, code: 'account' };
  if (!name || name.length > MAX_NAME) return { ok: false, code: 'name' };
  const silent = opts.silent === true;
  try {
    const list = parse(await deps.pageFetch('ninja', profileUrl(account), listPath(account), { silent }));
    if (!list) return { ok: false, code: 'no-account' };
    const found = pickCharacter(cleanList(list), name);
    if (!found) return { ok: false, code: 'no-character' };
    if (opts.newerThan > 0 && found.updated <= opts.newerThan) return { ok: false, code: 'same', updated: found.updated };
    const url = characterUrl(account, found.leagueUrl, found.name);
    const model = parse(await deps.pageFetch('ninja', url, modelPath({ account, league: found.leagueUrl, character: found.name }), { silent }));
    const code = model?.charModel?.pathOfBuildingExport;
    if (typeof code !== 'string' || !code.trim()) return { ok: false, code: 'no-character' };
    const saved = await deps.save(code);
    if (!saved.ok) return { ok: false, code: 'invalid' };
    return { ...saved, url, league: found.league, updated: timeOf(model.charModel.updatedUtc) || found.updated };
  } catch (err) {
    return { ok: false, code: err instanceof FollowError ? err.code : 'network' };
  }
}

Object.assign(exports, { accountSlug, cleanList, pickCharacter, listCharacters, syncCharacter, characterUrl });
