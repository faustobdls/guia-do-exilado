// Remnant (Runeshape Combinations): each reward line read from the screen, by name and amount. Pure: no Angular.
import type { RewardsScanLine } from '../../../../ipc/types';
import { editDistance } from '../item-check/mod-tiers';

// Wrong letters accepted, as a share of the name.
const MAX_WRONG = 0.15;
const MAX_QTY = 99;

export interface RemnantRow {
  line: RewardsScanLine;
  name: string;
  qty: number;
  // Divine, for the whole amount; null = no price.
  div: number | null;
  // Skill and support gems: poe.ninja does not price them, only a search does. level null = the game does not say it.
  gem?: { level: number | null; key: string; asked: boolean };
}

// What the list can hold. rewards and gems: how the game writes each one → its English name; fixed: rewards that always come in one amount.
export interface RemnantNames {
  rewards: ReadonlyMap<string, string>;
  gems?: ReadonlyMap<string, string>;
  fixed?: ReadonlyMap<string, number>;
}

const plain = (s: string): string => s.toLowerCase().replace(/[^\p{L}\p{N} ]/gu, '').replace(/\s+/g, ' ').trim();
const digits = (s: string): string => s.replace(/\D/g, '');

// "6x Arcanist's Etcher" → 6 and the name; the small "1x" is often read as "Ix", "lx" or "|x". null = the amount could not be read.
export function parseReward(text: string): { qty: number | null; name: string } | null {
  const m = /^\W{0,3}(\d{1,2}|[il|t!])\s?[x×]\s*(.{3,})$/i.exec(text.trim());
  if (m) {
    const qty = /^\d/.test(m[1]) ? Number(m[1]) : 1;
    return { qty: qty >= 1 && qty <= MAX_QTY ? qty : null, name: m[2].trim() };
  }
  const bare = /^\W{0,3}(?:x\s+)?(\p{L}.{4,})$/iu.exec(text.trim());
  return bare ? { qty: null, name: bare[1].trim() } : null;
}

// "Skill Level 20: Grim Pillars", "Support: Scouring Flame". The scene around the book can hide the first word or add noise before it.
const GEM_LINE = /(?:^|[^\p{L}])(?:(?:skill|support|habilidade|suporte)(?:\s+(?:level|n[ií]vel)\s+(\d{1,2}))?|(?:level|n[ií]vel)\s+(\d{1,2}))\s?:\s*(.{3,})$/iu;

export function parseGem(text: string): { level: number | null; name: string } | null {
  const m = GEM_LINE.exec(text.trim());
  if (!m) return null;
  const level = m[1] ?? m[2];
  return { level: level ? Number(level) : null, name: m[3].trim() };
}

// The known name the text stands for. A gem or Flux level has to be right, and a tie means it cannot be told.
export function closestName(text: string, names: readonly string[]): string | null {
  const target = plain(text);
  if (target.length < 5) return null;
  let best: { name: string; d: number } | null = null;
  let tie = false;
  for (const name of names) {
    if (digits(name) !== digits(text)) continue;
    const key = plain(name);
    const d = editDistance(target, key, Math.floor(key.length * MAX_WRONG));
    if (d > key.length * MAX_WRONG) continue;
    if (!best || d < best.d) {
      best = { name, d };
      tie = false;
    } else if (d === best.d && name !== best.name) tie = true;
  }
  return best && !tie ? best.name : null;
}

// Top to bottom, as in the game. A reward whose amount was not read keeps its name and gets no price.
export function remnantRows(lines: readonly RewardsScanLine[], names: RemnantNames, prices: ReadonlyMap<string, { div: number }>, gemPrices: ReadonlyMap<string, number | null> = new Map()): RemnantRow[] {
  const shown = [...names.rewards.keys()];
  const gems = [...(names.gems?.keys() ?? [])];
  return [...lines]
    .sort((a, b) => a.y - b.y)
    .flatMap((line): RemnantRow[] => {
      const gem = parseGem(line.t);
      if (gem) {
        const name = names.gems?.get(closestName(gem.name, gems) ?? '');
        if (!name) return [];
        const key = gemKey(name, gem.level);
        return [{ line, name, qty: 1, div: gemPrices.get(key) ?? null, gem: { level: gem.level, key, asked: gemPrices.has(key) } }];
      }
      const read = parseReward(line.t);
      const name = read && names.rewards.get(closestName(read.name, shown) ?? '');
      if (!read || !name) return [];
      const unit = prices.get(name.toLowerCase())?.div ?? null;
      const qty = read.qty ?? names.fixed?.get(name) ?? 0;
      return [{ line, name, qty, div: unit !== null && qty ? unit * qty : null }];
    });
}

export const gemKey = (name: string, level: number | null): string => `${name}|${level ?? ''}`;

// The same list read twice, even with a line lost in one of the readings.
const SAME_LIST = 0.7;
export function sameList(a: readonly string[], b: readonly string[]): boolean {
  const both = a.filter((n) => b.includes(n)).length;
  return both > 0 && both >= SAME_LIST * Math.max(a.length, b.length);
}

export function bestReward(rows: readonly RemnantRow[]): RemnantRow | null {
  // A gem still without its search could be the best one.
  if (rows.some((r) => r.gem && !r.gem.asked)) return null;
  const priced = rows.filter((r) => r.div !== null);
  return priced.length > 1 ? priced.reduce((a, b) => (b.div! > a.div! ? b : a)) : null;
}
