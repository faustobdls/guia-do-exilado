import { ChangeDetectionStrategy, Component, ElementRef, afterRenderEffect, computed, inject, input, linkedSignal, signal, viewChild } from '@angular/core';
import type { FollowItem, FollowStage } from '../../../../../ipc/models';
import { NgTemplateOutlet } from '@angular/common';
import { TPipe } from '../../i18n/i18n';
import { IconComponent } from '../../ui/icon.component';
import { FollowArtService } from './follow-art.service';
import { FollowItemTips, followRarity } from './follow-item-tip.service';
import { ItemBoxComponent } from '../../price-check/trade/item-box.component';
import { BELT_ROW, changedSlots, DOLL_AREA, LEFT_SLOTS, RIGHT_SLOTS, fallbackIcon, flaskPlace, labelOf, slotKind, weaponSetOf } from './follow-doll-layout';

interface SlotView {
  slot: string;
  // Slot of the doll it takes ('' = weapon of a set not shown).
  place: string;
  area: string;
  // Weapon set of a weapon slot (1-3), 0 for the rest.
  set: number;
  label: string;
  icon: string;
  fallback: string;
  item: FollowItem;
  rarity: string;
  // Game-language name, or "Rare item" and the like when the source gave none.
  name: string;
  isNew: boolean;
  charm: boolean;
}

interface EmptySlot {
  slot: string;
  area: string;
  label: string;
  charm: boolean;
}

interface TipView {
  slot: string;
  left: number;
  top: number;
  // Slot box, to flip the tip to the other side or clamp it once its size is known.
  anchor: { left: number; right: number; top: number };
}

const TIP_GAP = 10;
const SCREEN_MARGIN = 8;

type DollSlot = { empty: false; view: SlotView } | ({ empty: true } & EmptySlot);

@Component({
  selector: 'app-follow-doll',
  imports: [TPipe, IconComponent, NgTemplateOutlet, ItemBoxComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './follow-doll.component.html',
  styleUrls: ['./follow-box.scss', './follow-doll.component.scss'],
})
export class FollowDollComponent {
  private readonly art = inject(FollowArtService);
  private readonly tips = inject(FollowItemTips);
  private readonly tipEl = viewChild<ElementRef<HTMLElement>>('tipEl');
  readonly stage = input.required<FollowStage>();
  readonly prev = input<FollowStage | null>(null);
  readonly title = input('');
  // Weapon set shown in the weapon slots, like the game's swap (kept when the stage changes, if it has it).
  private readonly pickedSet = signal(1);
  protected readonly sets = computed(() => {
    const have = new Set(this.stage().items.map((i) => weaponSetOf(i.slot)).filter((n) => n > 0));
    return have.size > 1 || [...have].some((n) => n > 1) ? [1, 2, 3].filter((n) => n === 1 || have.has(n)) : [];
  });
  protected readonly weaponSet = computed(() => (this.sets().includes(this.pickedSet()) ? this.pickedSet() : 1));
  // Like the game: the item box shows while the mouse (or keyboard focus) is on the slot.
  // A stage without that slot drops it: the removed slot never gets its mouseleave.
  protected readonly tip = linkedSignal<FollowStage, TipView | null>({
    source: this.stage,
    computation: (stage, prev) => (prev?.value && stage.items.some((i) => i.slot === prev.value?.slot) ? prev.value : null),
  });
  // Drawn by the same box as the price check eye.
  protected readonly tipItem = computed(() => {
    // Looked up in the current stage, so a stage change under the mouse never shows the old item.
    const slot = this.tip()?.slot;
    const view = slot ? this.views().find((v) => v.slot === slot) : null;
    return view ? this.tips.tip(view.item) : null;
  });

  private readonly views = computed<SlotView[]>(() => {
    const changed = changedSlots(this.prev(), this.stage());
    return this.stage().items.map((item) => {
      const kind = slotKind(item.slot);
      const set = weaponSetOf(item.slot);
      // A weapon of another set has no place on the doll: it shows when its set is picked.
      const place = !set ? item.slot : set === this.weaponSet() ? kind : '';
      return {
        slot: item.slot,
        place,
        area: DOLL_AREA[place] ?? '',
        set,
        label: labelOf(kind),
        icon: this.art.itemIcon(item),
        fallback: fallbackIcon(item, kind),
        item,
        rarity: followRarity(item),
        name: this.tips.name(item),
        isNew: changed.has(item.slot),
        charm: kind === 'charm',
      };
    });
  });

  // Every equipment slot keeps its place, like the game inventory; missing ones show empty.
  protected readonly doll = computed<DollSlot[]>(() => {
    const bySlot = new Map(this.views().map((v) => [v.place, v]));
    return Object.entries(DOLL_AREA).map(([slot, area]): DollSlot => {
      const view = bySlot.get(slot);
      return view ? { empty: false, view } : { empty: true, slot, area, label: labelOf(slot), charm: false };
    });
  });

  protected readonly belt = computed<DollSlot[]>(() => {
    const at = new Map<string, SlotView>();
    const place = (v: SlotView, wanted: string[]) => {
      const free = wanted.find((s) => BELT_ROW.some((b) => b.slot === s) && !at.has(s));
      if (free) at.set(free, v);
    };
    const flasks = this.views().filter((v) => /^flask\d+$/.test(v.slot));
    // Known kinds first, so a source that numbered them otherwise still shows life then mana.
    for (const v of flasks.filter((f) => flaskPlace(f.item))) place(v, [flaskPlace(v.item), v.slot, 'flask1', 'flask2']);
    for (const v of flasks.filter((f) => !flaskPlace(f.item))) place(v, [v.slot, 'flask1', 'flask2']);
    const charmPlaces = BELT_ROW.map((b) => b.slot).filter((s) => s.startsWith('charm'));
    for (const v of this.views().filter((x) => /^charm\d+$/.test(x.slot))) place(v, [v.slot, ...charmPlaces]);
    const row = BELT_ROW.map((b): DollSlot => {
      const view = at.get(b.slot);
      return view ? { empty: false, view } : { empty: true, slot: b.slot, area: '', label: b.label, charm: b.charm };
    });
    const placed = new Set(at.values());
    const others = this.views().filter((v) => v.place && !v.area && !placed.has(v)).map((view): DollSlot => ({ empty: false, view }));
    return [...row, ...others];
  });

  // Each side in its own order; rank = place in the single list of a narrower panel (gear in the doll order, then flasks and charms).
  private readonly list = computed(() => {
    const order = Object.keys(DOLL_AREA);
    const at = (s: string) => (order.includes(s) ? order.indexOf(s) : order.length);
    const sorted = this.views().filter((v) => v.place).sort((a, b) => at(a.place) - at(b.place));
    return sorted.map((view, rank) => ({ view, rank }));
  });
  private side(slots: readonly string[], others: boolean) {
    const pos = (s: string) => (slots.includes(s) ? slots.indexOf(s) : slots.length);
    return this.list()
      .filter((r) => slots.includes(r.view.place) || (others && !LEFT_SLOTS.includes(r.view.place)))
      .sort((a, b) => pos(a.view.place) - pos(b.view.place) || a.rank - b.rank);
  }
  protected readonly left = computed(() => this.side(LEFT_SLOTS, false));
  protected readonly right = computed(() => this.side(RIGHT_SLOTS, true));
  protected readonly newCount = computed(() => this.views().filter((v) => v.isNew).length);

  constructor() {
    this.art.load();
    // Once the box is drawn its size is known: keep it beside the slot and inside the window.
    afterRenderEffect(() => {
      const t = this.tip();
      const el = this.tipEl()?.nativeElement;
      if (!t || !el) return;
      // Top layer: above every panel of the page, whatever their stacking.
      if (!el.matches(':popover-open')) el.showPopover();
      const { width, height } = el.getBoundingClientRect();
      const roomRight = window.innerWidth - t.anchor.right - TIP_GAP - SCREEN_MARGIN;
      const left = width <= roomRight ? t.anchor.right + TIP_GAP : Math.max(SCREEN_MARGIN, t.anchor.left - TIP_GAP - width);
      const top = Math.max(SCREEN_MARGIN, Math.min(t.anchor.top, window.innerHeight - height - SCREEN_MARGIN));
      if (left !== t.left || top !== t.top) this.tip.set({ ...t, left, top });
    });
  }

  protected showTip(view: SlotView, ev: Event): void {
    const r = (ev.currentTarget as HTMLElement).getBoundingClientRect();
    const anchor = { left: r.left, right: r.right, top: r.top };
    this.tip.set({ slot: view.slot, left: r.right + TIP_GAP, top: r.top, anchor });
  }

  protected pickSet(n: number): void {
    this.hideTip();
    this.pickedSet.set(n);
  }

  protected hideTip(): void {
    this.tip.set(null);
  }
}
