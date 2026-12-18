'use strict';
// fetch() for sites on Cloudflare whose own IPs some networks block (pobb.in in Brazil, 2026-12).
// Cloudflare answers any site it hosts on any of its edge IPs, so the request goes to one that connects.
// The name stays in TLS (SNI) and the certificate is checked against it: only the route changes.
const dns = require('node:dns');
const https = require('node:https');
const tls = require('node:tls');
const { Readable } = require('node:stream');

// Sites routed this way. Others go straight to globalThis.fetch.
const EDGE_HOSTS = new Set(['pobb.in', 'www.pobb.in']);
// Other Cloudflare sites the app already uses: their IPs are live edges, found by plain DNS.
const SIBLING_HOSTS = ['poe.ninja', 'maxroll.gg', 'poe2db.tw', 'pastebin.com', 'www.pathofexile.com'];
// Cloudflare's published ranges; only the big HTTP edge ones are sampled.
const RANGES_URL = 'https://www.cloudflare.com/ips-v4';
const EDGE_RANGES = ['104.16.0.0/13', '104.24.0.0/14', '172.64.0.0/13', '188.114.96.0/20', '162.158.0.0/15'];
// Last resort, tried from Brazil on 2026-12-18.
const FIXED_IPS = ['104.18.32.47', '172.64.155.249', '162.159.140.1', '188.114.96.1'];

const PROBE_MS = 3000;
const SAMPLES = 6;
const RE_IPV4 = /^(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d)$/;

function isEdgeHost(host) {
  return EDGE_HOSTS.has(String(host || '').toLowerCase());
}

function ipToInt(ip) {
  return ip.split('.').reduce((n, part) => n * 256 + Number(part), 0);
}

function intToIp(n) {
  return [24, 16, 8, 0].map((s) => Math.floor(n / 2 ** s) % 256).join('.');
}

function parseCidr(text) {
  const m = String(text || '').trim().match(/^(\d+\.\d+\.\d+\.\d+)\/(\d{1,2})$/);
  if (!m || !RE_IPV4.test(m[1])) return null;
  const bits = Number(m[2]);
  if (bits < 8 || bits > 30) return null;
  const size = 2 ** (32 - bits);
  const base = ipToInt(m[1]) - (ipToInt(m[1]) % size);
  return { cidr: `${intToIp(base)}/${bits}`, base, size };
}

// Random host addresses (never .0 or .255) inside the edge ranges that the published list still has.
function sampleRanges(published, count, random = Math.random) {
  const listed = new Set((published || []).map((c) => parseCidr(c)?.cidr).filter(Boolean));
  const ranges = EDGE_RANGES.filter((c) => listed.has(c)).map(parseCidr);
  const out = new Set();
  for (let i = 0; ranges.length && out.size < count && i < count * 10; i++) {
    const r = ranges[Math.floor(random() * ranges.length)];
    const ip = intToIp(r.base + Math.floor(random() * r.size));
    const last = Number(ip.split('.')[3]);
    if (last > 0 && last < 255) out.add(ip);
  }
  return [...out];
}

function uniqueIps(list) {
  return [...new Set(list.filter((ip) => RE_IPV4.test(ip)))];
}

async function resolveAll(hosts, resolve4) {
  const lists = await Promise.all(hosts.map((h) => resolve4(h).catch(() => [])));
  return lists.flat();
}

// TLS handshake to ip with the site's name: true only if the certificate is valid for it.
function tlsProbe(ip, host, timeoutMs = PROBE_MS) {
  return new Promise((resolve) => {
    let settled = false;
    const done = (ok) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve(ok);
    };
    const socket = tls.connect({ host: ip, port: 443, servername: host, ALPNProtocols: ['http/1.1'] });
    socket.setTimeout(timeoutMs, () => done(false));
    socket.once('secureConnect', () => done(socket.authorized === true));
    socket.once('error', () => done(false));
  });
}

// First IP whose probe succeeds; null when none does.
function race(ips, probe) {
  if (!ips.length) return Promise.resolve(null);
  return new Promise((resolve) => {
    let left = ips.length;
    for (const ip of ips) {
      Promise.resolve(probe(ip))
        .catch(() => false)
        .then((ok) => {
          if (ok) resolve(ip);
          else if (--left === 0) resolve(null);
        });
    }
  });
}

async function fetchRanges(fetchImpl) {
  try {
    const resp = await fetchImpl(RANGES_URL, { signal: AbortSignal.timeout(PROBE_MS) });
    if (!resp.ok) return [];
    return (await resp.text()).split(/\s+/).slice(0, 100);
  } catch {
    return [];
  }
}

// Finds an IP for host: its own IPs and the sibling sites' IPs race first, then samples of Cloudflare's ranges, then the fixed list.
async function discoverEdge(host, deps = {}) {
  const {
    resolve4 = dns.promises.resolve4,
    probe = (ip) => tlsProbe(ip, host),
    fetchImpl = globalThis.fetch,
    random = Math.random,
    log = () => {},
  } = deps;
  const [own, siblings] = await Promise.all([resolveAll([host], resolve4), resolveAll(SIBLING_HOSTS, resolve4)]);
  const first = uniqueIps([...own, ...siblings]);
  let ip = await race(first, probe);
  if (ip) {
    log(`edge ${host}: ${ip}${own.includes(ip) ? ' (own)' : ''}`);
    return ip;
  }
  const tried = new Set(first);
  const more = uniqueIps([...sampleRanges(await fetchRanges(fetchImpl), SAMPLES, random), ...FIXED_IPS]).filter(
    (x) => !tried.has(x),
  );
  ip = await race(more, probe);
  log(`edge ${host}: ${ip || 'none'} (ranges)`);
  return ip;
}

// GET over https to a fixed IP, answered as a web Response so callers keep their fetch code.
function requestVia(ip, url, init = {}) {
  return new Promise((resolve, reject) => {
    const target = new URL(url);
    const req = https.request(
      {
        protocol: 'https:',
        hostname: target.hostname,
        servername: target.hostname,
        port: 443,
        path: target.pathname + target.search,
        method: init.method || 'GET',
        headers: { ...(init.headers || {}), host: target.host },
        signal: init.signal,
        agent: false,
        lookup: (_name, opts, cb) => (opts && opts.all ? cb(null, [{ address: ip, family: 4 }]) : cb(null, ip, 4)),
      },
      (res) => {
        const headers = new Headers();
        for (const [k, v] of Object.entries(res.headers)) {
          if (Array.isArray(v)) v.forEach((x) => headers.append(k, x));
          else if (v != null) headers.set(k, String(v));
        }
        const status = res.statusCode || 0;
        const noBody = status === 204 || status === 304 || init.method === 'HEAD';
        if (noBody) res.resume();
        resolve(new Response(noBody ? null : Readable.toWeb(res), { status, headers }));
      },
    );
    req.once('error', reject);
    req.end();
  });
}

function createEdgeFetch(deps = {}) {
  const { fetchImpl = globalThis.fetch, discover = discoverEdge, request = requestVia, log } = deps;
  const chosen = new Map(); // host -> Promise<ip|null>, kept while the app runs

  const pick = (host) => {
    if (!chosen.has(host)) chosen.set(host, discover(host, { fetchImpl, log }).catch(() => null));
    return chosen.get(host);
  };

  return async function edgeFetch(url, init = {}) {
    const host = new URL(url).hostname.toLowerCase();
    if (!isEdgeHost(host)) return fetchImpl(url, init);
    for (let attempt = 0; attempt < 2; attempt++) {
      const ip = await pick(host);
      if (!ip) break;
      try {
        return await request(ip, url, init);
      } catch (err) {
        if (init.signal?.aborted) throw err;
        chosen.delete(host); // the route went bad: find another once
      }
    }
    return fetchImpl(url, init);
  };
}

const edgeFetch = createEdgeFetch();

Object.assign(exports, {
  edgeFetch,
  createEdgeFetch,
  discoverEdge,
  sampleRanges,
  parseCidr,
  race,
  isEdgeHost,
  tlsProbe,
  requestVia,
  EDGE_RANGES,
  FIXED_IPS,
});
