'use strict';
// A stage of the followed build → the game's Build Planner file (*.build, JSON).
// Format: https://www.pathofexile.com/developer/docs/game#buildplanner (version 1, experimental).
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const common = require('./import-common.cjs');
const table = require('./passive-ids.json');

const FOLDER = 'BuildPlanner';
const PREFIX = 'Guia do Exilado';
const MAX_NAME = 60;
const FREE = new Set(table.free);
const SLOTS = {
  weapon: 'Weapon1',
  offhand: 'Offhand1',
  helmet: 'Helm1',
  body: 'BodyArmour1',
  gloves: 'Gloves1',
  boots: 'Boots1',
  amulet: 'Amulet1',
  ring1: 'Ring1',
  ring2: 'Ring2',
  ring3: 'Ring3',
  belt: 'Belt1',
};
// Flasks and charms share one inventory each; the number is the place in it.
const ROWS = { flask: { id: 'Flask1', max: 2 }, charm: { id: 'Charm1', max: 3 } };

const fold = (v) => String(v || '').toLowerCase().replace(/[^a-z0-9]+/g, '');
// "<", ">", "{" and "}" are the game's text formatting.
const plain = (v) => String(v || '').replace(/[<>{}]/g, ' ').replace(/\s+/g, ' ').trim();
const clip = (v, max) => (v.length > max ? v.slice(0, max).trimEnd() : v);

function passivesOf(tree) {
  const passives = [];
  const missing = [];
  const set1 = new Set(tree?.set1);
  const set2 = new Set(tree?.set2);
  for (const n of new Set(tree?.nodes)) {
    if (FREE.has(n)) continue;
    const id = table.ids[n];
    if (!id) {
      missing.push(n);
      continue;
    }
    // A point in both weapon sets always counts.
    const set = set1.has(n) === set2.has(n) ? 0 : set1.has(n) ? 1 : 2;
    passives.push(set ? { id, weapon_set: set } : { id });
  }
  return { passives, missing };
}

// The catalog's id wins: sources mix "Metadata/Items/Gem/" and "Metadata/Items/Gems/", and the game needs the right one.
function gemIdOf(gem) {
  return common.gemById(gem.gameId)?.id || common.gemBySlug(fold(gem.name) && slugOf(gem.name))?.id || (/^Metadata\/Items\/Gems?\/\w+$/.test(gem.gameId) ? gem.gameId : '');
}
const slugOf = (name) =>
  String(name)
    .toLowerCase()
    .replace(/['’]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');

// One skill per group; the other gems in it (supports, and the curse inside Blasphemy) go under it.
function skillsOf(groups) {
  const skills = [];
  const missing = [];
  for (const g of groups || []) {
    if (g.enabled === false) continue;
    const gems = [];
    for (const gem of g.gems) {
      const id = gemIdOf(gem);
      if (id) gems.push({ id, support: gem.support });
      else missing.push(gem.name);
    }
    const main = gems.find((x) => !x.support);
    // Supports with no skill have nowhere to go in the file.
    if (!main) {
      missing.push(...g.gems.filter((x) => gemIdOf(x)).map((x) => x.name));
      continue;
    }
    const others = gems.filter((x) => x !== main).map((x) => x.id);
    skills.push(others.length ? { id: main.id, support_skills: others } : { id: main.id });
  }
  return { skills, missing };
}

function placeOf(slot) {
  if (Object.hasOwn(SLOTS, slot)) return { inventory_id: SLOTS[slot] };
  const m = /^(flask|charm)(\d)$/.exec(slot);
  const row = m && ROWS[m[1]];
  const x = m ? Number(m[2]) - 1 : -1;
  return row && x >= 0 && x < row.max ? { inventory_id: row.id, slot_x: x, slot_y: 0 } : null;
}

function slotsOf(items) {
  const slots = [];
  for (const item of items || []) {
    const place = placeOf(item.slot);
    if (!place) continue;
    if (item.rarity === 'unique' && item.name) {
      slots.push({ ...place, unique_name: item.name });
      continue;
    }
    const mods = (item.mods || []).map(plain).filter(Boolean);
    const text = [plain(item.base || item.name), ...mods.map((m, i) => `${i + 1}. ${m}`)].filter(Boolean).join('\n');
    if (text) slots.push({ ...place, additional_text: text });
  }
  return slots;
}

// Maxroll builds come without the ascendancy name: its points tell ("AscendancyWitch3Notable1").
function ascendancyOf(build, passives) {
  const wanted = fold(build.ascendancy);
  const named = wanted && Object.entries(table.ascendancies).find(([name, id]) => fold(name) === wanted || fold(id) === wanted);
  if (named) return named[1];
  const known = new Set(Object.values(table.ascendancies));
  for (const p of passives) {
    const id = /^Ascendancy([A-Z][a-z]+\d)/.exec(p.id)?.[1];
    if (id && known.has(id)) return id;
  }
  return '';
}

// missing.* = what the file could not carry (points of an older tree, gems the app does not know).
function toBuildFile(build, stage, title = '') {
  const { passives, missing: nodes } = passivesOf(stage.tree);
  const { skills, missing: gems } = skillsOf(stage.groups);
  const slots = slotsOf(stage.items);
  const label = plain(title) || plain(stage.title);
  const name = clip([label, plain(build.name)].filter(Boolean).join(' - ') || PREFIX, MAX_NAME);
  const ascendancy = ascendancyOf(build, passives);
  const url = String(build.source?.url || '');
  const file = {
    name,
    author: PREFIX,
    ...(/^https:\/\//.test(url) ? { link: url } : {}),
    ...(ascendancy ? { ascendancy } : {}),
    ...(passives.length ? { passives } : {}),
    ...(skills.length ? { skills } : {}),
    ...(slots.length ? { inventory_slots: slots } : {}),
  };
  return { file, counts: { passives: passives.length, skills: skills.length, items: slots.length }, missing: { passives: nodes.length, gems } };
}

// The code ties the file to the stage: two builds with the same name do not overwrite each other, a renamed one is replaced.
const codeOf = (build, stage) => crypto.createHash('sha1').update(`${build.id}|${stage.id}`).digest('hex').slice(0, 6);

function fileNameOf(build, stage, name) {
  const safe = name.replace(/[\\/:*?"<>|\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').replace(/[. ]+$/, '').trim();
  return `${PREFIX} - ${safe} (${codeOf(build, stage)}).build`;
}

// Only ever touches this app's own file of this stage. The game reloads the folder when a file changes.
function writeBuildFile(gameDir, build, stage, title) {
  const made = toBuildFile(build, stage, title);
  const dir = path.join(gameDir, FOLDER);
  fs.mkdirSync(dir, { recursive: true });
  const fileName = fileNameOf(build, stage, made.file.name);
  const file = path.join(dir, fileName);
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(made.file, null, 1), 'utf8');
  try {
    fs.renameSync(tmp, file);
  } catch (err) {
    fs.rmSync(tmp, { force: true });
    throw err;
  }
  const mine = `(${codeOf(build, stage)}).build`;
  for (const old of fs.readdirSync(dir)) {
    if (old !== fileName && old.startsWith(`${PREFIX} - `) && old.endsWith(mine)) fs.rmSync(path.join(dir, old), { force: true });
  }
  return { path: file, fileName, ...made };
}

Object.assign(exports, { toBuildFile, fileNameOf, writeBuildFile });
