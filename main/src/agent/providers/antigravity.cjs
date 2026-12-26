'use strict';
// Google plan through the official Antigravity CLI: `agy acp` (Agent Client Protocol), one JSON message per line, open between questions.
// The CLI does the sign-in and keeps it. Its work folder is empty and everything but the game tools is denied.
// Pictures go inside the message. Allowing it to read just their folder was tested and let it read any file of the computer.
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { INSTRUCTIONS } = require('../prompt.cjs');
const { TOOL_NAMES } = require('../tools.cjs');

const DENIED = ['command', 'read_file', 'write_file', 'read_url', 'execute_url'];
const SETTINGS = JSON.stringify({ permissions: { allow: ['mcp(guia/*)'], deny: DENIED.map((a) => `${a}(*)`) } });
const STATUS_TIMEOUT_MS = 20_000;
const REQUEST_TIMEOUT_MS = 60_000;

// The CLI runs every server tool through one of its own; only the game ones are worth telling (the others were denied).
const gameTool = (call) => [call?.name, call?.title, ...Object.values(call?.args ?? {}), ...Object.values(call?.rawInput ?? {})].find((v) => TOOL_NAMES.includes(v)) ?? '';

// In this mode the CLI asks before every server tool, even the ones allowed in the settings. Only our own tools get a yes, one use at a time.
function permission({ toolCall, options } = {}) {
  const { name, rawInput } = toolCall ?? {};
  const ours = name === 'call_mcp_tool' && rawInput?.ServerName === 'guia' && TOOL_NAMES.includes(rawInput.ToolName);
  const once = ours && Array.isArray(options) ? options.find((o) => o?.kind === 'allow_once') : null;
  return { outcome: once ? { outcome: 'selected', optionId: once.optionId } : { outcome: 'cancelled' } };
}

class AntigravityProvider {
  constructor({ dir, mcp, dlog = () => {}, spawnFn = spawn, env = process.env }) {
    Object.assign(this, { dir, mcp, dlog, spawnFn, env });
    this.exe = '';
    this.child = null;
    this.ready = null;
    this.signing = null;
    this.session = '';
    this.fresh = true;
    this.turn = null;
    this.nextId = 1;
    this.waiting = new Map();
  }

  run(args, stdio) {
    const cwd = path.join(this.dir, 'work');
    fs.mkdirSync(cwd, { recursive: true });
    return this.spawnFn(this.exe, args, { cwd, env: this.env, windowsHide: true, stdio });
  }

  // Exit code of a short command; null when it never ran or took too long.
  exitOf(child, timeoutMs) {
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        child.kill();
        resolve(null);
      }, timeoutMs);
      const end = (code) => {
        clearTimeout(timer);
        resolve(code);
      };
      child.on('error', () => end(null));
      child.on('exit', end);
    });
  }

  async status() {
    return { signedIn: (await this.exitOf(this.run(['login', '--status'], 'ignore'), STATUS_TIMEOUT_MS)) === 0, plan: '' };
  }

  // The CLI opens Google's page in the browser by itself.
  async signIn(timeoutMs) {
    this.signing = this.run(['login'], 'ignore');
    try {
      return (await this.exitOf(this.signing, timeoutMs)) === 0;
    } finally {
      this.signing = null;
    }
  }

  async signOut() {
    this.close();
    await this.exitOf(this.run(['logout'], 'ignore'), STATUS_TIMEOUT_MS);
  }

  start() {
    this.ready ??= this.boot().catch((err) => {
      this.close();
      throw err;
    });
    return this.ready;
  }

  async boot() {
    const child = this.run(['--settings', SETTINGS, 'acp'], ['pipe', 'pipe', 'ignore']);
    this.child = child;
    let rest = '';
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      const lines = (rest + chunk).split('\n');
      rest = lines.pop();
      for (const line of lines) if (line.trim()) this.receive(line);
    });
    child.stdin.on('error', () => undefined);
    const gone = () => {
      if (this.child === child) this.close();
    };
    child.on('error', gone);
    child.on('exit', gone);
    await this.request('initialize', { protocolVersion: 1, clientCapabilities: {}, clientInfo: { name: 'guia-do-exilado', version: '1' } });
  }

  write(msg) {
    this.child?.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...msg }) + '\n');
  }

  // timeoutMs 0: an answer takes as long as it needs (the player can stop it).
  request(method, params, timeoutMs = REQUEST_TIMEOUT_MS) {
    return new Promise((resolve, reject) => {
      if (!this.child) return reject(new Error('closed'));
      const id = this.nextId++;
      const timer = timeoutMs
        ? setTimeout(() => {
            this.waiting.delete(id);
            reject(new Error('timeout'));
          }, timeoutMs)
        : null;
      this.waiting.set(id, { resolve, reject, timer });
      this.write({ id, method, params });
    });
  }

  receive(line) {
    let msg;
    try {
      msg = JSON.parse(line);
    } catch {
      return;
    }
    if (msg.method && msg.id !== undefined) {
      if (msg.method === 'session/request_permission') this.write({ id: msg.id, result: permission(msg.params?.sessionId === this.session ? msg.params : {}) });
      else this.write({ id: msg.id, error: { code: -32601, message: 'Not supported' } });
      return;
    }
    if (msg.method) {
      if (msg.method === 'session/update' && this.turn && msg.params?.sessionId === this.session) this.update(msg.params.update);
      return;
    }
    const entry = this.waiting.get(msg.id);
    if (!entry) return;
    this.waiting.delete(msg.id);
    clearTimeout(entry.timer);
    if (msg.error) entry.reject(Object.assign(new Error(String(msg.error.message || 'error')), { said: true }));
    else entry.resolve(msg.result ?? {});
  }

  update(u) {
    const turn = this.turn;
    if (u?.sessionUpdate === 'agent_message_chunk' && u.content?.type === 'text' && u.content.text) turn.emit({ type: 'text', text: String(u.content.text), part: String(turn.part) });
    else if (u?.sessionUpdate === 'tool_call') {
      // Text after a tool is another paragraph.
      turn.part++;
      const name = gameTool(u);
      if (name) turn.emit({ type: 'tool', name });
    }
  }

  async send(text, emit, pictures = []) {
    await this.start();
    if (!this.session) {
      const { url, token } = await this.mcp();
      const res = await this.request('session/new', { cwd: path.join(this.dir, 'work'), mcpServers: [{ type: 'http', name: 'guia', url, headers: [{ name: 'Authorization', value: `Bearer ${token}` }] }] });
      this.session = String(res.sessionId ?? '');
      if (!this.session) throw new Error('no session');
      this.fresh = true;
    }
    const said = this.fresh ? `${INSTRUCTIONS}\n\nThe player says:\n${text}` : text;
    this.turn = { emit, part: 0 };
    try {
      const prompt = [...pictures.map((p) => ({ type: 'image', mimeType: p.mime, data: p.data })), { type: 'text', text: said }];
      const res = await this.request('session/prompt', { sessionId: this.session, prompt }, 0);
      this.fresh = false;
      return res.stopReason === 'cancelled' ? { ok: true, stopped: true } : { ok: true };
    } catch (err) {
      if (err.message === 'closed') return { ok: false, code: 'closed' };
      return { ok: false, code: 'provider', message: err.said ? err.message.slice(0, 300) : '' };
    } finally {
      this.turn = null;
    }
  }

  stop() {
    if (this.turn && this.session) this.write({ method: 'session/cancel', params: { sessionId: this.session } });
  }

  reset() {
    this.session = '';
  }

  close() {
    const child = this.child;
    this.child = null;
    this.ready = null;
    this.reset();
    for (const { reject, timer } of this.waiting.values()) {
      clearTimeout(timer);
      reject(new Error('closed'));
    }
    this.waiting.clear();
    this.signing?.kill();
    child?.kill();
  }
}

module.exports = { AntigravityProvider, SETTINGS };
