// Upgrader button of the in-game item menu: which items can be sent there (renderer/src/web/price-check/filters/item-classes.ts).
// Usage: node --no-warnings scripts/test-item-menu.mjs
import assert from 'node:assert/strict';
import { loadFixtures, runner } from './item-fixtures.mjs';

const { parseItem } = await import('../renderer/src/parser/item-parser.ts');
const { canUpgrade } = await import('../renderer/src/web/price-check/filters/item-classes.ts');
const { test, done } = runner('menu do item');

test('equipamento e joia vão para o Upgrader', () => {
  for (const c of ['Rings', 'Amulets', 'Belts', 'Boots', 'Body Armours', 'Tower Shields', 'Foci', 'Bows', 'Quarterstaves', 'Traps', 'Jewels', 'Quivers']) assert.equal(canUpgrade(c), true, c);
});

test('frasco, charm, moeda, gema, mapa, relíquia e classe desconhecida não vão', () => {
  for (const c of ['Life Flasks', 'Mana Flasks', 'Charms', 'Stackable Currency', 'Skill Gems', 'Uncut Skill Gems', 'Support Gems', 'Waystones', 'Tablets', 'Relics', 'Trial Coins', 'Coin', 'Inscribed Ultimatum', 'Classe Nova', '']) assert.equal(canUpgrade(c), false, c);
});

test('itens reais copiados do jogo', () => {
  const seen = new Set();
  for (const f of loadFixtures().filter((x) => x.lang === 'en')) {
    const it = parseItem(f.text);
    if (it) seen.add(`${canUpgrade(it.itemClass) ? 'sim' : 'não'} ${it.itemClass}`);
  }
  assert.ok(seen.has('sim Rings') && seen.has('sim Helmets') && seen.has('não Skill Gems') && seen.has('não Relics'), [...seen].join(', '));
});

done();
