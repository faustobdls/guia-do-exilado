import { ChangeDetectionStrategy, Component, DestroyRef, ElementRef, afterRenderEffect, computed, effect, inject, input, signal, untracked, viewChild } from '@angular/core';
import type { FollowTree } from '../../../../../ipc/models';
import { bridge, type Pob2Tree, type Pob2TreeNode } from '../../background/bridge';
import { PobService } from '../../background/pob.service';
import { I18n, TPipe } from '../../i18n/i18n';
import { IconComponent } from '../../ui/icon.component';
import { demoTree } from '../../passive-tree/tree-demo';
import { ascendancyOf } from '../../passive-tree/tree-diff';
import { ascendancyInNodes, ascendancyStartOf } from '../../passive-tree/tree-scene';
import { nodeAt, paintStageTree, stagePoints, type TreeFrame, type TreeView } from './follow-tree-paint';

type TreeState = { kind: 'loading' } | { kind: 'ready'; tree: Pob2Tree } | { kind: 'none' };

const DEMO_VERSION = 'demo';
const ATTRS = ['str', 'dex', 'int'] as const;

interface NodeTip {
  id: number;
  box: 'main' | 'asc';
  // Mouse position in the box; flip = show the tip to the left of it.
  x: number;
  y: number;
  flip: boolean;
  v: 'up' | 'mid' | 'down';
  name: string;
  kind: string;
  stats: string[];
  pick: string;
  state: string;
  stateText: string;
}

@Component({
  selector: 'app-follow-tree',
  imports: [TPipe, IconComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="bx-h">
      <h3>{{ 'follow.tree.title' | t: { stage: title() } }}</h3>
      <span>{{ (total() === 1 ? 'follow.tree.total.one' : 'follow.tree.total') | t: { n: total() } }}</span>
    </div>
    @if (state().kind === 'ready') {
      <div
        class="canvas"
        #box
        [class.grab]="!!view()"
        [class.dragging]="dragging()"
        (wheel)="onWheel($event)"
        (pointerdown)="onDown($event)"
        (pointermove)="onMove($event)"
        (pointerup)="onUp($event)"
        (pointercancel)="onUp($event)"
        (pointerleave)="tip.set(null)"
        (dblclick)="onDouble($event)"
      >
        <canvas #cv [attr.aria-label]="'follow.tree.title' | t: { stage: title() }" role="img"></canvas>
        @if (tip(); as tp) {
          @if (tp.box === 'main') {
            <div class="tip" role="tooltip" [style.left.px]="tp.x" [style.top.px]="tp.y" [class.left]="tp.flip" [class.down]="tp.v === 'down'" [class.up]="tp.v === 'up'">
              <b class="tn">{{ tp.name }}</b>
              <span class="tk">{{ tp.kind }}</span>
              @for (l of tp.stats; track $index) {
                <span class="ts">{{ l }}</span>
              }
              @if (tp.pick) {
                <span class="tp">{{ tp.pick }}</span>
              }
              <span class="tst" [class]="'tst ' + tp.state">{{ tp.stateText }}</span>
            </div>
          }
        }
        <div class="zoom">
          <button type="button" (click)="zoomBy(ZOOM_STEP)" [title]="'follow.tree.zoomIn' | t" [attr.aria-label]="'follow.tree.zoomIn' | t">
            <app-icon name="plus" [size]="14" />
          </button>
          <button type="button" (click)="zoomBy(1 / ZOOM_STEP)" [title]="'follow.tree.zoomOut' | t" [attr.aria-label]="'follow.tree.zoomOut' | t">
            <app-icon name="minus" [size]="14" />
          </button>
          <button type="button" class="fit" [disabled]="!view()" (click)="fit()" [title]="'follow.tree.fit' | t">{{ 'follow.tree.fitShort' | t }}</button>
          <button type="button" [class.on]="full()" (click)="toggleFull()" [title]="(full() ? 'follow.tree.fullOff' : 'follow.tree.full') | t" [attr.aria-label]="(full() ? 'follow.tree.fullOff' : 'follow.tree.full') | t" [attr.aria-pressed]="full()">
            <app-icon [name]="full() ? 'minimize' : 'maximize'" [size]="14" />
          </button>
        </div>
      </div>
      @if (ascName()) {
        <div class="asc">
          <div class="asc-h">
            <span>{{ 'follow.tree.ascTitle' | t: { name: ascName() } }}</span>
            <span class="muted">{{ (asc() === 1 ? 'follow.tree.ascPts.one' : 'follow.tree.ascPts') | t: { n: asc() } }}@if (prevTree() && ascAdded()) { · <b class="fresh">+{{ ascAdded() }}</b>}</span>
          </div>
          <div class="asc-canvas" #abox (pointermove)="onAscMove($event)" (pointerleave)="tip.set(null)">
            <canvas #acv [attr.aria-label]="'follow.tree.ascTitle' | t: { name: ascName() }" role="img"></canvas>
            @if (tip(); as tp) {
          @if (tp.box === 'asc') {
            <div class="tip" role="tooltip" [style.left.px]="tp.x" [style.top.px]="tp.y" [class.left]="tp.flip" [class.down]="tp.v === 'down'" [class.up]="tp.v === 'up'">
              <b class="tn">{{ tp.name }}</b>
              <span class="tk">{{ tp.kind }}</span>
              @for (l of tp.stats; track $index) {
                <span class="ts">{{ l }}</span>
              }
              @if (tp.pick) {
                <span class="tp">{{ tp.pick }}</span>
              }
              <span class="tst" [class]="'tst ' + tp.state">{{ tp.stateText }}</span>
            </div>
          }
        }
          </div>
        </div>
      }
    }
    <div class="stats">
      @if (prevTree()) {
        <span class="big"><b>+{{ added() }}</b> {{ (added() === 1 ? 'follow.tree.added.one' : 'follow.tree.added') | t }}</span>
      } @else {
        <span class="big"><b>{{ total() }}</b> {{ (total() === 1 ? 'follow.tree.points.one' : 'follow.tree.points') | t }}</span>
      }
      @if (asc() && !ascName()) {
        <span class="muted">{{ (asc() === 1 ? 'follow.tree.asc.one' : 'follow.tree.asc') | t: { n: asc() } }}</span>
      }
      @if (attrLine()) {
        <span class="muted">{{ 'follow.tree.attrs' | t: { list: attrLine() } }}</span>
      }
      @if (state().kind === 'ready') {
        <span class="legend">
          <i class="dot kept"></i>{{ 'follow.tree.kept' | t }} <i class="dot new"></i>{{ 'follow.tree.new' | t }}
          @if (set1().size) {
            <i class="dot set1"></i>{{ 'follow.tree.set1' | t }}
          }
          @if (set2().size) {
            <i class="dot set2"></i>{{ 'follow.tree.set2' | t }}
          }
          @if (set3().size) {
            <i class="dot set3"></i>{{ 'follow.tree.set3' | t }}
          }
        </span>
      }
    </div>
    @if (state().kind === 'loading') {
      <p class="hint">{{ 'follow.tree.loading' | t }}</p>
    } @else if (state().kind === 'none') {
      <p class="hint">{{ 'follow.tree.noPob' | t }}</p>
    }
  `,
  styleUrls: ['./follow-box.scss', './follow-tree.component.scss'],
  host: { '[class.full]': 'full()', '(document:keydown.escape)': 'closeFull($event)' },
})
export class FollowTreeComponent {
  private readonly pob = inject(PobService);
  private readonly i18n = inject(I18n);
  readonly tree = input.required<FollowTree>();
  readonly prevTree = input<FollowTree | null>(null);
  readonly title = input('');

  private readonly box = viewChild<ElementRef<HTMLElement>>('box');
  private readonly cv = viewChild<ElementRef<HTMLCanvasElement>>('cv');
  private readonly abox = viewChild<ElementRef<HTMLElement>>('abox');
  private readonly acv = viewChild<ElementRef<HTMLCanvasElement>>('acv');
  private readonly width = signal(0);
  protected readonly ZOOM_STEP = 1.25;
  // null = fit the stage's points; once zoomed, the same view stays when the stage changes.
  protected readonly view = signal<TreeView | null>(null);
  protected readonly dragging = signal(false);
  private frame: TreeFrame | null = null;
  private aframe: TreeFrame | null = null;
  protected readonly tip = signal<NodeTip | null>(null);
  // The tree over the whole window, to look at it bigger.
  protected readonly full = signal(false);
  private drag: { id: number; x: number; y: number } | null = null;
  protected readonly state = signal<TreeState>({ kind: 'loading' });
  private static readonly cache = new Map<string, Promise<Pob2Tree | null>>();

  private readonly nodes = computed(() => new Set(this.tree().nodes));
  private readonly before = computed(() => new Set(this.prevTree()?.nodes ?? []));
  protected readonly set1 = computed(() => new Set(this.tree().set1 ?? []));
  protected readonly set2 = computed(() => new Set(this.tree().set2 ?? []));
  protected readonly set3 = computed(() => new Set(this.tree().set3 ?? []));
  private readonly loaded = computed(() => {
    const s = this.state();
    return s.kind === 'ready' ? s.tree : null;
  });
  // With the tree file the class start and ascendancy points are left out of the count.
  private readonly points = computed(() => {
    const t = this.loaded();
    return t ? stagePoints(t, this.nodes()) : { main: this.nodes().size, ascendancy: 0 };
  });
  protected readonly total = computed(() => this.points().main);
  protected readonly asc = computed(() => this.points().ascendancy);
  protected readonly added = computed(() => {
    const t = this.loaded();
    const fresh = new Set([...this.nodes()].filter((id) => !this.before().has(id)));
    return t ? stagePoints(t, fresh).main : fresh.size;
  });

  // The ascendancy the points are in (the class's one when none is taken yet).
  private readonly ascId = computed(() => {
    const t = this.loaded();
    if (!t) return null;
    const tr = this.tree();
    const fromClass = ascendancyOf(t.classes, tr.classId ?? 0, tr.ascendClassId ?? 0);
    return ascendancyInNodes(t, tr.nodes, fromClass);
  });
  protected readonly ascName = computed(() => {
    const id = this.ascId();
    if (!id) return '';
    return this.loaded()?.classes.flatMap((c) => c.ascendancies).find((a) => a.id === id)?.name ?? id;
  });
  protected readonly ascAdded = computed(() => {
    const t = this.loaded();
    const fresh = new Set([...this.nodes()].filter((id) => !this.before().has(id)));
    return t ? stagePoints(t, fresh).ascendancy : 0;
  });
  // Letter of the attribute picked on each "+5 to any Attribute" point.
  private readonly attrs = computed(() => {
    const tr = this.tree();
    const out = new Map<number, string>();
    for (const k of ATTRS) for (const id of tr[k] ?? []) out.set(id, this.i18n.t(`follow.tree.attr.${k}.short`));
    return out;
  });
  protected readonly attrLine = computed(() => {
    const tr = this.tree();
    return ATTRS.filter((k) => tr[k]?.length)
      .map((k) => `${tr[k]!.length} ${this.i18n.t(`follow.tree.attr.${k}`)}`)
      .join(' · ');
  });

  // Another stage hands a new tree object with the same version: no reload (no loading flash).
  private readonly version = computed(() => this.tree().version);

  constructor() {
    effect(() => {
      const version = this.version();
      untracked(() => void this.load(version));
    });
    const ro = new ResizeObserver((e) => this.width.set(Math.round(e[0]?.contentRect.width ?? 0)));
    inject(DestroyRef).onDestroy(() => ro.disconnect());
    afterRenderEffect(() => {
      const box = this.box()?.nativeElement;
      const cv = this.cv()?.nativeElement;
      const tree = this.loaded();
      if (!box || !cv || !tree) return;
      ro.disconnect();
      ro.observe(box);
      const w = this.width() || box.clientWidth;
      const t = this.tree();
      const cls = tree.classes.find((c) => c.id === t.classId);
      this.frame = paintStageTree(cv, w, box.clientHeight, { tree, nodes: this.nodes(), before: this.before(), startNode: cls?.startNode ?? null, set1: this.set1(), set2: this.set2(), set3: this.set3(), attrs: this.attrs() }, this.view());
      const abox = this.abox()?.nativeElement;
      const acv = this.acv()?.nativeElement;
      const asc = this.ascId();
      if (abox && acv && asc) {
        ro.observe(abox);
        this.aframe = paintStageTree(acv, abox.clientWidth, abox.clientHeight, { tree, nodes: this.nodes(), before: this.before(), startNode: ascendancyStartOf(tree, asc), ascendancy: asc });
      }
    });
  }

  protected toggleFull(): void {
    this.tip.set(null);
    this.full.update((v) => !v);
  }

  // Esc leaves the big view first (and only that).
  protected closeFull(e: Event): void {
    if (!this.full()) return;
    e.preventDefault();
    e.stopPropagation();
    this.full.set(false);
  }

  protected onDouble(e: MouseEvent): void {
    if (!(e.target as HTMLElement).closest('.zoom')) this.fit();
  }

  protected fit(): void {
    this.view.set(null);
  }

  // The view now (also between a change and the next paint).
  private current(f: TreeFrame): TreeView {
    return this.view() ?? { scale: f.scale, cx: f.cx, cy: f.cy };
  }

  // Zooms around a point of the box (the mouse), or its centre for the buttons.
  protected zoomBy(factor: number, at?: { x: number; y: number }): void {
    const f = this.frame;
    const box = this.box()?.nativeElement;
    if (!f || !box) return;
    const cur = this.current(f);
    const scale = Math.min(f.maxScale, Math.max(f.minScale, cur.scale * factor));
    if (scale === cur.scale) return;
    const w = box.clientWidth;
    const h = box.clientHeight;
    const mx = (at?.x ?? w / 2) - w / 2;
    const my = (at?.y ?? h / 2) - h / 2;
    // The tree point under the mouse stays under it.
    const px = cur.cx + mx / (f.base * cur.scale);
    const py = cur.cy + my / (f.base * cur.scale);
    const unit = f.base * scale;
    this.view.set({ scale, cx: px - mx / unit, cy: py - my / unit });
  }

  protected onWheel(e: WheelEvent): void {
    e.preventDefault();
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
    this.zoomBy(e.deltaY < 0 ? this.ZOOM_STEP : 1 / this.ZOOM_STEP, { x: e.clientX - r.left, y: e.clientY - r.top });
  }

  protected onDown(e: PointerEvent): void {
    if (e.button !== 0 || (e.target as HTMLElement).closest('.zoom')) return;
    this.drag = { id: e.pointerId, x: e.clientX, y: e.clientY };
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
  }

  protected onMove(e: PointerEvent): void {
    const d = this.drag;
    const f = this.frame;
    if (!d || d.id !== e.pointerId) {
      this.hover(e, 'main');
      return;
    }
    if (!f) return;
    this.tip.set(null);
    const dx = e.clientX - d.x;
    const dy = e.clientY - d.y;
    if (!this.dragging() && Math.hypot(dx, dy) < 3) return;
    this.dragging.set(true);
    this.drag = { ...d, x: e.clientX, y: e.clientY };
    const cur = this.current(f);
    const unit = f.base * cur.scale;
    this.view.set({ scale: cur.scale, cx: cur.cx - dx / unit, cy: cur.cy - dy / unit });
  }

  protected onAscMove(e: PointerEvent): void {
    this.hover(e, 'asc');
  }

  // The tooltip of the point under the mouse, or none.
  private hover(e: PointerEvent, box: 'main' | 'asc'): void {
    const tree = this.loaded();
    const f = box === 'main' ? this.frame : this.aframe;
    const el = e.currentTarget as HTMLElement;
    if (!tree || !f || (e.target as HTMLElement).closest('.zoom, .tip')) return this.tip.set(null);
    const r = el.getBoundingClientRect();
    const x = e.clientX - r.left;
    const y = e.clientY - r.top;
    const n = nodeAt(tree, f, el.clientWidth, el.clientHeight, x, y, box === 'asc' ? this.ascId() : null) as Pob2TreeNode | null;
    if (!n || n.classesStart?.length || n.ascendancyStart) return this.tip.set(null);
    if (this.tip()?.id === n.id && this.tip()?.box === box) return;
    // Near the top it opens downwards, near the bottom upwards: the box cuts what goes past it.
    const h = el.clientHeight;
    const v = y < h / 3 ? 'down' : y > (h * 2) / 3 ? 'up' : 'mid';
    this.tip.set({ box, x, y, flip: x > el.clientWidth / 2, v, ...this.describe(n) });
  }

  private describe(n: Pob2TreeNode): Omit<NodeTip, 'box' | 'x' | 'y' | 'flip' | 'v'> {
    const t = (k: string) => this.i18n.t(k);
    const kind = n.keystone ? 'keystone' : n.notable ? 'notable' : n.jewel ? 'jewel' : n.attribute ? 'attribute' : 'normal';
    const tr = this.tree();
    const pick = ATTRS.find((k) => tr[k]?.includes(n.id));
    const taken = this.nodes().has(n.id);
    const set = taken ? ([1, 2, 3] as const).find((k) => tr[`set${k}`]?.includes(n.id)) : undefined;
    // Without a stage before, every point taken is just taken.
    const state = !taken ? 'off' : set ? `set${set}` : !this.prevTree() ? 'taken' : this.before().has(n.id) ? 'kept' : 'new';
    const stateText = set ? t(`follow.tree.set${set}`) : t(`follow.tree.tip.${state}`);
    return {
      id: n.id,
      name: n.name || t('follow.tree.tip.' + kind),
      kind: t(`follow.tree.tip.${n.ascendancy ? 'asc' : kind}`),
      stats: n.stats ?? [],
      pick: pick ? this.i18n.t('follow.tree.tip.pick', { attr: t(`follow.tree.attr.${pick}`) }) : '',
      state,
      stateText,
    };
  }

  protected onUp(e: PointerEvent): void {
    if (this.drag?.id !== e.pointerId) return;
    this.drag = null;
    this.dragging.set(false);
  }

  private async load(version: string): Promise<void> {
    this.state.set({ kind: 'loading' });
    const key = version || 'latest';
    let job = FollowTreeComponent.cache.get(key);
    if (!job) {
      // The browser test has no Path of Building: the sample build uses the sample tree.
      job =
        !bridge.isElectron && version === DEMO_VERSION
          ? Promise.resolve(demoTree())
          : this.pob.pob2Tree(version || undefined).then((r) => (r.ok ? r.data : null), () => null);
      FollowTreeComponent.cache.set(key, job);
    }
    const tree = await job;
    if (!tree) FollowTreeComponent.cache.delete(key);
    if (this.tree().version !== version) return;
    this.state.set(tree ? { kind: 'ready', tree } : { kind: 'none' });
  }
}
