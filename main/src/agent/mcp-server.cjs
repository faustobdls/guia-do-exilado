'use strict';
// The game tools as a local MCP server (Streamable HTTP, answers in plain JSON), so any agent program can use them.
// 127.0.0.1 only, a new key on each start, Host checked (anti DNS rebinding) and requests from web pages refused.
const http = require('node:http');
const crypto = require('node:crypto');

const PROTOCOLS = ['2025-11-25', '2025-06-18', '2025-03-26'];
const MAX_BODY = 1024 * 1024;
const NAME = 'guia-do-exilado';

const result = (id, value) => ({ jsonrpc: '2.0', id, result: value });
const failure = (id, code, message) => ({ jsonrpc: '2.0', id: id ?? null, error: { code, message } });

async function answer(msg, { tools, version, instructions, onCall }) {
  if (!msg || typeof msg !== 'object' || Array.isArray(msg) || typeof msg.method !== 'string') return failure(msg?.id, -32600, 'Invalid request');
  const { id, method, params } = msg;
  // Notifications have no answer.
  if (id === undefined || id === null) return null;
  if (method === 'initialize') {
    const asked = params?.protocolVersion;
    return result(id, { protocolVersion: PROTOCOLS.includes(asked) ? asked : PROTOCOLS[0], capabilities: { tools: {} }, serverInfo: { name: NAME, version }, instructions });
  }
  if (method === 'ping') return result(id, {});
  if (method === 'tools/list') return result(id, { tools: tools.list() });
  if (method === 'tools/call') {
    onCall?.(String(params?.name ?? ''));
    const { text, isError } = await tools.call(String(params?.name ?? ''), params?.arguments);
    return result(id, { content: [{ type: 'text', text }], isError });
  }
  return failure(id, -32601, 'Method not found');
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const parts = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > MAX_BODY) {
        reject(new Error('too big'));
        req.destroy();
      } else parts.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(parts).toString('utf8')));
    req.on('error', reject);
  });
}

const digest = (s) => crypto.createHash('sha256').update(s).digest();

class McpServer {
  constructor(options) {
    this.options = options;
    this.server = null;
    this.port = 0;
    this.token = '';
    this.starting = null;
  }

  get url() {
    return this.port ? `http://127.0.0.1:${this.port}/mcp` : '';
  }

  start() {
    this.starting ??= new Promise((resolve, reject) => {
      this.token = crypto.randomBytes(32).toString('base64url');
      const server = http.createServer((req, res) => void this.handle(req, res).catch(() => res.destroy()));
      server.once('error', (err) => {
        this.starting = null;
        reject(err);
      });
      server.listen(0, '127.0.0.1', () => {
        this.server = server;
        this.port = server.address().port;
        resolve({ url: this.url, token: this.token });
      });
    });
    return this.starting;
  }

  stop() {
    const server = this.server;
    this.server = null;
    this.port = 0;
    this.token = '';
    this.starting = null;
    server?.close();
    server?.closeAllConnections?.();
  }

  allowed(req) {
    const given = String(req.headers.authorization ?? '').replace(/^Bearer /, '');
    return Boolean(this.token) && crypto.timingSafeEqual(digest(given), digest(this.token));
  }

  async handle(req, res) {
    const send = (status, body) => {
      res.writeHead(status, body ? { 'content-type': 'application/json', 'cache-control': 'no-store' } : {});
      res.end(body ? JSON.stringify(body) : undefined);
    };
    if (req.headers.host !== `127.0.0.1:${this.port}` || req.headers.origin) return send(403);
    if (!this.allowed(req)) return send(401);
    if (req.url !== '/mcp') return send(404);
    // No server-to-client stream and no session to end.
    if (req.method !== 'POST') return send(405);
    let msg;
    try {
      msg = JSON.parse(await readBody(req));
    } catch {
      return send(400, failure(null, -32700, 'Parse error'));
    }
    const reply = await answer(msg, this.options);
    return reply ? send(200, reply) : send(202);
  }
}

Object.assign(exports, { McpServer, NAME });
