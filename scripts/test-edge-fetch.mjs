// Usage: npm run test:edge-fetch (offline: DNS, probes and requests are fakes)
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const edge = require('../main/src/app/edge-fetch.cjs');

let errorsFound = 0;
let checked = 0;
const ok = (cond, msg) => {
  checked++;
  if (!cond && ++errorsFound <= 30) console.log('ERRO: ' + msg);
};
const same = (a, b, msg) => ok(JSON.stringify(a) === JSON.stringify(b), `${msg}: ${JSON.stringify(a)} != ${JSON.stringify(b)}`);

// Ranges
same(edge.parseCidr('104.16.0.0/13'), { cidr: '104.16.0.0/13', base: 1745879040, size: 524288 }, 'cidr');
same(edge.parseCidr('104.17.5.9/13')?.cidr, '104.16.0.0/13', 'cidr base aligned');
same(edge.parseCidr('300.1.1.1/13'), null, 'bad ip');
same(edge.parseCidr('104.16.0.0/4'), null, 'too wide');
same(edge.parseCidr('junk'), null, 'junk');

const inside = (ip, cidr) => {
  const r = edge.parseCidr(cidr);
  const n = ip.split('.').reduce((a, p) => a * 256 + Number(p), 0);
  return n >= r.base && n < r.base + r.size;
};
let seed = 7;
const random = () => ((seed = (seed * 9301 + 49297) % 233280) / 233280);
const published = ['173.245.48.0/20', '104.16.0.0/13', '172.64.0.0/13', '131.0.72.0/22'];
const samples = edge.sampleRanges(published, 6, random);
same(samples.length, 6, 'six samples');
ok(samples.every((ip) => inside(ip, '104.16.0.0/13') || inside(ip, '172.64.0.0/13')), 'samples only in listed edge ranges: ' + samples);
ok(samples.every((ip) => !/\.(0|255)$/.test(ip)), 'no .0 or .255');
same(edge.sampleRanges(['173.245.48.0/20'], 6, random), [], 'no edge range listed, no sample');
same(edge.sampleRanges([], 6, random), [], 'empty list');

// Race
const delay = (ms, v) => new Promise((r) => setTimeout(() => r(v), ms));
same(await edge.race(['a', 'b', 'c'], (ip) => delay(ip === 'b' ? 5 : 30, ip !== 'a')), 'b', 'fastest good wins');
same(await edge.race(['a', 'b'], () => delay(1, false)), null, 'all fail');
same(await edge.race(['a'], () => Promise.reject(new Error('x'))), null, 'probe error is a fail');
same(await edge.race([], () => true), null, 'nothing to try');

// Discovery
const dnsOf = (map) => async (h) => {
  if (!map[h]) throw new Error('ENOTFOUND');
  return map[h];
};
const noRanges = async () => {
  throw new Error('offline');
};
{
  const probed = [];
  const ip = await edge.discoverEdge('pobb.in', {
    resolve4: dnsOf({ 'pobb.in': ['1.1.1.10', '1.1.1.11'], 'poe.ninja': ['2.2.2.20'], 'maxroll.gg': ['2.2.2.21'] }),
    probe: (x) => (probed.push(x), delay(1, x === '2.2.2.21')),
    fetchImpl: noRanges,
  });
  same(ip, '2.2.2.21', 'own IPs blocked: a sibling IP wins');
  same(probed.sort(), ['1.1.1.10', '1.1.1.11', '2.2.2.20', '2.2.2.21'], 'own and sibling IPs raced together');
}
{
  const ip = await edge.discoverEdge('pobb.in', {
    resolve4: dnsOf({ 'pobb.in': ['1.1.1.10'], 'poe.ninja': ['2.2.2.20'] }),
    probe: (x) => delay(x === '1.1.1.10' ? 1 : 20, true),
    fetchImpl: noRanges,
  });
  same(ip, '1.1.1.10', 'not blocked: own IP answers first');
}
{
  const probed = [];
  const ip = await edge.discoverEdge('pobb.in', {
    resolve4: dnsOf({ 'pobb.in': ['1.1.1.10'], 'poe.ninja': ['bad-ip', '2.2.2.20'] }),
    probe: (x) => (probed.push(x), delay(1, x === edge.FIXED_IPS[2])),
    fetchImpl: noRanges,
  });
  same(ip, edge.FIXED_IPS[2], 'ranges offline: fixed list is the last resort');
  ok(!probed.includes('bad-ip'), 'DNS answers that are not IPv4 are dropped');
  same(probed.filter((x) => x === '1.1.1.10').length, 1, 'an IP is not raced twice');
}
{
  const probed = [];
  const ip = await edge.discoverEdge('pobb.in', {
    resolve4: dnsOf({}),
    probe: (x) => (probed.push(x), delay(1, inside(x, '172.64.0.0/13') && !edge.FIXED_IPS.includes(x))),
    fetchImpl: async () => new Response('172.64.0.0/13\n104.16.0.0/13\n'),
    random,
  });
  ok(ip && inside(ip, '172.64.0.0/13'), 'DNS fails: a sample of the published ranges wins: ' + ip);
}
same(
  await edge.discoverEdge('pobb.in', { resolve4: dnsOf({}), probe: () => false, fetchImpl: noRanges }),
  null,
  'nothing connects',
);

// edgeFetch
const recorder = () => {
  const calls = { fetch: [], request: [], discover: 0 };
  return calls;
};
{
  const calls = recorder();
  const f = edge.createEdgeFetch({
    fetchImpl: async (url) => (calls.fetch.push(url), new Response('plain')),
    discover: async () => (calls.discover++, '9.9.9.9'),
    request: async (ip, url, init) => (calls.request.push([ip, url, init.headers?.a]), new Response('edge')),
  });
  same(await (await f('https://poe.ninja/x')).text(), 'plain', 'other host: plain fetch');
  same(calls.discover, 0, 'other host: no discovery');
  same(await (await f('https://pobb.in/a/raw', { headers: { a: '1' } })).text(), 'edge', 'pobb.in: routed');
  await f('https://www.pobb.in/b/raw');
  await f('https://pobb.in/c/raw');
  same(calls.request, [['9.9.9.9', 'https://pobb.in/a/raw', '1'], ['9.9.9.9', 'https://www.pobb.in/b/raw', undefined], ['9.9.9.9', 'https://pobb.in/c/raw', undefined]], 'requests keep url and headers');
  same(calls.discover, 2, 'one discovery per host, kept for later requests');
}
{
  const calls = recorder();
  const ips = ['9.9.9.1', '9.9.9.2'];
  const f = edge.createEdgeFetch({
    fetchImpl: async (url) => (calls.fetch.push(url), new Response('plain')),
    discover: async () => ips[calls.discover++],
    request: async (ip) => {
      calls.request.push(ip);
      if (ip === '9.9.9.1') throw new Error('ECONNRESET');
      return new Response('edge');
    },
  });
  same(await (await f('https://pobb.in/a/raw')).text(), 'edge', 'route fails once: found again');
  same(calls.request, ['9.9.9.1', '9.9.9.2'], 'second route used');
}
{
  const calls = recorder();
  const f = edge.createEdgeFetch({
    fetchImpl: async (url) => (calls.fetch.push(url), new Response('plain')),
    discover: async () => (calls.discover++, null),
    request: async () => new Response('edge'),
  });
  same(await (await f('https://pobb.in/a/raw')).text(), 'plain', 'nothing found: plain fetch');
  same(calls.fetch, ['https://pobb.in/a/raw'], 'plain fetch gets the same url');
}
{
  const f = edge.createEdgeFetch({
    fetchImpl: async () => new Response('plain'),
    discover: async () => '9.9.9.9',
    request: async () => {
      throw Object.assign(new Error('aborted'), { name: 'AbortError' });
    },
  });
  const signal = AbortSignal.abort();
  let code = 'ok';
  try {
    await f('https://pobb.in/a/raw', { signal });
  } catch (err) {
    code = err.name;
  }
  same(code, 'AbortError', 'timeout is not retried');
}
ok(edge.isEdgeHost('POBB.IN') && edge.isEdgeHost('www.pobb.in') && !edge.isEdgeHost('pobb.in.evil.com'), 'host list');

console.log(errorsFound ? `${errorsFound} erro(s) em ${checked} checagens.` : `OK: ${checked} checagens.`);
process.exit(errorsFound ? 1 : 0);
