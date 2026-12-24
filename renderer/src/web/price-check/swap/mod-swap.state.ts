import { Injectable, computed, effect, inject, signal, untracked } from '@angular/core';
import { CraftDataService } from '../../craft/craft-data.service';
import type { Listing, PricePlan } from '../filters/interfaces';
import { PriceCheckState } from '../price-check.state';
import { estimatePrice, type PriceEstimate } from '../trade/price-estimate';
import { PriceDataService } from '../trade/price-data.service';
import { PriceService } from '../trade/price.service';
import { LOOSEN_MAX, LOOSEN_STEP, canSwap, craftSlug, loosen, optionsFor, swapOptions, swapPlan, swapSlots, type Side, type SwapOption, type SwapPick, type SwapSlot, type SwapTier } from './mod-swap';

const MAX_WAITS = 2;
const MAX_WAIT_S = 20;

interface Original {
  plan: PricePlan;
  listing: Listing;
  result: ReturnType<PriceService['snapshot']>;
}

const filtersKey = (p: PricePlan, listing: Listing): string => JSON.stringify([p.filters, listing]);

@Injectable()
export class ModSwapState {
  private readonly state = inject(PriceCheckState);
  private readonly svc = inject(PriceService);
  private readonly data = inject(PriceDataService);
  private readonly craft = inject(CraftDataService);

  readonly open = signal(false);
  readonly editing = signal<number | null>(null);
  readonly failed = signal(false);
  readonly picks = signal<ReadonlyMap<number, readonly SwapPick[]>>(new Map());
  private readonly all = signal<Record<Side, SwapOption[]> | null>(null);
  readonly original = signal<Original | null>(null);
  readonly running = signal(false);
  readonly percent = signal(0);
  // Price with only the mods that stay; kept while the same search would be made. `filters`: what it was searched under.
  private readonly keptPrice = signal<{ key: string; filters: string; league: string; total: number; estimate: PriceEstimate | null } | null>(null);
  private seq = 0;

  readonly available = computed(() => {
    const it = this.state.item();
    const p = this.state.plan();
    return !!it && p?.mode === 'search' && p.preset === 'pseudo' && !p.statsIgnored && canSwap(it);
  });
  readonly slots = computed<SwapSlot[]>(() => {
    const it = this.state.item();
    return it && this.available() ? swapSlots(it) : [];
  });
  readonly options = computed<SwapOption[]>(() => {
    const it = this.state.item();
    const all = this.all();
    const slot = this.slots().find((s) => s.index === this.editing());
    return it && all && slot ? optionsFor(slot, this.slots(), all, this.picks(), it, this.data) : [];
  });
  readonly loading = computed(() => this.open() && !this.all() && !this.failed());

  readonly before = computed(() => {
    const k = this.keptPrice();
    const p = this.state.plan();
    return k && p && k.league === this.svc.league() && k.filters === filtersKey(p, this.state.listing()) ? k : null;
  });
  readonly after = computed(() => (this.original() && !this.running() && !this.svc.busy() && this.svc.searched() && !this.svc.error() ? { total: this.svc.total(), estimate: estimatePrice(this.svc.listings(), this.svc.total()) } : null));
  readonly gain = computed(() => {
    const a = this.before()?.estimate;
    const b = this.after()?.estimate;
    return a && b ? b.mid - a.mid : null;
  });
  readonly nextPercent = computed(() => (this.percent() + LOOSEN_STEP <= LOOSEN_MAX ? this.percent() + LOOSEN_STEP : null));

  constructor() {
    effect(() => {
      this.state.built();
      untracked(() => this.clear());
    });
  }

  private clear(): void {
    this.seq++;
    this.open.set(false);
    this.editing.set(null);
    this.failed.set(false);
    this.picks.set(new Map());
    this.all.set(null);
    this.original.set(null);
    this.running.set(false);
    this.percent.set(0);
    this.keptPrice.set(null);
  }

  async toggle(): Promise<void> {
    this.open.update((v) => !v);
    this.editing.set(null);
    const it = this.state.item();
    if (!this.open() || this.all() || !it) return;
    this.failed.set(false);
    try {
      const file = await this.craft.loadClass(craftSlug(it));
      if (this.state.item() === it) this.all.set(swapOptions(it, file.mods, this.data));
    } catch {
      if (this.state.item() === it) this.failed.set(true);
    }
  }

  private setPicks(index: number, list: readonly SwapPick[]): void {
    const next = new Map(this.picks());
    if (list.length) next.set(index, list);
    else next.delete(index);
    this.picks.set(next);
  }

  // One more option means "any of these"; a double mod only goes alone (the site cannot ask for "both of A or B").
  pick(index: number, option: SwapOption): void {
    const cur = this.picks().get(index) ?? [];
    if (cur.some((p) => p.option.id === option.id)) return this.setPicks(index, cur.filter((p) => p.option.id !== option.id));
    const next: SwapPick = { option, tier: option.tiers[0] };
    const alone = next.tier.stats.length > 1 || cur.some((p) => p.tier.stats.length > 1);
    this.setPicks(index, alone ? [next] : [...cur, next]);
  }

  setTier(index: number, option: SwapOption, tier: SwapTier): void {
    this.setPicks(index, (this.picks().get(index) ?? []).map((p) => (p.option.id === option.id ? { option, tier } : p)));
  }

  undo(index: number): void {
    this.setPicks(index, []);
  }

  async run(): Promise<void> {
    const it = this.state.item();
    const plan = this.state.plan();
    if (!it || !plan || !this.picks().size) return;
    const original = this.original() ?? { plan, listing: this.state.listing(), result: this.svc.snapshot() };
    this.original.set(original);
    this.percent.set(0);
    this.editing.set(null);
    // Filters changed after the first swap (listed, currency...) keep counting.
    const base = { ...original.plan, filters: plan.filters };
    const make = (keptOnly: boolean) => swapPlan(it, base, this.slots(), this.picks(), this.data, this.state.rangePct(), keptOnly);
    await this.search(make(false), make(true));
  }

  // The mods that stay are loosened too, so the two prices keep being compared the same way.
  async loosenMore(): Promise<void> {
    const it = this.state.item();
    const plan = this.state.plan();
    const pct = this.nextPercent();
    const original = this.original();
    if (!it || !plan || !original || pct === null) return;
    this.percent.set(pct);
    const kept = swapPlan(it, { ...original.plan, filters: plan.filters }, this.slots(), this.picks(), this.data, this.state.rangePct(), true);
    await this.search(loosen(plan, pct), loosen(kept, pct));
  }

  private async search(next: PricePlan, kept: PricePlan): Promise<void> {
    const my = ++this.seq;
    const listing = this.state.listing();
    const league = this.svc.league();
    const key = JSON.stringify([kept.stats.filter((s) => s.enabled).map((s) => [s.key, s.tradeId, s.min, s.max]), filtersKey(kept, listing)]);
    this.state.plan.set(next);
    this.state.dirty.set(false);
    this.running.set(true);
    try {
      if (this.keptPrice()?.key !== key || this.keptPrice()?.league !== league) {
        this.keptPrice.set(null);
        // With nothing left to ask for, the price would be of any item of the class.
        if (kept.stats.some((s) => s.enabled)) {
          await this.ask(kept, listing, my);
          if (my !== this.seq || this.svc.error()) return;
          this.keptPrice.set({ key, filters: filtersKey(kept, listing), league, total: this.svc.total(), estimate: estimatePrice(this.svc.listings(), this.svc.total()) });
        }
      }
      await this.ask(next, listing, my);
    } finally {
      if (my === this.seq) this.running.set(false);
    }
  }

  // A swap is two searches in a row: a short wait asked by the site is waited for here instead of ending in an error.
  private async ask(plan: PricePlan, listing: Listing, my: number): Promise<void> {
    await this.svc.run(plan, listing);
    for (let i = 0; i < MAX_WAITS; i++) {
      const wait = this.svc.retry();
      if (my !== this.seq || !this.svc.error() || !wait || wait > MAX_WAIT_S) return;
      await new Promise((r) => setTimeout(r, (wait + 1) * 1000));
      if (my !== this.seq) return;
      await this.svc.run(plan, listing);
    }
  }

  // Brings the first result back without another search.
  restore(): void {
    const o = this.original();
    if (!o) return;
    this.seq++;
    this.running.set(false);
    this.picks.set(new Map());
    this.editing.set(null);
    this.original.set(null);
    this.percent.set(0);
    this.state.listing.set(o.listing);
    this.state.plan.set(o.plan);
    this.state.dirty.set(false);
    this.svc.restore(o.result);
    if (o.result.league !== this.svc.league()) void this.state.search(true);
  }
}
