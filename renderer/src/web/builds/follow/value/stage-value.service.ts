import { Injectable, computed, inject, signal } from '@angular/core';
import type { FollowBuild, FollowItem, FollowStage } from '../../../../../../ipc/models';
import { bridge } from '../../../background/bridge';
import { ConfigService } from '../../../background/config.service';
import { I18n } from '../../../i18n/i18n';
import type { Listing } from '../../../price-check/filters/interfaces';
import { PriceDataService } from '../../../price-check/trade/price-data.service';
import { searchSiteUrl } from '../../../price-check/trade/pathofexile-trade';
import type { FetchedItem } from '../../../price-check/trade/price.models';
import { PriceService } from '../../../price-check/trade/price.service';
import { FollowArtService } from '../follow-art.service';
import { FollowItemTips, followRarity } from '../follow-item-tip.service';
import { ENOUGH_SELLERS, isKeyMod, itemKind, lineageGems, rareQuery, searchSteps, splitMoney, sumRows, typicalPrice, uniquePrice, uniqueQuery, uniqueTypes, wantedStats, type LowCurrency, type MoneyPart, type MoneyRates, type UniqueLine, type ValueRow } from './stage-value';

// The trade site only lets a few searches out per minute: the estimate waits for its turn instead of failing.
// The longest window of the site is 5 minutes; past that something is wrong.
const MAX_WAIT_S = 330;
const MAX_WAITS = 12;
// Prices of rare items move slowly next to the size of the estimate; the same item in another stage reuses its answer.
const KEEP_MS = 30 * 60 * 1000;
const PAGE = 10;

export interface StageEstimate {
  at: number;
  league: string;
  rows: ValueRow[];
  rates: MoneyRates;
  running: boolean;
  // Seconds the trade site asked to wait (0 = not waiting).
  waiting: number;
  stopped: boolean;
  error: string;
  // The site asked for a check in the browser.
  blocked: boolean;
}

// Why the trade searches ended before the last item.
class SearchStop extends Error {
  constructor(
    message: string,
    readonly blocked = false,
  ) {
    super(message);
  }
}

type Found = Pick<ValueRow, 'status' | 'div' | 'source' | 'asked' | 'mods' | 'sellers' | 'url'>;

// Value of a stage, on the player's click. Uniques and Lineage gems: poe.ninja. Rare and magic items: one trade search at a time.
@Injectable({ providedIn: 'root' })
export class StageValueService {
  private readonly cfg = inject(ConfigService);
  private readonly price = inject(PriceService);
  private readonly data = inject(PriceDataService);
  private readonly art = inject(FollowArtService);
  private readonly tips = inject(FollowItemTips);
  private readonly i18n = inject(I18n);

  private readonly estimates = signal<Record<string, StageEstimate>>({});
  private readonly found = new Map<string, { at: number; value: Found }>();
  // Bumped by a new estimate or the stop button: the old run ends at its next step.
  private run = 0;
  private runningKey = '';

  readonly core = computed<LowCurrency>(() => (this.cfg.config().price.coreCurrency === 'chaos' ? 'chaos' : 'exalted'));

  key(build: FollowBuild, stage: FollowStage): string {
    return `${build.id}:${build.importedAt}:${stage.id}`;
  }

  of(key: string): StageEstimate | null {
    return this.estimates()[key] ?? null;
  }

  money(div: number, rates: MoneyRates): MoneyPart[] {
    return splitMoney(div, rates, this.core());
  }

  stop(): void {
    this.run++;
    this.finish();
  }

  async estimate(key: string, stage: FollowStage): Promise<void> {
    this.stop();
    const my = ++this.run;
    this.runningKey = key;
    const alive = () => my === this.run;
    const start: StageEstimate = { at: Date.now(), league: '', rows: [], rates: { mirror: null, exalted: null, chaos: null }, running: true, waiting: 0, stopped: false, error: '', blocked: false };
    this.estimates.update((all) => ({ ...all, [key]: start }));
    const patch = (p: Partial<StageEstimate>) => {
      if (alive()) this.estimates.update((all) => (all[key] ? { ...all, [key]: { ...all[key], ...p } } : all));
    };
    try {
      this.price.syncLeague();
      const [problem] = await Promise.all([this.price.prepare(), this.art.load()]);
      if (!alive()) return;
      if (problem) return patch({ error: problem });
      const league = this.price.league();
      const money = await bridge.price.ninja(league, 'Currency');
      if (!alive()) return;
      if (!money.ok) return patch({ error: money.error });
      if (!money.data) return patch({ error: this.i18n.t('price.unexpected') });
      const { rates, lines, primary } = money.data;
      const values = new Map(Object.entries(lines).map(([id, l]) => [id, l.value]));
      values.set(primary || 'divine', 1);
      patch({ league, rates: { mirror: values.get('mirror') || null, exalted: rates['exalted'] || null, chaos: rates['chaos'] || null } });

      const uniques = await this.uniqueLines(league, stage);
      const gems = await this.gemRows(league, stage);
      if (!alive()) return;
      const rows = stage.items.map((item) => this.firstRow(item, uniques));
      const show = () => patch({ rows: [...rows, ...gems] });
      show();

      for (const [i, item] of stage.items.entries()) {
        if (rows[i].status !== 'pending') continue;
        const hit = await this.search(league, item, values, alive, (s) => patch({ waiting: s }));
        if (!alive()) return;
        rows[i] = { ...rows[i], ...hit };
        show();
      }
    } catch (e) {
      patch({ error: e instanceof SearchStop ? e.message : this.i18n.t('price.unexpected'), blocked: e instanceof SearchStop && e.blocked });
    } finally {
      if (alive()) this.finish();
    }
  }

  // Items still waiting count as not priced, so the total never passes for complete.
  private finish(): void {
    const key = this.runningKey;
    this.runningKey = '';
    if (!key) return;
    this.estimates.update((all) => {
      const e = all[key];
      if (!e?.running) return all;
      const stopped = e.rows.some((r) => r.status === 'pending') || (!e.rows.length && !e.error);
      return { ...all, [key]: { ...e, running: false, waiting: 0, stopped, rows: e.rows.map((r) => (r.status === 'pending' ? { ...r, status: 'failed' as const } : r)) } };
    });
  }

  private firstRow(item: FollowItem, uniques: readonly UniqueLine[]): ValueRow {
    const row: ValueRow = { slot: item.slot, name: this.tips.name(item), icon: this.art.itemIcon(item.name, item.base), status: 'pending', div: 0, source: '' };
    const rarity = followRarity(item);
    if (rarity === 'unique') {
      const line = uniquePrice(uniques, item.name, item.base);
      return line ? { ...row, status: 'ok', div: line.value, source: 'ninja', icon: row.icon || line.image || '' } : row;
    }
    if (item.mods.length) return row;
    return { ...row, status: rarity === 'normal' ? 'common' : 'noMods' };
  }

  // A page that fails leaves its uniques to the trade site.
  private async uniqueLines(league: string, stage: FollowStage): Promise<UniqueLine[]> {
    const types = new Set(stage.items.filter((i) => followRarity(i) === 'unique').flatMap((i) => uniqueTypes(i.slot)));
    const pages = await Promise.all([...types].map((t) => bridge.price.ninja(league, t).catch(() => null)));
    return pages.flatMap((p) => (p?.ok && p.data ? Object.values(p.data.lines) : []));
  }

  private async gemRows(league: string, stage: FollowStage): Promise<ValueRow[]> {
    if (!stage.groups.length) return [];
    const r = await bridge.price.ninja(league, 'LineageSupportGems').catch(() => null);
    if (!r?.ok || !r.data) return [];
    const priced = new Map(Object.values(r.data.lines).map((l) => [l.name.toLowerCase(), l.value]));
    return lineageGems(stage, priced).map((g) => ({ slot: 'gem', name: g.name, icon: '', status: 'ok', div: g.div, source: 'ninja' }));
  }

  private async search(league: string, item: FollowItem, values: ReadonlyMap<string, number>, alive: () => boolean, waiting: (s: number) => void): Promise<Found> {
    const listing = this.cfg.config().price.listing;
    const id = JSON.stringify([league, listing, item.slot.replace(/\d+$/, ''), item.name, item.base, item.mods]);
    const old = this.found.get(id);
    if (old && Date.now() - old.at < KEEP_MS) return old.value;
    const value = await this.searchNow(league, listing, item, values, alive, waiting);
    if (alive() && value.status !== 'failed') this.found.set(id, { at: Date.now(), value });
    return value;
  }

  private async searchNow(league: string, listing: Listing, item: FollowItem, values: ReadonlyMap<string, number>, alive: () => boolean, waiting: (s: number) => void): Promise<Found> {
    const none: Found = { status: 'none', div: 0, source: 'trade' };
    const ask = async (body: unknown): Promise<{ div: number; sellers: number; url: string } | 'empty' | 'complex' | 'refused'> => {
      const s = await this.inTurn(() => bridge.price.search(league, body, true), alive, waiting);
      if (!s) return 'refused';
      if (!s.ok) return /too complex/i.test(s.error) ? 'complex' : 'refused';
      if (!s.data.result.length) return 'empty';
      const f = await this.inTurn(() => bridge.price.fetch(s.data.result.slice(0, PAGE), s.data.id), alive, waiting);
      if (!f?.ok) return 'refused';
      const offers = (f.data as FetchedItem[]).map((r) => {
        const unit = r.listing?.price ? values.get(r.listing.price.currency) : undefined;
        return { account: r.listing?.account?.name ?? '', div: unit === undefined ? null : unit * r.listing.price!.amount };
      });
      const typical = typicalPrice(offers);
      return typical === null ? 'empty' : { ...typical, url: searchSiteUrl(league, s.data.id, body) };
    };

    if (followRarity(item) === 'unique') {
      const r = await ask(uniqueQuery(item.name, item.base, listing));
      return typeof r === 'object' ? { status: 'ok', source: 'trade', ...r } : { ...none, status: r === 'empty' ? 'none' : 'failed' };
    }
    const kind = itemKind(item, this.art.itemIcon(item.name, item.base));
    const wanted = kind ? wantedStats(item, kind.itemClass, this.data) : null;
    if (!kind || !wanted?.stats.length) return { ...none, status: 'noMods' };
    const mods = wanted.stats.length;
    let best: Found | null = null;
    for (const step of searchSteps(mods, wanted.stats.filter(isKeyMod).length)) {
      let r = await ask(rareQuery(wanted.stats, kind.category, step, listing));
      if (r === 'complex') r = await ask(rareQuery(wanted.stats, kind.category, step, listing, true));
      if (!alive()) return { ...none, status: 'failed' };
      if (typeof r === 'object') {
        best = { status: 'ok', source: 'trade', asked: step.count, mods: mods + wanted.unknown, ...r };
        if (r.sellers >= ENOUGH_SELLERS) return best;
      } else if (r !== 'empty') return best ?? { ...none, status: 'failed' };
    }
    return best ?? none;
  }

  // Waits when the site asks to; null = stopped by the player.
  private async inTurn<T extends { ok: true } | { ok: false; error: string; retry?: number; code?: string }>(call: () => Promise<T>, alive: () => boolean, waiting: (s: number) => void): Promise<T | null> {
    for (let waits = 0; alive(); waits++) {
      const r = await call();
      if (r.ok) return r;
      if (r.code === 'blocked') throw new SearchStop(r.error, true);
      const retry = r.retry ?? 0;
      if (!retry) return r;
      if (retry > MAX_WAIT_S || waits >= MAX_WAITS) throw new SearchStop(r.error);
      for (let left = retry; left > 0 && alive(); left--) {
        waiting(left);
        await new Promise((done) => setTimeout(done, 1000));
      }
      waiting(0);
    }
    return null;
  }

  total(e: StageEstimate): { div: number; missing: number } {
    return sumRows(e.rows);
  }
}
