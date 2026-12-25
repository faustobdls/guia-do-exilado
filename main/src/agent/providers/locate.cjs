'use strict';
// Finds the official programs the player installed. Only full local paths are ever run, never a name left for Windows to look up.
const fs = require('node:fs');
const path = require('node:path');
const { isNetworkPath } = require('../../app/security.cjs');

const isFile = (p) => {
  try {
    return fs.statSync(p).isFile();
  } catch {
    return false;
  }
};

const pathFolders = (env) =>
  String(env.PATH ?? env.Path ?? '')
    .split(path.delimiter)
    .map((d) => d.trim().replace(/^"|"$/g, ''))
    .filter((d) => path.isAbsolute(d) && !isNetworkPath(d));

// The npm package keeps the real program a few folders down; its .cmd wrapper would need a shell.
function findInside(dir, file, depth) {
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return '';
  }
  if (entries.some((e) => e.isFile() && e.name.toLowerCase() === file)) return path.join(dir, file);
  if (depth <= 0) return '';
  for (const e of entries) {
    const hit = e.isDirectory() ? findInside(path.join(dir, e.name), file, depth - 1) : '';
    if (hit) return hit;
  }
  return '';
}

function candidates(id, env) {
  const local = env.LOCALAPPDATA || '';
  const home = env.USERPROFILE || '';
  const known = {
    codex: [local && path.join(local, 'Programs', 'OpenAI', 'Codex', 'bin', 'codex.exe')],
    antigravity: [local && path.join(local, 'agy', 'bin', 'agy.exe')],
    claude: [home && path.join(home, '.local', 'bin', 'claude.exe')],
  }[id];
  const names = { codex: ['codex.exe'], antigravity: ['agy.exe'], claude: ['claude.exe', 'claude.cmd'] }[id];
  return [...known.filter(Boolean), ...pathFolders(env).flatMap((d) => names.map((n) => path.join(d, n)))];
}

function locate(id, env = process.env) {
  const direct = candidates(id, env).find((p) => !isNetworkPath(p) && isFile(p));
  if (direct) return direct;
  if (id === 'codex' && env.APPDATA) return findInside(path.join(env.APPDATA, 'npm', 'node_modules', '@openai'), 'codex.exe', 7);
  return '';
}

module.exports = { locate };
