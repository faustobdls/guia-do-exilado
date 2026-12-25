'use strict';
// Claude plan: the player's own Claude Code, unmodified, opened in its own window with the game tools connected. The sign-in is
// its own too (`claude auth login`), in another window.
// No chat inside the app on purpose: Anthropic only allows its plans inside other products with prior approval
// (https://code.claude.com/docs/en/legal-and-compliance). When there is one, this class gains send/stop/reset like the others.
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { INSTRUCTIONS } = require('../prompt.cjs');
const { cmdPath, openConsole } = require('./console.cjs');

// The key goes through the environment, so it is never written to disk.
const OPEN = ['title Claude - Guia do Exilado', 'call "%GUIA_CLAUDE%" --mcp-config mcp.json --strict-mcp-config --tools "" --allowedTools "mcp__guia" --append-system-prompt-file prompt.md'];
const LOGIN = ['title Claude - Guia do Exilado', 'call "%GUIA_CLAUDE%" auth login --claudeai', 'if errorlevel 1 pause'];
const MCP = JSON.stringify({ mcpServers: { guia: { type: 'http', url: '${GUIA_AGENT_URL}', headers: { Authorization: 'Bearer ${GUIA_AGENT_TOKEN}' } } } }, null, 2);
const STATUS_TIMEOUT_MS = 20_000;
const POLL_MS = 2_000;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

class ClaudeProvider {
  constructor({ dir, mcp, spawnFn = spawn, env = process.env, pollMs = POLL_MS }) {
    Object.assign(this, { dir, mcp, spawnFn, env, pollMs });
    this.exe = '';
    this.closed = false;
  }

  get work() {
    return path.join(this.dir, 'work');
  }

  console(file, lines, vars = {}) {
    return openConsole({ dir: this.work, file, lines, vars: { GUIA_CLAUDE: this.exe, ...vars }, env: this.env, spawnFn: this.spawnFn });
  }

  // Exit code only: what it prints names the account.
  status() {
    const child = this.spawnFn(cmdPath(this.env), ['/d', '/s', '/c', '"call "%GUIA_CLAUDE%" auth status"'], {
      env: { ...this.env, GUIA_CLAUDE: this.exe },
      windowsHide: true,
      windowsVerbatimArguments: true,
      stdio: 'ignore',
    });
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        child.kill();
        reject(new Error('timeout'));
      }, STATUS_TIMEOUT_MS);
      child.on('error', (err) => {
        clearTimeout(timer);
        reject(err);
      });
      child.on('exit', (code) => {
        clearTimeout(timer);
        resolve({ signedIn: code === 0, plan: '' });
      });
    });
  }

  // The window is the program's own, so only asking it tells when the player finished.
  async signIn(timeoutMs) {
    if (!(await this.console('login.cmd', LOGIN))) return false;
    const end = Date.now() + timeoutMs;
    while (!this.closed && Date.now() < end) {
      await sleep(this.pollMs);
      if ((await this.status().catch(() => ({ signedIn: false }))).signedIn) return true;
    }
    return false;
  }

  async open() {
    const { url, token } = await this.mcp();
    fs.mkdirSync(this.work, { recursive: true });
    fs.writeFileSync(path.join(this.work, 'mcp.json'), MCP, 'utf8');
    fs.writeFileSync(path.join(this.work, 'prompt.md'), INSTRUCTIONS, 'utf8');
    return this.console('claude.cmd', OPEN, { GUIA_AGENT_URL: url, GUIA_AGENT_TOKEN: token });
  }

  close() {
    this.closed = true;
  }
}

module.exports = { ClaudeProvider, OPEN, LOGIN, MCP };
