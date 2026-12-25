'use strict';
// Claude plan: the player's own Claude Code, unmodified, opened in its own window with the game tools connected.
// No chat inside the app on purpose: Anthropic only allows its plans inside other products with prior approval
// (https://code.claude.com/docs/en/legal-and-compliance). When there is one, this class gains status/signIn/send like the others.
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { INSTRUCTIONS } = require('../prompt.cjs');

// The key goes through the environment, so it is never written to disk. Without quotes or variables of ours in the text,
// a folder name can never turn into a command.
const SCRIPT = [
  '@echo off',
  'chcp 65001 >nul',
  'title Claude - Guia do Exilado',
  'call "%GUIA_CLAUDE%" --mcp-config mcp.json --strict-mcp-config --tools "" --allowedTools "mcp__guia" --append-system-prompt-file prompt.md',
  '',
].join('\r\n');
const MCP = JSON.stringify({ mcpServers: { guia: { type: 'http', url: '${GUIA_AGENT_URL}', headers: { Authorization: 'Bearer ${GUIA_AGENT_TOKEN}' } } } }, null, 2);

class ClaudeProvider {
  constructor({ dir, mcp, spawnFn = spawn, env = process.env }) {
    Object.assign(this, { dir, mcp, spawnFn, env });
    this.exe = '';
  }

  async open() {
    const { url, token } = await this.mcp();
    const work = path.join(this.dir, 'work');
    fs.mkdirSync(work, { recursive: true });
    fs.writeFileSync(path.join(work, 'mcp.json'), MCP, 'utf8');
    fs.writeFileSync(path.join(work, 'prompt.md'), INSTRUCTIONS, 'utf8');
    fs.writeFileSync(path.join(work, 'claude.cmd'), SCRIPT, 'utf8');
    const shell = path.join(this.env.SystemRoot || 'C:\\Windows', 'System32', 'cmd.exe');
    const child = this.spawnFn(shell, ['/d', '/c', 'start', '""', shell, '/d', '/c', 'claude.cmd'], {
      cwd: work,
      env: { ...this.env, GUIA_CLAUDE: this.exe, GUIA_AGENT_URL: url, GUIA_AGENT_TOKEN: token },
      windowsHide: true,
      windowsVerbatimArguments: true,
      stdio: 'ignore',
    });
    return new Promise((resolve) => {
      child.on('error', () => resolve(false));
      child.on('exit', (code) => resolve(code === 0));
    });
  }

  close() {}
}

module.exports = { ClaudeProvider, SCRIPT, MCP };
