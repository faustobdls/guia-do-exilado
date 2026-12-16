import { ChangeDetectionStrategy, Component, computed, inject, input, signal } from '@angular/core';
import type { FollowBuild, FollowStage } from '../../../../../../ipc/models';
import { bridge } from '../../../background/bridge';
import { I18n, TPipe } from '../../../i18n/i18n';
import { IconComponent } from '../../../ui/icon.component';
import { MoneyComponent } from './money.component';
import { StageValueService } from './stage-value.service';
import { ENOUGH_SELLERS, type ValueRow } from './stage-value';

const labelOf = (slot: string): string => (slot === 'gem' ? 'eco.kind.LineageSupportGems' : `follow.slot.${slot.replace(/\d+$/, '')}`);

// "Estimar valor": nothing is searched until the player clicks.
@Component({
  selector: 'app-follow-value',
  imports: [TPipe, IconComponent, MoneyComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './follow-value.component.html',
  styleUrl: './follow-value.component.scss',
})
export class FollowValueComponent {
  protected readonly value = inject(StageValueService);
  private readonly i18n = inject(I18n);
  readonly build = input.required<FollowBuild>();
  readonly stage = input.required<FollowStage>();
  readonly title = input('');
  protected readonly open = signal(true);

  private readonly key = computed(() => this.value.key(this.build(), this.stage()));
  protected readonly estimate = computed(() => this.value.of(this.key()));
  private readonly total = computed(() => {
    const e = this.estimate();
    return e ? this.value.total(e) : { div: 0, missing: 0 };
  });
  protected readonly hasTotal = computed(() => !!this.estimate()?.rows.some((r) => r.status === 'ok' || r.status === 'common'));
  protected readonly totalParts = computed(() => {
    const e = this.estimate();
    return e ? this.value.money(this.total().div, e.rates) : [];
  });
  // Items without a price: the total is a floor.
  protected readonly partial = computed(() => !this.estimate()?.running && this.total().missing > 0);

  protected readonly status = computed(() => {
    const e = this.estimate();
    if (!e) return '';
    const left = e.rows.filter((r) => r.status === 'pending').length;
    if (e.waiting) return this.i18n.t('follow.value.waiting', { s: e.waiting, n: e.rows.length - left, total: e.rows.length });
    if (e.running) return e.rows.length ? this.i18n.t('follow.value.progress', { n: e.rows.length - left, total: e.rows.length }) : this.i18n.t('follow.value.loading');
    if (e.error) return e.error;
    const missing = this.total().missing;
    const parts = [e.league];
    if (e.stopped) parts.push(this.i18n.t('follow.value.stopped'));
    if (missing) parts.push(this.i18n.t(missing === 1 ? 'follow.value.missing.one' : 'follow.value.missing', { n: missing }));
    parts.push(new Date(e.at).toLocaleTimeString(this.i18n.locale(), { hour: '2-digit', minute: '2-digit' }));
    return parts.join(' · ');
  });

  // Dearest first once it is done; while it runs each item keeps its place.
  protected readonly rows = computed(() => {
    const e = this.estimate();
    if (!e) return [];
    const list = e.running ? e.rows : [...e.rows].sort((a, b) => b.div - a.div);
    return list.map((r) => ({ ...r, label: labelOf(r.slot), parts: this.value.money(r.div, e.rates), how: this.how(r) }));
  });

  private how(r: ValueRow): string {
    if (r.status !== 'ok') return '';
    if (r.source === 'ninja') return 'poe.ninja';
    const text = r.mods && r.asked ? this.i18n.t('follow.value.mods', { n: r.asked, total: r.mods }) : this.i18n.t('follow.value.trade');
    return (r.sellers ?? 0) < ENOUGH_SELLERS ? `${text} · ${this.i18n.t('follow.value.few')}` : text;
  }

  protected start(): void {
    void this.value.estimate(this.key(), this.stage());
  }

  protected openCheck(): void {
    bridge.price.openCheck();
  }

  protected site(url: string): void {
    void bridge.files.openExternal(url);
  }
}
