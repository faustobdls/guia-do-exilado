'use strict';
// Google plan through the official Antigravity CLI: one headless run per message, the conversation continued by its id.
// The CLI does the sign-in and keeps it. Its work folder is empty and everything but the game tools is denied.
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { INSTRUCTIONS } = require('../prompt.cjs');
const { TOOL_NAMES } = require('../tools.cjs');

const DENIED = ['command', 'read_file', 'write_file', 'read_url', 'execute_url'];
const SETTINGS = JSON.stringify({ permissions: { allow: ['mcp(guia/*)'], deny: DENIED.map((a) => `${a}(*)`) } });
const STATUS_TIMEOUT_MS = 20_000;

function runArgs(text, conversation) {
  // --prompt=… in one piece: a message that starts with "-" must not become a flag.
  return [`--prompt=${text}`, '--output-format', 'stream-json', '--settings', SETTINGS, ...(conversation ? ['--conversation', conversation] : [])];
}

// The CLI runs every server tool through one of its own; only the game ones are worth telling (the others were denied).
const gameTool = (info) => [info?.name, ...Object.values(info?.parameters ?? {})].find((v) => TOOL_NAMES.includes(v)) ?? '';

class AntigravityProvider {
  constructor({ dir, mcp, dlog = () => {}, spawnFn = spawn, env = process.env }) {
    Object.assign(this, { dir, mcp, dlog, spawnFn, env });
    this.exe = '';
    this.child = null;
    this.signing = null;
    this.stopped = false;
    this.conversation = '';
  }

  folder() {
    const work = path.join(this.dir, 'work');
    fs.mkdirSync(path.join(work, '.agents'), { recursive: true });
    return work;
  }

  get mcpFile() {
    return path.join(this.dir, 'work', '.agents', 'mcp_config.json');
  }

  run(args, stdio, extra = {}) {
    return this.spawnFn(this.exe, args, { cwd: this.folder(), env: this.env, windowsHide: true, stdio, ...extra });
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
    await this.exitOf(this.run(['logout'], 'ignore'), STATUS_TIMEOUT_MS);
    this.reset();
  }

  async send(text, emit) {
    const { url, token } = await this.mcp();
    this.folder();
    fs.writeFileSync(this.mcpFile, JSON.stringify({ mcpServers: { guia: { serverUrl: url, headers: { Authorization: `Bearer ${token}` }, timeoutSeconds: 300 } } }), 'utf8');
    this.stopped = false;
    const prompt = this.conversation ? text : `${INSTRUCTIONS}\n\nThe player says:\n${text}`;
    const child = this.run(runArgs(prompt, this.conversation), ['ignore', 'pipe', 'ignore']);
    this.child = child;
    let rest = '';
    let outcome = null;
    let wrote = false;
    const event = (line) => {
      let ev;
      try {
        ev = JSON.parse(line);
      } catch {
        return;
      }
      const step = ev.step_update;
      if (step?.step_type === 'agent_response' && step.text_delta) {
        wrote = true;
        emit({ type: 'text', text: String(step.text_delta), part: String(step.step_index ?? '') });
      } else if (step?.step_type === 'tool' && step.state === 'ACTIVE') {
        const name = gameTool(step.tool_info);
        if (name) emit({ type: 'tool', name });
      }
      if (ev.result) outcome = ev.result;
    };
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      const lines = (rest + chunk).split('\n');
      rest = lines.pop();
      for (const line of lines) if (line.trim()) event(line);
    });
    await new Promise((resolve) => {
      child.on('error', resolve);
      child.on('close', resolve);
    });
    if (this.child === child) this.child = null;
    if (rest.trim()) event(rest);
    if (this.stopped) return { ok: true, stopped: true };
    if (outcome?.status !== 'SUCCESS') return { ok: false, code: 'provider', message: String(outcome?.error?.message ?? outcome?.error ?? '').slice(0, 300) };
    this.conversation = String(outcome.conversation_id ?? '');
    if (!wrote && outcome.response) emit({ type: 'text', text: String(outcome.response), part: 'final' });
    return { ok: true };
  }

  stop() {
    if (!this.child) return;
    this.stopped = true;
    this.child.kill();
  }

  reset() {
    this.conversation = '';
  }

  close() {
    this.stop();
    this.signing?.kill();
    this.reset();
    // It holds the key of the server that is closing.
    fs.rmSync(this.mcpFile, { force: true });
  }
}

module.exports = { AntigravityProvider, runArgs, SETTINGS };
