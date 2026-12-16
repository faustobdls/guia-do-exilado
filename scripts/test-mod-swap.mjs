// Mod swap of the price check (price-check/swap/mod-swap.ts): what can go in each place and the search it makes.
// The part that matches mods needs the trade lists the app saved (open one price check before running); without them it is skipped.
// Usage: node --no-warnings scripts/test-mod-swap.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fixtureText, loadFixtures, loadTradeData, makePriceData, root, runner } from './item-fixtures.mjs';

const { parseItem } = await import('../renderer/src/parser/item-parser.ts');
const { buildPlan } = await import('../renderer/src/web/price-check/filters/create-plan.ts');
const { buildSearchQuery } = await import('../renderer/src/web/price-check/trade/pathofexile-trade.ts');
const S = await import('../renderer/src/web/price-check/swap/mod-swap.ts');
const { test, note, done } = runner('troca de mods');

const ring = parseItem(fixtureText(loadFixtures(), 'items/breach-ring.txt'));
const rows = (slug) => JSON.parse(fs.readFileSync(path.join(root, 'renderer/public/data/craft', slug + '.json'), 'utf8')).mods;
const RANGE = 10;

test('lugares: os mods do item e as vagas livres, cada um no seu lado', () => {
  const slots = S.swapSlots(ring);
  assert.deepEqual(slots.map((s) => `${s.side}${s.mod ? '' : ' livre'}`), ['prefix', 'prefix', 'prefix livre', 'suffix', 'suffix', 'suffix']);
  assert.deepEqual(slots.map((s) => s.index), [0, 1, 2, 3, 4, 5]);
});

test('mod fraturado fica travado', () => {
  const it = { ...ring, mods: ring.mods.map((m, i) => (i === 1 ? { ...m, origin: 'fractured' } : m)) };
  assert.deepEqual(S.swapSlots(it).filter((s) => s.locked).length, 1);
});

test('só raro identificado que ainda pode mudar', () => {
  assert.equal(S.canSwap(ring), true);
  for (const patch of [{ rarity: 'Unique' }, { rarity: 'Magic' }, { corrupted: true }, { mirrored: true }, { sanctified: true }, { unidentified: true }, { prefixes: 0, suffixes: 0 }, { itemClass: 'Waystones' }]) assert.equal(S.canSwap({ ...ring, ...patch }), false, JSON.stringify(patch));
});

test('texto do mod com faixa vira o menor valor do tier', () => {
  const p = S.rowParts('Adds (12—19) to (22—32) Physical Damage to Attacks');
  assert.equal(p.map((x) => x.text ?? x.shown).join(''), 'Adds 12 to 22 Physical Damage to Attacks');
  assert.deepEqual(p.filter((x) => x.value !== undefined).map((x) => [x.min, x.max]), [[12, 19], [22, 32]]);
  assert.deepEqual(S.rowParts('Sem número'), [{ text: 'Sem número' }]);
});

test('afrouxar baixa os mínimos ligados e deixa o resto', () => {
  const st = (o) => ({ key: 'k', kind: 'stat', tag: 'explicit', tradeId: 'explicit.x', text: '', value: 100, enabled: true, min: 100, max: null, ...o });
  const plan = { stats: [st(), st({ enabled: false }), st({ value: -10, min: -10 }), st({ value: 1.5, min: 1.5 }), st({ anyOf: [{ ids: ['a'], min: 40, key: 'a' }, { ids: ['b'], min: null, key: 'b' }] }), st({ min: 50 })] };
  const out = S.loosen(plan, 15).stats;
  assert.deepEqual(out.map((s) => s.min), [85, 100, -12, 1.27, 100, 50]);
  assert.deepEqual(out[4].anyOf.map((o) => o.min), [34, null]);
  assert.equal(plan.stats[0].min, 100);
});

const trade = loadTradeData();
if (!trade) note('sem as listas do site de trade: a parte que reconhece os mods foi pulada');
else {
  const data = await makePriceData(trade.en);
  const slots = S.swapSlots(ring);
  const all = S.swapOptions(ring, rows(S.craftSlug(ring)), data);
  const base = buildPlan(ring, data, RANGE);
  const none = new Map();
  const find = (side, fam) => all[side].find((o) => o.fam === fam);
  const pick = (side, fam, i = 0) => ({ option: find(side, fam), tier: find(side, fam).tiers[i] });
  const plan = (picks, kept = false) => S.swapPlan(ring, base, slots, picks, data, RANGE, kept);
  const on = (p) => p.stats.filter((s) => s.enabled).map((s) => `${s.key} ${s.min}`);

  test('opções do anel: só o lado certo e o nível do item', () => {
    assert.ok(all.prefix.length >= 10 && all.suffix.length >= 10, `${all.prefix.length}/${all.suffix.length}`);
    for (const side of ['prefix', 'suffix']) for (const o of all[side]) for (const t of o.tiers) assert.ok(t.lvl <= ring.itemLevel, o.id);
    const fire = find('suffix', 'FireResistance');
    assert.equal(fire.tiers[0].tier, 2, 'ilvl 79 não chega ao tier 1 (nível 82)');
    assert.equal(find('suffix', 'IncreasedLife'), undefined);
  });

  test('não repete a família de um mod que fica, mas oferece um tier melhor do próprio', () => {
    const opts = S.optionsFor(slots[3], slots, all, none, ring, data);
    assert.equal(opts[0].fam, 'Strength');
    assert.ok(opts[0].same);
    assert.ok(!opts.some((o) => o.fam === 'Intelligence' || o.fam === 'ManaRegeneration'));
    const picks = new Map([[5, [pick('suffix', 'FireResistance')]]]);
    const after = S.optionsFor(slots[3], slots, all, picks, ring, data);
    assert.ok(!after.some((o) => o.fam === 'FireResistance'), 'escolhido em outro lugar');
    assert.ok(after.some((o) => o.fam === 'ManaRegeneration'), 'o que saiu fica livre');
  });

  test('trocar um mod: sai o antigo, entra o novo a partir do menor valor do tier, e os outros ficam ligados', () => {
    const p = plan(new Map([[0, [pick('prefix', 'IncreasedLife')]]]));
    const text = p.stats.map((s) => s.text).join('\n');
    assert.ok(!/Lightning damage/i.test(text), text);
    const life = p.stats.find((s) => s.key === 'pseudo.pseudo_total_life');
    assert.ok(life?.enabled);
    assert.ok(on(p).some((k) => k.startsWith('# to maximum mana')), on(p).join());
    assert.ok(on(p).some((k) => k.startsWith('#% increased mana regeneration rate')));
    assert.ok(!base.stats.some((s) => s.key === 'pseudo.pseudo_total_life'), 'a busca original não muda');
  });

  test('tier escolhido sem soma usa o mínimo do tier', () => {
    const c = pick('suffix', 'IncreasedCastSpeed');
    const p = plan(new Map([[3, [c]]]));
    const s = p.stats.find((x) => x.key === '#% increased cast speed');
    assert.equal(s.min, c.tier.stats[0].min);
    assert.ok(s.enabled);
  });

  test('resistências: o total é refeito com o mod novo', () => {
    const f = pick('suffix', 'FireResistance');
    const c = pick('suffix', 'ColdResistance');
    const p = plan(new Map([[3, [f]], [4, [c]]]));
    const total = p.stats.find((s) => s.key === 'pseudo.pseudo_total_elemental_resistance');
    assert.equal(total.value, f.tier.stats[0].min + c.tier.stats[0].min);
    assert.ok(total.enabled);
    assert.ok(!p.stats.some((s) => s.key === '# to strength'));
  });

  test('qualquer um destes: um grupo com mínimo 1 na busca', () => {
    const two = [pick('suffix', 'FireResistance'), pick('suffix', 'ColdResistance')];
    const q = buildSearchQuery(plan(new Map([[3, two]])), 'securable');
    const g = q.query.stats.find((x) => x.type === 'count' && x.filters.some((f) => f.id === two[0].tier.stats[0].ids[0]));
    assert.deepEqual(g.value, { min: 1 });
    assert.ok(g.filters.some((f) => f.id === two[1].tier.stats[0].ids[0]));
    assert.ok(g.filters.every((f) => f.value.min > 0));
    assert.ok(!JSON.stringify(q).includes('"id":""'));
  });

  test('vaga livre: entra um mod a mais', () => {
    const p = plan(new Map([[2, [pick('prefix', 'IncreasedLife')]]]));
    assert.ok(p.stats.some((s) => /Lightning damage/i.test(s.text)));
    assert.ok(p.stats.find((s) => s.key === 'pseudo.pseudo_total_life')?.enabled);
  });

  test('preço de comparação: só os mods que ficam', () => {
    const p = plan(new Map([[0, [pick('prefix', 'IncreasedLife')]], [3, [pick('suffix', 'FireResistance')]]]), true);
    const text = p.stats.map((s) => s.text).join('\n');
    assert.ok(!/Lightning damage|Strength|maximum Life|Fire Resistance/i.test(text), text);
    assert.ok(on(p).length >= 2);
  });

  const real = (name) => {
    const it = parseItem(fixtureText(loadFixtures(), `items/${name}`));
    const s = S.swapSlots(it);
    const opts = S.swapOptions(it, rows(S.craftSlug(it)), data);
    const at = (re) => s.find((x) => x.mod && re.test(x.mod.lines.map((l) => l.map((p) => p.text ?? p.shown).join('')).join('/')));
    const go = (slot, re, kept = false) => {
      const o = S.optionsFor(slot, s, opts, none, it, data).find((x) => re.test(x.tiers[0].en));
      assert.ok(o, `${name}: sem opção ${re}`);
      return S.swapPlan(it, buildPlan(it, data, RANGE), s, new Map([[slot.index, [{ option: o, tier: o.tiers[0] }]]]), data, RANGE, kept);
    };
    return { at, go, item: it, plan: buildPlan(it, data, RANGE) };
  };

  const dps = (p) => p.stats.find((s) => s.propKey === 'dps');

  test('arco: velocidade de ataque nova entra no DPS e não vira mod exigido', () => {
    const { at, go, plan } = real('obliterator-bow.txt');
    const p = go(at(/Level of all/), /Attack Speed/);
    const k = 1 + 17 / 100;
    assert.ok(Math.abs(dps(p).value / dps(plan).value - k) < 0.01, `${dps(plan).value} -> ${dps(p).value}`);
    assert.ok(dps(p).enabled);
    assert.ok(!p.stats.some((s) => s.enabled && /Attack Speed|increased Physical Damage|Fire Damage|Lightning Damage/.test(s.text)));
    assert.ok(p.stats.some((s) => s.enabled && /Critical Damage Bonus/.test(s.text)), 'crítico não está no DPS');
  });

  test('arco: tirar um mod de dano baixa o DPS usado na comparação', () => {
    const { at, go, plan } = real('obliterator-bow.txt');
    const kept = go(at(/Lightning Damage/), /Cold Damage/, true);
    const aps = plan.stats.find((s) => s.propKey === 'aps').value;
    assert.ok(Math.abs(dps(plan).value - dps(kept).value - ((10 + 228) / 2) * aps) < 1, `${dps(plan).value} -> ${dps(kept).value}`);
    const swapped = go(at(/Lightning Damage/), /Cold Damage/);
    assert.ok(dps(swapped).value > dps(kept).value);
  });

  test('dano físico: tirar e pôr o mesmo mod volta ao mesmo número', () => {
    const { item } = real('obsidian-dagger-ambush-bleed.txt');
    const without = S.remeasure(item, item.mods.filter((m) => !/increased Physical/.test(JSON.stringify(m.lines))), 'weapon.dagger');
    const back = S.remeasure(without, item.mods, 'weapon.dagger');
    const phys = (i) => i.properties.find((x) => x.label === 'Physical Damage').value.match(/[\d.]+/g).slice(0, 2).map(Number).reduce((a, b) => a + b, 0) / 2;
    assert.ok(phys(without) < phys(item));
    assert.ok(Math.abs(phys(back) - phys(item)) < 0.05, `${phys(item)} ${phys(back)}`);
    assert.equal(S.remeasure(item, item.mods, 'weapon.dagger').properties.length, item.properties.length);
  });

  test('foco: trocar o mod de escudo muda a defesa pedida', () => {
    const { at, go, plan } = real('oracular-focus-more-spell-damage.txt');
    const es = (p) => p.stats.find((s) => s.propKey === 'es').value;
    assert.ok(es(go(at(/increased Energy Shield/), /Fire Damage|Spell Damage|Mana/, true)) < es(plan));
  });

  test('foco: a defesa fica e o dano de magia é exigido como mod', () => {
    const { at, go } = real('oracular-focus-more-spell-damage.txt');
    const p = go(at(/Lightning Resistance/), /Intelligence/);
    assert.ok(p.stats.find((s) => s.propKey === 'es').enabled);
    assert.ok(p.stats.some((s) => s.enabled && /Spell Damage/.test(s.text)));
    assert.ok(!p.stats.some((s) => s.enabled && /increased Energy Shield/.test(s.text)));
    assert.ok(p.stats.some((s) => s.enabled && /maximum Mana/i.test(s.text)), 'a outra metade do mod duplo continua');
  });

  test('todos os tipos de item: quase todos os mods casam com o site', () => {
    const dir = path.join(root, 'renderer/public/data/craft');
    const index = JSON.parse(fs.readFileSync(path.join(dir, 'index.json'), 'utf8'));
    let known = 0;
    let total = 0;
    const bad = [];
    for (const c of index.classes) {
      const d = JSON.parse(fs.readFileSync(path.join(dir, c.slug + '.json'), 'utf8'));
      const cls = c.group === 'jewel' || /Ruby|Emerald|Sapphire|Diamond/.test(c.slug) ? 'Jewels' : c.slug.replace(/_(str|dex|int)+(_(str|dex|int))*$/, '').replace(/_/g, ' ');
      const it = { ...ring, itemClass: cls, base: d.bases[0]?.name ?? '', itemLevel: 100, mods: [] };
      const seen = new Set(d.mods.filter((m) => m.w > 0).map((m) => `${m.gen}:${m.fam}:${m.en.replace(/\(.*?\)/g, '#').replace(/[\d.]+/g, '#')}`));
      const o = S.swapOptions(it, d.mods, data);
      const n = o.prefix.length + o.suffix.length;
      known += n;
      total += seen.size;
      if (n < seen.size * 0.8) bad.push(`${c.slug} ${n}/${seen.size}`);
    }
    note(`mods reconhecidos: ${known} de ${total}`);
    assert.ok(known / total > 0.9, `${known}/${total}`);
    assert.deepEqual(bad, []);
  });
}
done();
