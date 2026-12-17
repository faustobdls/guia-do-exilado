import { ChangeDetectionStrategy, Component, ElementRef, afterRenderEffect, computed, inject, input, signal, viewChild } from '@angular/core';
import type { FollowItem, FollowStage } from '../../../../../ipc/models';
import { NgTemplateOutlet } from '@angular/common';
import { TPipe } from '../../i18n/i18n';
import { IconComponent } from '../../ui/icon.component';
import { FollowArtService } from './follow-art.service';
import { FollowItemTips, followRarity } from './follow-item-tip.service';
import { ItemBoxComponent } from '../../price-check/trade/item-box.component';

interface SlotView {
  slot: string;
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
}

interface EmptySlot {
  slot: string;
  area: string;
  label: string;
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

const AREA: Record<string, string> = {
  weapon: 'wpn',
  offhand: 'off',
  helmet: 'helm',
  body: 'body',
  gloves: 'glv',
  boots: 'boot',
  amulet: 'amu',
  ring1: 'rg1',
  ring2: 'rg2',
  belt: 'belt',
};

const SLOT_ICON: Record<string, string> = {
  weapon: 'swords',
  offhand: 'shield',
  helmet: 'helmet',
  body: 'armour',
  gloves: 'glove',
  boots: 'boot',
  amulet: 'amuletIc',
  ring1: 'ringIc',
  ring2: 'ringIc',
  ring3: 'ringIc',
  belt: 'belt',
  flask: 'drop',
  charm: 'diamond',
};

// Checked in order: "Crossbow" before "Bow", "Quarterstaff" before "Staff".
const BASE_ICON: readonly [RegExp, string][] = [
  [/crossbow/i, 'crossbow'],
  [/bow/i, 'bow'],
  [/quarterstaff/i, 'qstaff'],
  [/staff/i, 'staff'],
  [/quiver/i, 'quiver'],
  [/wand/i, 'wand'],
  [/sceptre/i, 'sceptre'],
  [/spear/i, 'spear'],
  [/flail/i, 'flail'],
  [/mace|hammer|maul/i, 'mace'],
  [/axe|cleaver/i, 'axe'],
  [/claw/i, 'claw'],
  [/dagger|knife/i, 'dagger'],
  [/focus/i, 'focus'],
  [/buckler/i, 'buckler'],
  [/talisman/i, 'talisman'],
];

// Flasks and charms always show their places, empty or not: life and mana flask, then up to six charms.
const CHARM_SLOTS = 6;
const BELT_ROW: readonly { slot: string; label: string }[] = [
  { slot: 'flask1', label: 'follow.slot.flaskLife' },
  { slot: 'flask2', label: 'follow.slot.flaskMana' },
  ...Array.from({ length: CHARM_SLOTS }, (_, i) => ({ slot: `charm${i + 1}`, label: 'follow.slot.charm' })),
];
// Where a flask goes by its base: life first and mana second, as in the game.
const flaskPlace = (i: FollowItem) => (/mana/i.test(i.base || i.name) ? 'flask2' : /life/i.test(i.base || i.name) ? 'flask1' : '');

// Unnamed items are told apart by their mods when spotting what changed between stages.
const itemKey = (i: FollowItem) => i.name || i.mods.join('|');

const kindOf = (slot: string) => slot.replace(/\d+$/, '').replace(/^ring$/, 'ring1');
// weapon2/offhand2 = weapon set 2, weapon3/offhand3 = weapon set 3 (Duelist); 0 = not a weapon slot.
const weaponSetOf = (slot: string): number => {
  const m = /^(?:weapon|offhand)([23]?)$/.exec(slot);
  return m ? Number(m[1] || 1) : 0;
};
const labelOf = (kind: string) => `follow.slot.${kind.startsWith('ring') ? 'ring' : kind}`;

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
  protected readonly tip = signal<TipView | null>(null);
  // Drawn by the same box as the price check eye.
  protected readonly tipItem = computed(() => {
    // Looked up in the current stage, so a stage change under the mouse never shows the old item.
    const slot = this.tip()?.slot;
    const view = slot ? this.views().find((v) => v.slot === slot) : null;
    return view ? this.tips.tip(view.item) : null;
  });

  private readonly views = computed<SlotView[]>(() => {
    const before = new Map((this.prev()?.items ?? []).map((i) => [i.slot, itemKey(i)]));
    const hasPrev = !!this.prev();
    return this.stage().items.map((item) => {
      const kind = kindOf(item.slot);
      const shown = followRarity(item);
      const set = weaponSetOf(item.slot);
      return {
        slot: item.slot,
        // A weapon of another set has no place on the doll: it shows when its set is picked.
        area: set ? (set === this.weaponSet() ? AREA[kind] : '') : (AREA[item.slot] ?? ''),
        set,
        label: labelOf(kind),
        icon: this.art.itemIcon(item.name, item.base),
        fallback: this.fallbackIcon(item, kind),
        item,
        rarity: shown,
        name: this.tips.name(item),
        isNew: hasPrev && before.get(item.slot) !== itemKey(item),
      };
    });
  });

  // Every equipment slot keeps its place, like the game inventory; missing ones show empty.
  protected readonly doll = computed<DollSlot[]>(() => {
    const byArea = new Map(this.views().filter((v) => v.area).map((v) => [v.area, v]));
    return Object.entries(AREA).map(([slot, area]): DollSlot => {
      const view = byArea.get(area);
      return view ? { empty: false, view } : { empty: true, slot, area, label: labelOf(slot) };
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
    return BELT_ROW.map((b): DollSlot => {
      const view = at.get(b.slot);
      return view ? { empty: false, view } : { empty: true, slot: b.slot, area: '', label: b.label };
    });
  });
  private readonly inBelt = computed(() => new Set(this.belt().flatMap((d) => (d.empty ? [] : [d.view]))));
  protected readonly extras = computed(() => this.views().filter((v) => !v.area && !v.set && !this.inBelt().has(v)));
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

  private fallbackIcon(item: FollowItem, kind: string): string {
    if (kind === 'weapon' || kind === 'offhand') {
      const hit = BASE_ICON.find(([re]) => re.test(item.base) || re.test(item.name));
      if (hit) return hit[1];
    }
    return SLOT_ICON[kind] ?? 'bag';
  }
}
