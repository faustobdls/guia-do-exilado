'use strict';
// Claude plan: the player's own Claude Code, unmodified. The sign-in is its own (`claude auth login`), in its own window.
// open(): Claude Code in its window with the game tools connected. send(): the chat inside the app, one run per message.
// Anthropic only allows its plans inside other products with prior approval (https://code.claude.com/docs/en/legal-and-compliance),
// so the chat is a local prototype: agent-ipc.cjs offers it only when the app runs from the source, never in an installer.
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { INSTRUCTIONS } = require('../prompt.cjs');
const { cmdPath, openConsole } = require('./console.cjs');

// The key goes through the environment, so it is never written to disk.
const OPEN = ['title Claude - Guia do Exilado', 'call "%GUIA_CLAUDE%" --mcp-config mcp.json --strict-mcp-config --tools "" --allowedTools "mcp__guia" --append-system-prompt-file prompt.md'];
const LOGIN = ['title Claude - Guia do Exilado', 'call "%GUIA_CLAUDE%" auth login --claudeai', 'if errorlevel 1 pause'];
const MCP = JSON.stringify({ mcpServers: { guia: { type: 'http', url: '${GUIA_AGENT_URL}', headers: { Authorization: 'Bearer ${GUIA_AGENT_TOKEN}' } } } }, null, 2);
// Fixed text: the message goes through stdin and the conversation id through the environment.
const CHAT = '-p --input-format stream-json --output-format stream-json --include-partial-messages --verbose --mcp-config mcp.json --strict-mcp-config --tools "" --allowedTools "mcp__guia" --setting-sources "" --system-prompt-file prompt.md';
const SESSION = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const STATUS_TIMEOUT_MS = 20_000;
const POLL_MS = 2_000;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

class ClaudeProvider {
  constructor({ dir, mcp, spawnFn = spawn, env = process.env, pollMs = POLL_MS }) {
    Object.assign(this, { dir, mcp, spawnFn, env, pollMs });
    this.exe = '';
    this.closed = false;
    this.child = null;
    this.session = '';
    this.stopped = false;
  }

  get work() {
    return path.join(this.dir, 'work');
  }

  console(file, lines, vars = {}) {
    return openConsole({ dir: this.work, file, lines, vars: { GUIA_CLAUDE: this.exe, ...vars }, env: this.env, spawnFn: this.spawnFn });
  }

  // Through cmd because an npm install is a .cmd file; args is fixed text of this file.
  run(args, options) {
    return this.spawnFn(cmdPath(this.env), ['/d', '/s', '/c', `"call "%GUIA_CLAUDE%" ${args}"`], { windowsHide: true, windowsVerbatimArguments: true, ...options });
  }

  // Exit code only: what it prints names the account.
  status() {
    const child = this.run('auth status', { env: { ...this.env, GUIA_CLAUDE: this.exe }, stdio: 'ignore' });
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

  // Files the program reads, and what they take from the environment.
  async prepare() {
    const { url, token } = await this.mcp();
    fs.mkdirSync(this.work, { recursive: true });
    fs.writeFileSync(path.join(this.work, 'mcp.json'), MCP, 'utf8');
    fs.writeFileSync(path.join(this.work, 'prompt.md'), INSTRUCTIONS, 'utf8');
    return { GUIA_AGENT_URL: url, GUIA_AGENT_TOKEN: token };
  }

  async open() {
    return this.console('claude.cmd', OPEN, await this.prepare());
  }

  async send(text, emit, pictures = []) {
    const vars = await this.prepare();
    const env = { ...this.env, ...vars, GUIA_CLAUDE: this.exe, GUIA_CLAUDE_SESSION: this.session };
    // A key in the environment would be charged instead of the plan.
    delete env.ANTHROPIC_API_KEY;
    delete env.ANTHROPIC_AUTH_TOKEN;
    this.stopped = false;
    const child = this.run(this.session ? `${CHAT} --resume %GUIA_CLAUDE_SESSION%` : CHAT, { cwd: this.work, env, stdio: ['pipe', 'pipe', 'ignore'] });
    this.child = child;
    let rest = '';
    let outcome = null;
    let message = '';
    const event = (line) => {
      let ev;
      try {
        ev = JSON.parse(line);
      } catch {
        return;
      }
      const inner = ev.type === 'stream_event' ? ev.event : null;
      if (inner?.type === 'message_start') message = String(inner.message?.id ?? '');
      else if (inner?.type === 'content_block_start' && inner.content_block?.type === 'tool_use') emit({ type: 'tool', name: String(inner.content_block.name ?? '').replace(/^mcp__guia__/, '') });
      else if (inner?.type === 'content_block_delta' && inner.delta?.type === 'text_delta') emit({ type: 'text', text: String(inner.delta.text ?? ''), part: `${message}:${inner.index}` });
      else if (ev.type === 'result') outcome = ev;
    };
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      const lines = (rest + chunk).split('\n');
      rest = lines.pop();
      for (const line of lines) if (line.trim()) event(line);
    });
    child.stdin.on('error', () => undefined);
    const content = [...pictures.map((p) => ({ type: 'image', source: { type: 'base64', media_type: p.mime, data: p.data } })), { type: 'text', text }];
    child.stdin.end(JSON.stringify({ type: 'user', message: { role: 'user', content } }) + '\n', 'utf8');
    await new Promise((resolve) => {
      child.on('error', resolve);
      child.on('close', resolve);
    });
    if (this.child === child) this.child = null;
    if (rest.trim()) event(rest);
    if (SESSION.test(outcome?.session_id ?? '')) this.session = outcome.session_id;
    if (this.stopped) return { ok: true, stopped: true };
    if (!outcome || outcome.is_error) return { ok: false, code: 'provider', message: String(outcome?.result ?? '').slice(0, 300) };
    return { ok: true };
  }

  // cmd started the program: ending only cmd would leave the answer running.
  stop() {
    if (!this.child) return;
    this.stopped = true;
    this.spawnFn(path.join(path.dirname(cmdPath(this.env)), 'taskkill.exe'), ['/pid', String(this.child.pid), '/t', '/f'], { windowsHide: true, stdio: 'ignore' }).on('error', () => this.child?.kill());
  }

  reset() {
    this.session = '';
  }

  close() {
    this.closed = true;
    this.stop();
  }
}

module.exports = { ClaudeProvider, OPEN, LOGIN, MCP, CHAT };
