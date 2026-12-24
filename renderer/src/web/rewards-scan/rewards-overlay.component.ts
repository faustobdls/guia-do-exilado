import { ChangeDetectionStrategy, Component, OnDestroy, computed, effect, inject, signal } from '@angular/core';
import type { PriceReply } from '../../../../ipc/types';
import type { RewardsScanPayload } from '../background/bridge';
import { bridge } from '../background/bridge';
import { ConfigService } from '../background/config.service';
import { DataService } from '../background/data.service';
import { IconsService } from '../background/icons.service';
import { I18n, TPipe } from '../i18n/i18n';
import { allClasses } from '../item-check/mod-tiers-data';
import { formatAmount } from '../runes/runes-logic';
import { IconComponent } from '../ui/icon.component';
import { ninjaImage } from '../ui/ninja-image';
import { DEMO_EX_PER_DIV, DEMO_PRICES } from './rewards-scan-demo';
import { FollowGemData } from '../builds/follow/card/follow-gem-data';
import { gemPrice, gemSearch } from './remnant-gems';
import { bestReward, remnantRows, sameList, type RemnantNames, type RemnantRow } from './remnant-match';
import { failKey, frac, pagesFor, progressSteps, ritualCardBox, ritualRows, wellCenter, type PriceLine, type RitualRow, type StepView } from './rewards-logic';
import { narrowByArt } from './well-art';
import { classFits, classesDisagree, wellChoices, wellOptions, type WellChoice } from './well-match';

const DIVINE = 'Divine Orb';
const EXALTED = 'Exalted Orb';
// Cheap rewards fold into "+ n more" on the card.
const CARD_ROWS = 6;
// The error pill closes itself after this.
const FAIL_MS = 4500;
// Where the prices of the Remnant list go: right of it, as a fraction of the game height.
const REMNANT_PRICE_X = 588 / 1080;
// Ritual tags, as fractions of a reward's box.
const TAG_MIDDLE = 0.886;
const TAG_WIDTH = 0.95;
// More characters than this get a smaller font, or the tag would reach the next reward.
const TAG_CHARS = 3;
// poe.ninja keeps the Sagas and Alloys in these.
const REMNANT_EXTRA = ['Ritual', 'Verisium'];

interface Reward {
  name: string;
  cat: string;
  qty?: number[];
}

interface RewardFile {
  rewards?: Reward[];
}

interface PriceView {
  text: string;
  icon: string;
  cur: string;
}

// Gem search: n of total; wait = seconds the trade site asked for.
interface GemRun {
  state: 'busy' | 'done' | 'failed';
  n: number;
  total: number;
  wait: number;
}

const GEM_LISTINGS = 10;
// An answer for the same gem is good for this long.
const GEM_KEEP_MS = 30 * 60_000;
const MAX_GEM_WAIT_S = 120;
const MAX_GEM_WAITS = 6;
const pause = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms));

const tierSpan = ({ info }: WellChoice): string => (info.tierMax > info.tier ? `T${info.tier}–T${info.tierMax}` : `T${info.tier}`);

// Shows what one key press read from the game window; the window never takes the mouse.
@Component({
  selector: 'app-rewards-overlay',
  imports: [TPipe, IconComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './rewards-overlay.component.html',
  styleUrl: './rewards-overlay.component.scss',
})
export class RewardsOverlayComponent implements OnDestroy {
  private cfg = inject(ConfigService);
  private data = inject(DataService);
  private icons = inject(IconsService);
  private gems = inject(FollowGemData);
  private i18n = inject(I18n);

  protected readonly scan = signal<RewardsScanPayload | null>(null);
  // null = still being worked out.
  protected readonly choices = signal<WellChoice[] | null>(null);
  private readonly rewards = signal<Reward[] | null>(null);
  private readonly prices = signal<Map<string, PriceLine>>(new Map());
  private readonly exPerDiv = signal<number | null>(null);
  protected readonly loading = signal(false);
  private readonly rewardsReady: Promise<void>;
  // Divine; null = nobody is selling it.
  private readonly gemPrices = signal<ReadonlyMap<string, number | null>>(new Map());
  private readonly gemAt = new Map<string, number>();
  protected readonly gemRun = signal<GemRun | null>(null);
  // Divine per unit of each trade currency.
  private money = new Map<string, number>();
  private league = '';
  private lastList: string[] = [];
  private seq = 0;
  private shown = 0;
  private unsub: () => void;

  protected readonly tagMiddle = TAG_MIDDLE;
  protected readonly tagWidth = TAG_WIDTH;
  protected readonly tagChars = TAG_CHARS;

  // A single option read has nothing to be better than.
  protected readonly highlight = computed(() => {
    const list = this.choices() ?? [];
    return list.length > 1 ? list[0] : null;
  });
  protected readonly wellX = computed(() => this.left(wellCenter((this.choices() ?? []).map((c) => c.option), this.scan()?.header)));

  protected readonly ritualBox = computed(() => {
    const s = this.scan();
    return s ? ritualCardBox(s.grid, s.imgW, s.imgH) : null;
  });

  protected readonly remnant = computed<RemnantRow[]>(() => {
    const s = this.scan();
    if (!s || s.kind !== 'remnant' || !this.rewards()) return [];
    return remnantRows(s.lines, this.remnantNames(), this.prices(), this.gemPrices());
  });
  private readonly remnantNames = computed<RemnantNames>(() => {
    const list = this.rewards() ?? [];
    this.data.loaded(); // names in Portuguese arrive with the data
    return {
      rewards: new Map(list.map((r) => [this.name(r.name), r.name])),
      gems: new Map(this.gems.names().map((n) => [this.gems.name(n), n])),
      fixed: new Map(list.flatMap((r) => (r.qty?.length === 1 ? [[r.name, r.qty[0]] as const] : []))),
    };
  });
  protected readonly gemsToAsk = computed(() => this.gemRun() === null && this.remnant().some((r) => r.gem && !r.gem.asked));
  protected readonly bestRemnant = computed(() => bestReward(this.remnant()));

  protected readonly rows = computed<RitualRow[]>(() => {
    const s = this.scan();
    if (!s || s.kind !== 'ritual') return [];
    return ritualRows(s.items, this.prices(), this.exPerDiv(), this.cfg.config().rewardsScan?.minExalted ?? 50);
  });
  // Rows come sorted by price: without one (still loading, no internet) nothing is "worth most".
  protected readonly topRow = computed(() => this.rows().find((r) => r.div !== null) ?? null);
  protected readonly cardRows = computed(() => this.rows().slice(0, CARD_ROWS));
  protected readonly moreRows = computed(() => Math.max(0, this.rows().length - CARD_ROWS));

  // progress = the pill while reading (the Well tier tables load here too); fail = the pill with the reason.
  protected readonly mode = computed(() => {
    const s = this.scan();
    if (!s) return 'none';
    if (s.kind === 'progress') return 'progress';
    if (s.kind === 'error') return 'fail';
    if (s.kind === 'ritual') return 'ritual';
    if (s.kind === 'well') return this.choices() === null ? 'progress' : this.choices()?.length ? 'well' : 'fail';
    if (s.kind === 'remnant') return this.rewards() === null ? 'progress' : this.remnant().length ? 'remnant' : 'fail';
    return 'fail';
  });

  protected readonly steps = computed<StepView[]>(() => progressSteps(this.scan()?.step ?? 'tiers'));
  protected readonly failText = computed(() => {
    const s = this.scan();
    return s ? failKey(s.kind, s.error) : '';
  });

  protected readonly time = computed(() => {
    const s = this.scan();
    return s ? new Date(s.at).toLocaleTimeString(this.i18n.locale(), { hour: '2-digit', minute: '2-digit' }) : '';
  });

  protected readonly scanKey = computed(() => this.cfg.config().hotkeys.rewardsScan);
  protected readonly priceKey = computed(() => this.cfg.config().hotkeys.priceCheck || 'Ctrl+D');

  constructor() {
    document.body.classList.add('hud-mode');
    this.data.load().catch(() => undefined);
    this.icons.load().catch(() => undefined);
    this.gems.load();
    // Loaded with the hidden page, so the first reading does not wait for them.
    void allClasses();
    this.rewardsReady = fetch('data/runeshape-rewards.json')
      .then((r) => (r.ok ? (r.json() as Promise<RewardFile>) : null))
      .then((f) => this.rewards.set(Array.isArray(f?.rewards) ? f.rewards : []))
      .catch(() => this.rewards.set([]));
    this.unsub = bridge.rewardsScan.onShow((p) => this.onShow(p));
    // Reads scan() too: a new error after an error starts its own wait.
    effect((onCleanup) => {
      if (!this.scan() || this.mode() !== 'fail') return;
      const timer = setTimeout(() => bridge.rewardsScan.close(), FAIL_MS);
      onCleanup(() => clearTimeout(timer));
    });
  }

  ngOnDestroy(): void {
    this.unsub();
  }

  private onShow(p: RewardsScanPayload): void {
    const my = ++this.shown;
    this.choices.set(null);
    this.scan.set(p);
    // Two frames: the first draws this payload, the second only comes after it is on screen.
    requestAnimationFrame(() => requestAnimationFrame(() => bridge.rewardsScan.painted()));
    if (p.kind === 'well') void this.readWell(p).then((c) => my === this.shown && this.choices.set(c));
    if (p.kind === 'ritual' && p.items.length) void this.loadPrices(pagesFor(p.items));
    this.gemRun.set(null);
    if (p.kind === 'remnant') void this.showRemnant(my);
  }

  // The first press shows the poe.ninja prices; the same list read again also searches its gems (each search counts for the site's limit).
  private async showRemnant(my: number): Promise<void> {
    await this.rewardsReady;
    if (my !== this.shown) return;
    const list = this.remnant().map((r) => r.gem?.key ?? r.name);
    const again = sameList(list, this.lastList);
    this.lastList = list;
    const now = Date.now();
    this.gemPrices.update((m) => new Map([...m].filter(([k]) => now - (this.gemAt.get(k) ?? 0) < GEM_KEEP_MS)));
    if (again && this.remnant().some((r) => r.gem && !r.gem.asked)) this.gemRun.set({ state: 'busy', n: 0, total: 0, wait: 0 });
    await this.loadPrices(this.rewardPages());
    if (again && my === this.shown) await this.priceGems(my);
  }

  private async priceGems(my: number): Promise<void> {
    // Closed with Esc: the window is hidden and the rest is not searched.
    const alive = (): boolean => my === this.shown && !document.hidden;
    const wanted = [...new Map(this.remnant().flatMap((r) => (r.gem && !r.gem.asked ? [[r.gem.key, { name: r.name, level: r.gem.level }] as const] : [])))];
    if (!wanted.length) return this.gemRun.set(null);
    const listing = this.cfg.config().price.listing;
    const run = (state: GemRun['state'], n: number, wait = 0): void => {
      if (my === this.shown) this.gemRun.set({ state, n, total: wanted.length, wait });
    };
    if (!this.league || !this.money.size) return run('failed', 0);
    for (const [i, [key, gem]] of wanted.entries()) {
      const waiting = (s: number): void => run('busy', i + 1, s);
      waiting(0);
      const s = await this.inTurn(() => bridge.price.search(this.league, gemSearch(gem.name, gem.level, listing)), alive, waiting);
      if (!s) return run('failed', i);
      let div: number | null = null;
      if (s.result.length) {
        const offers = await this.inTurn(() => bridge.price.fetch(s.result.slice(0, GEM_LISTINGS), s.id), alive, waiting);
        if (!offers) return run('failed', i);
        div = gemPrice(offers, this.money);
      }
      this.gemAt.set(key, Date.now());
      this.gemPrices.update((m) => new Map(m).set(key, div));
    }
    run('done', wanted.length);
  }

  // Waits when the site asks to; null = closed, or the site refused.
  private async inTurn<T>(call: () => Promise<PriceReply<T>>, alive: () => boolean, waiting: (s: number) => void): Promise<T | null> {
    for (let waits = 0; alive(); waits++) {
      const r = await call();
      if (r.ok) return r.data;
      const retry = Math.ceil(r.retry ?? 0);
      if (r.code === 'blocked' || !retry || retry > MAX_GEM_WAIT_S || waits >= MAX_GEM_WAITS) return null;
      for (let left = retry; left > 0 && alive(); left--) {
        waiting(left);
        await pause(1000);
      }
      waiting(0);
    }
    return null;
  }

  private rewardPages(): string[] {
    return [...new Set([...(this.rewards() ?? []).map((r) => r.cat), ...REMNANT_EXTRA])];
  }

  // The item's class comes from the options themselves; its picture only decides when the classes left disagree.
  private async readWell(p: RewardsScanPayload): Promise<WellChoice[]> {
    const options = wellOptions(p.lines);
    const lang = this.cfg.config().ui.gameNames === 'pt' ? 'pt' : 'en';
    const fits = classFits(options, await allClasses(), lang);
    return wellChoices(options, classesDisagree(fits) ? await narrowByArt(fits, p.slot).catch(() => fits) : fits);
  }

  private async loadPrices(wanted: string[]): Promise<void> {
    const my = ++this.seq;
    if (/[?&]demo=/.test(location.hash)) {
      this.exPerDiv.set(DEMO_EX_PER_DIV);
      return this.prices.set(new Map(DEMO_PRICES.map((l) => [l.name.toLowerCase(), l])));
    }
    this.loading.set(true);
    try {
      const l = await bridge.price.leagues();
      if (!l.ok) return;
      const chosen = this.cfg.config().price.league;
      const league = chosen && l.data.list.some((x) => x.id === chosen) ? chosen : l.data.suggested;
      // Another league: the gem prices found so far are not its own.
      if (league !== this.league) this.gemPrices.set(new Map());
      this.league = league;
      const pages = [...new Set(['Currency', ...wanted])];
      const answers = await Promise.all(pages.map((page) => bridge.price.ninja(league, page)));
      if (my !== this.seq) return;
      const map = new Map<string, PriceLine>();
      for (const r of answers) {
        if (!r.ok || !r.data) continue;
        if (Number.isFinite(r.data.rates['exalted'])) this.exPerDiv.set(r.data.rates['exalted']);
        for (const line of Object.values(r.data.lines)) map.set(line.name.toLowerCase(), { name: line.name, div: line.value, image: ninjaImage(line.image ?? '') });
      }
      this.prices.set(map);
      const money = answers[0];
      if (money.ok && money.data) this.money = new Map(Object.entries(money.data.lines).map(([id, l]) => [id, l.value]));
    } finally {
      if (my === this.seq) this.loading.set(false);
    }
  }

  protected left(x: number): number {
    return frac(x, this.scan()?.imgW ?? 1) * 100;
  }

  protected top(y: number): number {
    return frac(y, this.scan()?.imgH ?? 1) * 100;
  }

  protected name(en: string): string {
    return this.data.gameName(en);
  }

  protected icon(r: RitualRow): string {
    return this.icons.get(r.name) || r.image;
  }

  // Big amounts in Divine Orbs, the rest in Exalted Orbs (always with the currency picture).
  protected price(div: number | null): PriceView | null {
    if (div === null) return null;
    const exDiv = this.exPerDiv();
    const inDiv = !exDiv || div >= 1;
    const cur = inDiv ? DIVINE : EXALTED;
    return { text: formatAmount(inDiv ? div : div * exDiv, this.i18n.locale()), icon: this.icons.get(cur), cur: this.data.gameName(cur) };
  }

  protected middle(c: WellChoice): number {
    return this.top(c.option.y + c.option.h / 2);
  }

  // "T2", or "T2–T5" when the numbers fit more than one tier or the item's class could not be told.
  protected tierText(c: WellChoice): string {
    return tierSpan(c);
  }

  // The roll only means something inside one known tier.
  protected oneTier(c: WellChoice): boolean {
    return c.info.sure && c.info.tierMax === c.info.tier;
  }

  // … = on its way, – = nobody is selling it, ? = no price known.
  protected remnantBlank(r: RemnantRow): string {
    if (r.gem) return r.gem.asked ? '–' : this.gemRun()?.state === 'busy' ? '…' : '?';
    return this.loading() ? '…' : '?';
  }

  protected remnantX(): number {
    const s = this.scan();
    return s ? frac((s.left ?? 0) + REMNANT_PRICE_X * s.imgH, s.imgW) * 100 : 0;
  }

  protected moreKey(): string {
    return this.moreRows() === 1 ? 'rscan.more.one' : 'rscan.more';
  }

  protected range(c: WellChoice): string {
    const loc = this.i18n.locale();
    return c.info.min.toLocaleString(loc) + '–' + c.info.max.toLocaleString(loc);
  }

  protected value(c: WellChoice): string {
    return c.info.value.toLocaleString(this.i18n.locale());
  }
}
