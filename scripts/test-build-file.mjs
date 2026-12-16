// A stage as a file of the game's Build Planner (main/src/follow/build-file.cjs).
// Usage: npm run test:build-file
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { runner } from './item-fixtures.mjs';

const require = createRequire(import.meta.url);
const B = require('../main/src/follow/build-file.cjs');
const table = require('../main/src/follow/passive-ids.json');
const { test, done } = runner('build no jogo');

const gem = (name, support = false, gameId = '') => ({ name, support, level: null, gameId });
const group = (...gems) => ({ label: '', enabled: true, gems });
const item = (slot, fields) => ({ slot, name: '', base: '', rarity: 'rare', mods: [], implicitCount: 0, ...fields });
const stage = (fields = {}) => ({ id: 's1', title: 'Endgame', groups: [], tree: null, items: [], notes: '', ...fields });
const build = (fields = {}) => ({ id: 'b1', name: 'Minha Lich', className: 'Witch', ascendancy: 'Lich', source: { kind: 'mobalytics', url: 'https://mobalytics.gg/poe-2/builds/x' }, stages: [], ...fields });
const make = (s, b = {}, title = '') => B.toBuildFile(build(b), stage(s), title);

const catalog = JSON.parse(fs.readFileSync(new URL('../renderer/public/data/gem-catalog.json', import.meta.url), 'utf8')).gems;
// The catalog says which of "Gem/" and "Gems/" each one uses.
function idOf(id) {
  const tail = id.split('/').pop();
  return Object.values(catalog).find((g) => g.id.endsWith(`/${tail}`)).id;
}

// Ids seen in .build files the game reads (exported by Mobalytics).
const KNOWN = { 44871: 'energy_shield15', 47168: 'intelligence52', 40783: 'intelligence86', 48552: 'attributes13' };

test('pontos da árvore viram os ids do jogo', () => {
  const r = make({ tree: { version: '', nodes: Object.keys(KNOWN).map(Number) } });
  assert.deepEqual(r.file.passives.map((p) => p.id).sort(), Object.values(KNOWN).sort());
});

test('conjunto de arma: 1, 2 ou os dois', () => {
  const r = make({ tree: { version: '', nodes: [44871, 47168, 40783, 48552], set1: [44871, 48552], set2: [47168, 48552] } });
  const set = Object.fromEntries(r.file.passives.map((p) => [p.id, p.weapon_set]));
  assert.deepEqual(set, { energy_shield15: 1, intelligence52: 2, intelligence86: undefined, attributes13: undefined });
});

test('início da classe e da ascendência não entram nem contam como faltando', () => {
  const r = make({ tree: { version: '', nodes: [54447, 39383, 44871] } });
  assert.equal(r.counts.passives, 1);
  assert.equal(r.missing.passives, 0);
});

test('ponto que não existe mais fica de fora e é contado', () => {
  const r = make({ tree: { version: '', nodes: [57204, 44871] } });
  assert.equal(r.counts.passives, 1);
  assert.equal(r.missing.passives, 1);
});

test('gemas: suportes embaixo da habilidade, inclusive a maldição dentro da Blasfêmia', () => {
  const r = make({ groups: [group(gem('Blasphemy'), gem('Temporal Chains'), gem('Ritualistic Curse', true)), group(gem('Contagion'))] });
  assert.deepEqual(r.file.skills, [
    { id: 'Metadata/Items/Gem/SkillGemBlasphemy', support_skills: ['Metadata/Items/Gems/SkillGemTemporalChains', 'Metadata/Items/Gems/SupportGemRitualisticCurse'] },
    { id: 'Metadata/Items/Gems/SkillGemContagion' },
  ].map((s) => ({ ...s, id: idOf(s.id), ...(s.support_skills ? { support_skills: s.support_skills.map(idOf) } : {}) })));
});

test('suporte antes da habilidade não troca quem é a principal', () => {
  const r = make({ groups: [group(gem('Unleash', true), gem('Contagion'))] });
  assert.match(r.file.skills[0].id, /SkillGemContagion$/);
  assert.equal(r.file.skills[0].support_skills.length, 1);
});

test('grupo desligado, gema desconhecida e suporte sozinho', () => {
  const r = make({ groups: [{ ...group(gem('Contagion')), enabled: false }, group(gem('Gema Que Não Existe')), group(gem('Unleash', true))] });
  assert.equal(r.file.skills, undefined);
  assert.deepEqual(r.missing.gems, ['Gema Que Não Existe', 'Unleash']);
});

test('equipamento: único pelo nome, raro com base e atributos, frascos e amuletos no lugar certo', () => {
  const r = make({
    items: [
      item('helmet', { name: "Atziri's Disdain", base: 'Gold Circlet', rarity: 'unique', mods: ['+27 to Spirit'] }),
      item('belt', { name: 'Dusk Cord', base: 'Heavy Belt', mods: ['+120 to maximum Life', '+41% to <Fire> {Resistance}'] }),
      item('flask2', { name: 'Ultimate Mana Flask', base: 'Ultimate Mana Flask' }),
      item('charm3', { name: 'Silver Charm', base: 'Silver Charm' }),
      item('charm4', { name: 'Silver Charm', base: 'Silver Charm' }),
    ],
  });
  assert.deepEqual(r.file.inventory_slots, [
    { inventory_id: 'Helm1', unique_name: "Atziri's Disdain" },
    { inventory_id: 'Belt1', additional_text: 'Heavy Belt\n1. +120 to maximum Life\n2. +41% to Fire Resistance' },
    { inventory_id: 'Flask1', slot_x: 1, slot_y: 0, additional_text: 'Ultimate Mana Flask' },
    { inventory_id: 'Charm1', slot_x: 2, slot_y: 0, additional_text: 'Silver Charm' },
  ]);
});

test('ascendência pelo nome e, sem nome, pelos pontos', () => {
  assert.equal(make({}).file.ascendancy, 'Witch3');
  assert.equal(make({}, { ascendancy: 'Abyssal Lich' }).file.ascendancy, 'Witch3b');
  const node = Number(Object.keys(table.ids).find((n) => /^AscendancyDruid2/.test(table.ids[n])));
  assert.equal(make({ tree: { version: '', nodes: [44871, node] } }, { ascendancy: '' }).file.ascendancy, 'Druid2');
  assert.equal(make({}, { ascendancy: '' }).file.ascendancy, undefined);
});

test('nome curto, sem formatação do jogo, e link só https', () => {
  const r = make({}, { name: 'X'.repeat(90), source: { kind: 'pob', url: 'file:///c:/x' } }, '<b>{Ato 1}');
  assert.equal(r.file.name.length, 60);
  assert.ok(!/[<>{}]/.test(r.file.name));
  assert.equal(r.file.link, undefined);
});

test('grava só o próprio arquivo: repete, renomeia e não mexe nos outros', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gde-build-'));
  try {
    const folder = path.join(dir, 'BuildPlanner');
    fs.mkdirSync(folder);
    fs.writeFileSync(path.join(folder, 'Endgame - outra.build'), 'x');
    const s = stage({ tree: { version: '', nodes: [44871] } });
    const first = B.writeBuildFile(dir, build({ name: 'A/B: C?' }), s, 'Endgame');
    assert.equal(path.dirname(first.path), folder);
    assert.equal(JSON.parse(fs.readFileSync(first.path, 'utf8')).name, 'Endgame - A/B: C?');
    B.writeBuildFile(dir, build({ name: 'A/B: C?' }), s, 'Endgame');
    assert.equal(fs.readdirSync(folder).length, 2);
    B.writeBuildFile(dir, build({ name: 'Nome novo' }), s, 'Endgame');
    const names = fs.readdirSync(folder);
    assert.equal(names.length, 2);
    assert.ok(names.includes('Endgame - outra.build') && names.some((n) => n.includes('Nome novo')));
    B.writeBuildFile(dir, build({ id: 'b2', name: 'Nome novo' }), s, 'Endgame');
    assert.equal(fs.readdirSync(folder).length, 3);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('cria a pasta BuildPlanner quando o jogo ainda não criou', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gde-build-'));
  try {
    assert.ok(fs.existsSync(B.writeBuildFile(dir, build(), stage({ tree: { version: '', nodes: [44871] } }), '').path));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

await done();
