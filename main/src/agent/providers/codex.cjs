'use strict';
// ChatGPT plan through the official Codex program: `codex app-server`, one JSON message per line.
// It gets a home of its own, so the player's Codex settings, servers and history stay out of it. Codex does the sign-in and keeps it.
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { INSTRUCTIONS } = require('../prompt.cjs');

const REQUEST_TIMEOUT_MS = 30_000;
const TOKEN_ENV = 'GUIA_AGENT_TOKEN';
const SIGN_IN_HOSTS = /^(auth\.openai\.com|chatgpt\.com|auth\.chatgpt\.com)$/i;
// Everything a coding agent can do that this one must not.
const OFF = ['shell_tool', 'unified_exec', 'view_image', 'apps', 'plugins', 'browser_use', 'computer_use', 'image_generation', 'multi_agent', 'hooks', 'tool_suggest', 'skill_mcp_dependency_install', 'in_app_browser'];

const toml = (v) => (typeof v === 'string' ? JSON.stringify(v) : String(v));

function launchArgs(mcpUrl) {
  const config = {
    'mcp_servers.guia.url': mcpUrl,
    'mcp_servers.guia.bearer_token_env_var': TOKEN_ENV,
    'mcp_servers.guia.default_tools_approval_mode': 'approve',
    'mcp_servers.guia.tool_timeout_sec': 300,
    sandbox_mode: 'read-only',
    approval_policy: 'never',
    web_search: 'disabled',
    cli_auth_credentials_store: 'auto',
    project_doc_max_bytes: 0,
    ...Object.fromEntries(OFF.map((f) => [`features.${f}`, false])),
  };
  return ['app-server', ...Object.entries(config).flatMap(([k, v]) => ['-c', `${k}=${toml(v)}`])];
}

// What Codex may ask in the middle of an answer: always no. This agent only has the game tools.
function refusal(method) {
  if (method === 'item/commandExecution/requestApproval' || method === 'item/fileChange/requestApproval') return { decision: 'decline' };
  if (method === 'mcpServer/elicitation/request') return { action: 'decline', content: null, _meta: null };
  return null;
}

class CodexProvider {
  constructor({ dir, mcp, openUrl, dlog = () => {}, spawnFn = spawn, env = process.env }) {
    Object.assign(this, { dir, mcp, openUrl, dlog, spawnFn, env });
    this.exe = '';
    this.child = null;
    this.ready = null;
    this.nextId = 1;
    this.waiting = new Map();
    this.threadId = '';
    this.turn = null;
    this.login = null;
  }

  async start() {
    this.ready ??= this.boot().catch((err) => {
      this.close();
      throw err;
    });
    return this.ready;
  }

  async boot() {
    const { url, token } = await this.mcp();
    const home = path.join(this.dir, 'home');
    this.work = path.join(this.dir, 'work');
    fs.mkdirSync(home, { recursive: true });
    fs.mkdirSync(this.work, { recursive: true });
    const env = { ...this.env, CODEX_HOME: home, [TOKEN_ENV]: token };
    // A key in the environment would be charged instead of the plan.
    delete env.OPENAI_API_KEY;
    delete env.CODEX_API_KEY;
    const child = this.spawnFn(this.exe, launchArgs(url), { cwd: this.work, env, windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });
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
    await this.request('initialize', { clientInfo: { name: 'guia_do_exilado', title: 'Guia do Exilado', version: '1' } });
    this.write({ method: 'initialized', params: {} });
  }

  write(msg) {
    this.child?.stdin.write(JSON.stringify(msg) + '\n');
  }

  request(method, params) {
    return new Promise((resolve, reject) => {
      if (!this.child) return reject(new Error('closed'));
      const id = this.nextId++;
      const timer = setTimeout(() => {
        this.waiting.delete(id);
        reject(new Error('timeout'));
      }, REQUEST_TIMEOUT_MS);
      this.waiting.set(id, { resolve, reject, timer });
      this.write({ method, id, params });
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
      const answer = refusal(msg.method);
      this.write(answer ? { id: msg.id, result: answer } : { id: msg.id, error: { code: -32601, message: 'Not supported' } });
      return;
    }
    if (msg.method) return this.notice(msg.method, msg.params ?? {});
    const entry = this.waiting.get(msg.id);
    if (!entry) return;
    this.waiting.delete(msg.id);
    clearTimeout(entry.timer);
    if (msg.error) entry.reject(new Error(String(msg.error.message || 'error')));
    else entry.resolve(msg.result ?? {});
  }

  notice(method, p) {
    if (method === 'account/login/completed') {
      this.login?.(p.success === true);
      return;
    }
    const turn = this.turn;
    if (!turn || p.threadId !== this.threadId) return;
    if (method === 'item/agentMessage/delta') turn.emit({ type: 'text', text: String(p.delta ?? ''), part: String(p.itemId ?? '') });
    else if (method === 'item/started' && p.item?.type === 'mcpToolCall') turn.emit({ type: 'tool', name: String(p.item.tool ?? '') });
    else if (method === 'error' && !p.willRetry) turn.error = String(p.error?.message ?? '');
    else if (method === 'turn/completed') {
      const status = p.turn?.status;
      const message = p.turn?.error?.message || turn.error;
      turn.end(status === 'completed' ? { ok: true } : status === 'interrupted' ? { ok: true, stopped: true } : { ok: false, code: 'provider', message: String(message || '').slice(0, 300) });
    }
  }

  async status() {
    await this.start();
    const { account } = await this.request('account/read', { refreshToken: false });
    // Only the plan is used here: a key typed into Codex does not count.
    return { signedIn: account?.type === 'chatgpt', plan: account?.type === 'chatgpt' ? String(account.planType ?? '') : '' };
  }

  async signIn(timeoutMs) {
    await this.start();
    const res = await this.request('account/login/start', { type: 'chatgpt' });
    let host = '';
    try {
      host = new URL(res.authUrl).hostname;
    } catch {
      /* refused below */
    }
    if (!SIGN_IN_HOSTS.test(host) || !this.openUrl(res.authUrl)) throw new Error('unexpected sign-in page');
    return new Promise((resolve) => {
      const timer = setTimeout(() => this.login?.(false), timeoutMs);
      this.login = (ok) => {
        clearTimeout(timer);
        this.login = null;
        resolve(ok);
      };
    });
  }

  async signOut() {
    await this.start();
    await this.request('account/logout', undefined);
    this.reset();
  }

  async send(text, emit, pictures = []) {
    await this.start();
    if (!this.threadId) {
      const res = await this.request('thread/start', { cwd: this.work, sandbox: 'read-only', approvalPolicy: 'never', developerInstructions: INSTRUCTIONS, ephemeral: true });
      this.threadId = String(res.thread?.id ?? '');
      if (!this.threadId) throw new Error('no thread');
    }
    // Codex takes pictures as files: they live only during the answer.
    const files = pictures.map((p, i) => {
      const file = path.join(this.work, `picture-${i}.jpg`);
      fs.writeFileSync(file, Buffer.from(p.data, 'base64'));
      return file;
    });
    const done = new Promise((resolve) => {
      this.turn = { id: '', emit, error: '', end: resolve };
    });
    try {
      const res = await this.request('turn/start', { threadId: this.threadId, input: [...files.map((file) => ({ type: 'localImage', path: file })), { type: 'text', text, text_elements: [] }] });
      if (this.turn) this.turn.id = String(res.turn?.id ?? '');
      return await done;
    } finally {
      this.turn = null;
      for (const file of files) fs.rmSync(file, { force: true });
    }
  }

  stop() {
    if (this.turn?.id) void this.request('turn/interrupt', { threadId: this.threadId, turnId: this.turn.id }).catch(() => undefined);
  }

  reset() {
    this.threadId = '';
  }

  close() {
    const child = this.child;
    this.child = null;
    this.ready = null;
    this.threadId = '';
    for (const { reject, timer } of this.waiting.values()) {
      clearTimeout(timer);
      reject(new Error('closed'));
    }
    this.waiting.clear();
    this.login?.(false);
    this.turn?.end({ ok: false, code: 'closed' });
    child?.kill();
  }
}

module.exports = { CodexProvider, launchArgs, refusal };
