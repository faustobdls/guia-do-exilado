// Usage: npm run passives:ids (reads the passive tree and ascendancies that RePoE exports from the game files)
// The game's .build files name passives by PassiveSkills id ("intelligence52"); imported builds only have the node number.
// Path of Building cannot give these: its 1_0 tree has the node's display name in "stringId".
import fs from 'node:fs';
import path from 'node:path';

const BASE = 'https://repoe-fork.github.io/poe2/';
const out = path.resolve(import.meta.dirname, '..', 'main', 'src', 'follow', 'passive-ids.json');

async function load(file) {
  const res = await fetch(BASE + file);
  if (!res.ok) throw new Error(`${file}: HTTP ${res.status}`);
  return res.json();
}

const tree = await load('passive_skill_trees/Default.json');
const ascendancies = {};
for (const [id, a] of Object.entries(await load('ascendancies.json'))) if (a.name && !a.name.startsWith('[')) ascendancies[a.name] = id;

// Points the player never spends: class and ascendancy starts, and the art in the middle of a cluster.
const roots = new Set(tree.roots.map(Number));
const ids = {};
const free = [];
for (const p of Object.values(tree.passives)) {
  if (!Number.isInteger(p.hash) || !p.id) continue;
  if (roots.has(p.hash) || p.is_ascendancy_starting_node || p.is_icon_only) free.push(p.hash);
  else ids[p.hash] = p.id;
}
if (Object.keys(ids).length < 4000) throw new Error('the passive tree came incomplete');

fs.writeFileSync(out, JSON.stringify({ _source: `RePoE (${BASE})`, generated: new Date().toISOString().slice(0, 10), ascendancies, free, ids }) + '\n');
console.log(`passive-ids.json: ${Object.keys(ids).length} passives, ${free.length} free points, ${Object.keys(ascendancies).length} ascendancies`);
