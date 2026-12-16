// "What if this mod were another one?": the rare item with some of its prefixes/suffixes changed, as a search on the trade site.
import { modifiersPage, type ItemMod, type ModPart, type ParsedItem } from '../../../parser/item-parser';
import type { CraftRow } from '../../craft/craft-types';
import { buildPlan } from '../filters/create-plan';
import type { AnyOfOption, PricePlan, StatFilter } from '../filters/interfaces';
import { canonicalClass } from '../filters/item-classes';
import { lineText, typesFor, value } from '../filters/util';
import type { PriceDataService } from '../trade/price-data.service';
import type { StatContext } from '../trade/stat-match';

export type Side = 'prefix' | 'suffix';

/** One prefix or suffix place of the item; `mod` is null in a free one. */
export interface SwapSlot {
  index: number;
  side: Side;
  mod: ItemMod | null;
  /** Fractured mods never leave the item. */
  locked: boolean;
}

export interface SwapTier {
  /** 1 = best, counted over every tier of the mod, like the game does. */
  tier: number;
  lvl: number;
  en: string;
  pt: string;
  lines: ModPart[][];
  /** One entry per trade site stat (hybrid mods have two or more). */
  stats: AnyOfOption[];
}

export interface SwapOption {
  id: string;
  side: Side;
  fam: string;
  /** Best first; only the ones the item level allows. */
  tiers: SwapTier[];
  /** Same mod the place already has: a better tier of it. */
  same: boolean;
}

export interface SwapPick {
  option: SwapOption;
  tier: SwapTier;
}

/** Slot index -> what would be there; two or more picks = any of them will do. */
export type SwapPicks = ReadonlyMap<number, readonly SwapPick[]>;

type Data = PriceDataService;
const RANGE = /\((-?\d+(?:\.\d+)?)—(-?\d+(?:\.\d+)?)\)/g;
const GEN: Record<Side, 1 | 2> = { prefix: 1, suffix: 2 };
const sideOf = (m: ItemMod): Side | null => (m.kind === 'prefix' || m.kind === 'suffix' ? m.kind : null);

/** PoE2DB page with the mods of this base; the craft files use the same names. */
export function craftSlug(item: ParsedItem): string {
  return modifiersPage(item).trim().replace(/ /g, '_');
}

// Needs the copy that tells prefixes from suffixes, and an item that can still change.
export function canSwap(item: ParsedItem): boolean {
  return item.rarity === 'Rare' && !item.unidentified && !item.corrupted && !item.mirrored && !item.sanctified && item.prefixes + item.suffixes > 0 && !/^(Waystones|Tablets|Relics)$/.test(item.itemClass) && !!craftSlug(item);
}

export function swapSlots(item: ParsedItem): SwapSlot[] {
  const perSide = /^Jewels$/.test(item.itemClass) ? 2 : 3;
  const out: SwapSlot[] = [];
  for (const side of ['prefix', 'suffix'] as const) {
    const mods = item.mods.filter((m) => sideOf(m) === side);
    for (const mod of mods) out.push({ index: out.length, side, mod, locked: mod.origin === 'fractured' });
    // Bases with another limit ("+1 Prefix Modifier allowed") only show the places they already use.
    for (let n = mods.length; n < perSide; n++) out.push({ index: out.length, side, mod: null, locked: false });
  }
  return out;
}

// "+(41—45)% to Fire Resistance" as the parser would read it on an item with the lowest roll of the tier.
export function rowParts(line: string): ModPart[] {
  const parts: ModPart[] = [];
  let at = 0;
  for (const m of line.matchAll(RANGE)) {
    if (m.index > at) parts.push({ text: line.slice(at, m.index) });
    const [a, b] = [parseFloat(m[1]), parseFloat(m[2])];
    parts.push({ value: Math.min(a, b), min: Math.min(a, b), max: Math.max(a, b), shown: String(Math.min(a, b)) });
    at = m.index + m[0].length;
  }
  if (at < line.length) parts.push({ text: line.slice(at) });
  return parts;
}

const contextOf = (item: ParsedItem): StatContext => ({ itemClass: canonicalClass(item.itemClass), rarity: item.rarity, name: item.name });

function matchLines(lines: ModPart[][], item: ParsedItem, data: Data, mod: ItemMod): AnyOfOption[] | null {
  const types = typesFor(mod, item.itemClass);
  const ctx = contextOf(item);
  const one = (text: string) => {
    const m = data.matchStat(text, types, ctx);
    if (!m) return null;
    const local = data.localOf(m.hit.id);
    return { key: m.key, ids: [...new Set([m.hit.id, ...(local ? [local] : []), ...(m.hit.twins ?? [])])], min: value(m.values) };
  };
  // Some stats of the site take the whole mod ("...:\n#% increased ...").
  const whole = lines.length > 1 ? one(lines.map(lineText).join('\n')) : null;
  if (whole) return [whole];
  const out = [];
  for (const l of lines) {
    const hit = one(lineText(l));
    if (!hit) return null;
    out.push(hit);
  }
  return out.length ? out : null;
}

const signature = (stats: { key: string }[]): string => stats.map((s) => s.key).sort().join('|');
const templateOf = (row: CraftRow): string => row.en.replace(RANGE, '#').replace(/\d+(?:\.\d+)?/g, '#');

/** Every mod a place can take, per side: what the base and the item level allow and the trade site knows. */
export function swapOptions(item: ParsedItem, rows: readonly CraftRow[], data: Data): Record<Side, SwapOption[]> {
  const out: Record<Side, SwapOption[]> = { prefix: [], suffix: [] };
  const level = item.itemLevel ?? 100;
  for (const side of ['prefix', 'suffix'] as const) {
    const groups = new Map<string, CraftRow[]>();
    for (const r of rows) {
      if (r.gen !== GEN[side] || r.w <= 0) continue;
      const id = `${side}:${r.fam}:${templateOf(r)}`;
      const list = groups.get(id);
      if (list) list.push(r);
      else groups.set(id, [r]);
    }
    for (const [id, list] of groups) {
      const tiers: SwapTier[] = [];
      [...list].sort((a, b) => b.lvl - a.lvl).forEach((r, i) => {
        if (r.lvl > level) return;
        const lines = r.en.split('\n').map((l) => rowParts(l.trim()));
        const stats = matchLines(lines, item, data, { kind: side, lines });
        if (stats) tiers.push({ tier: i + 1, lvl: r.lvl, en: r.en, pt: r.pt, lines, stats });
      });
      if (tiers.length) out[side].push({ id, side, fam: list[0].fam, tiers, same: false });
    }
  }
  return out;
}

/** The family of each mod the item has, found by what the mod does. */
function familyOf(mod: ItemMod, options: readonly SwapOption[], item: ParsedItem, data: Data): string | null {
  const own = matchLines(mod.lines, item, data, mod);
  if (!own) return null;
  const sig = signature(own);
  return options.find((o) => signature(o.tiers[0].stats) === sig)?.fam ?? null;
}

/** What can go in this place: an item never has two mods of one family, so the ones that stay (or were picked elsewhere) block theirs. */
export function optionsFor(slot: SwapSlot, slots: readonly SwapSlot[], all: Record<Side, SwapOption[]>, picks: SwapPicks, item: ParsedItem, data: Data): SwapOption[] {
  const taken = new Set<string>();
  for (const s of slots) {
    if (s.index === slot.index) continue;
    const picked = picks.get(s.index);
    if (picked?.length) for (const p of picked) taken.add(`${s.side}:${p.option.fam}`);
    else if (s.mod) taken.add(`${s.side}:${familyOf(s.mod, all[s.side], item, data)}`);
  }
  const mine = slot.mod ? familyOf(slot.mod, all[slot.side], item, data) : null;
  return all[slot.side]
    .filter((o) => !taken.has(`${slot.side}:${o.fam}`))
    .map((o) => ({ ...o, same: o.fam === mine }))
    .sort((a, b) => Number(b.same) - Number(a.same));
}

const DEFENCE = '(?:armour|evasion(?: rating)?|energy shield)';
const ARMOUR_LOCAL = new RegExp(`^(?:\\+?[\\d.]+ to (?:maximum )?|[\\d.]+% increased )${DEFENCE}(?:(?:,| and) ${DEFENCE})*$`, 'i');
// Only what the checked DPS and Spirit filters count: spell damage and critical hits are searched as mods.
const WEAPON_LOCAL = /^(?:[\d.]+% increased physical damage|adds .+ (?:physical|fire|cold|lightning|chaos) damage|[\d.]+% increased attack speed|[\d.]+% increased spirit|\+?[\d.]+ to spirit)$/i;

/** Lines already counted in the numbers of the piece (its defences, DPS): the search uses one or the other. */
function feedsProps(line: ModPart[], plan: PricePlan): boolean {
  const cat = plan.category ?? '';
  const re = cat.startsWith('armour.') ? ARMOUR_LOCAL : cat.startsWith('weapon.') ? WEAPON_LOCAL : null;
  return !!re && plan.category !== 'armour.quiver' && re.test(lineText(line).trim());
}

/**
 * The search for the changed item: every mod that stays plus the new ones. `keptOnly` leaves the changed places out:
 * the price of what is already good, to compare with.
 */
export function swapPlan(item: ParsedItem, base: PricePlan, slots: readonly SwapSlot[], picks: SwapPicks, data: Data, range: number, keptOnly = false): PricePlan {
  const replaced = new Map<ItemMod, ItemMod | null>();
  const added: ItemMod[] = [];
  const anyOf: StatFilter[] = [];
  const changed: ModPart[][][] = [];
  const floors = new Map<string, number>();
  for (const slot of slots) {
    const picked = picks.get(slot.index);
    if (!picked?.length) continue;
    if (slot.mod) {
      replaced.set(slot.mod, null);
      changed.push(slot.mod.lines);
    }
    if (keptOnly) continue;
    if (picked.length > 1) {
      for (const p of picked) changed.push(p.tier.lines);
      const options = picked.map((p) => p.tier.stats[0]);
      anyOf.push({ key: 'swap:' + slot.index, kind: 'stat', tradeId: '', tag: 'explicit', text: picked.map((p) => p.tier.en.replace(RANGE, '$1')).join(' / '), value: null, enabled: true, min: null, max: null, anyOf: options });
      continue;
    }
    const { option, tier } = picked[0];
    const mod: ItemMod = { kind: option.side, tier: tier.tier, lines: tier.lines };
    changed.push(tier.lines);
    for (const s of tier.stats) if (s.min !== null) floors.set(s.ids[0], s.min);
    if (slot.mod) replaced.set(slot.mod, mod);
    else added.push(mod);
  }
  const mods = [...item.mods.flatMap((m) => (replaced.has(m) ? (replaced.get(m) ?? []) : m)), ...added];
  const next = buildPlan({ ...item, mods }, data, range);
  // The defences and the DPS were measured with the old mods: when one of them changes, each mod is searched by itself.
  const measured = !changed.some((lines) => lines.some((l) => feedsProps(l, next)));
  const affixes = new Set<string>();
  for (const m of mods) {
    const lines = sideOf(m) ? m.lines.filter((l) => !measured || !feedsProps(l, next)) : [];
    for (const s of matchLines(lines, item, data, m) ?? []) affixes.add(s.ids[0]);
  }
  const stats = next.stats.map((s) => {
    if (s.kind === 'prop') return measured ? s : { ...s, enabled: false };
    if (s.tag === 'pseudo' || s.hidden || !affixes.has(s.tradeId)) return s;
    const floor = floors.get(s.tradeId);
    // A picked tier is searched from its lowest roll up.
    return { ...s, enabled: true, ...(floor !== undefined && s.value === floor ? { min: floor } : {}) };
  });
  return { ...next, filters: base.filters, stats: [...anyOf, ...stats] };
}

export const LOOSEN_STEP = 15;
export const LOOSEN_MAX = 45;

/** The same search asking for a little less of each mod, for when nobody sells one that good. */
export function loosen(plan: PricePlan, percent: number): PricePlan {
  const less = (v: number) => Math.floor((v - Math.abs(v) * (percent / 100)) * 100 + 1e-9) / 100;
  const round = (v: number) => (Number.isInteger(v) ? Math.floor(less(v) + 1e-9) : less(v));
  return {
    ...plan,
    stats: plan.stats.map((s) => {
      if (s.anyOf) return { ...s, anyOf: s.anyOf.map((o) => ({ ...o, min: o.min === null ? null : round(o.min) })) };
      if (!s.enabled || s.value === null || s.option !== undefined || s.min === null || s.tradeId.startsWith('pseudo.pseudo_number_of_')) return s;
      return { ...s, min: Math.min(s.min, round(s.value)) };
    }),
  };
}
