'use strict';
// Opens a window of its own for a program that talks to the player: the official installers, Claude's sign-in and Claude itself.
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const cmdPath = (env) => path.join(env.SystemRoot || 'C:\\Windows', 'System32', 'cmd.exe');

/** lines: fixed text only; what changes (paths, keys) goes in vars, so it can never become a command. → true when the window opened. */
function openConsole({ dir, file, lines, vars = {}, env = process.env, spawnFn = spawn }) {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, file), ['@echo off', 'chcp 65001 >nul', ...lines, ''].join('\r\n'), 'utf8');
  const shell = cmdPath(env);
  // ".\\": some PCs do not run a file of the current folder by its bare name.
  const child = spawnFn(shell, ['/d', '/c', 'start', '""', shell, '/d', '/c', '.\\' + file], {
    cwd: dir,
    env: { ...env, ...vars },
    windowsHide: true,
    windowsVerbatimArguments: true,
    stdio: 'ignore',
  });
  return new Promise((resolve) => {
    child.on('error', () => resolve(false));
    child.on('exit', (code) => resolve(code === 0));
  });
}

// The makers' own install commands, as their pages give them.
const INSTALLERS = {
  codex: 'https://chatgpt.com/codex/install.ps1',
  antigravity: 'https://antigravity.google/cli/install.ps1',
  claude: 'https://claude.ai/install.ps1',
};

const installLines = (id) => [
  'title Guia do Exilado',
  `echo Instalador oficial / Official installer: ${INSTALLERS[id]}`,
  'echo.',
  `"%SystemRoot%\\System32\\WindowsPowerShell\\v1.0\\powershell.exe" -NoProfile -ExecutionPolicy Bypass -Command "irm ${INSTALLERS[id]} | iex"`,
  'echo.',
  'echo Pode fechar esta janela e voltar ao Guia. / You can close this window and go back to the Guide.',
  'pause >nul',
];

const openInstaller = (id, dir, over = {}) => openConsole({ dir, file: 'install.cmd', lines: installLines(id), ...over });

module.exports = { openConsole, openInstaller, installLines, cmdPath, INSTALLERS };
