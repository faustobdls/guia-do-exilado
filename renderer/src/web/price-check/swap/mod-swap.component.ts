import { ChangeDetectionStrategy, Component, computed, effect, inject, signal } from '@angular/core';
import { TPipe } from '../../i18n/i18n';
import { lineText } from '../filters/util';
import { GameTextService } from '../game-text.service';
import { startTyping, stopTyping } from '../text-focus';
import { PriceService } from '../trade/price.service';
import type { Side, SwapOption, SwapPick, SwapSlot, SwapTier } from './mod-swap';
import { ModSwapState } from './mod-swap.state';

// The tiers below these are never worth paying for.
const SHOWN_TIERS = 5;

@Component({
  selector: 'app-mod-swap',
  imports: [TPipe],
  providers: [ModSwapState],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './mod-swap.component.html',
  styleUrls: ['../shared.scss', './mod-swap.component.scss'],
})
export class ModSwapComponent {
  protected readonly swap = inject(ModSwapState);
  protected readonly svc = inject(PriceService);
  private readonly game = inject(GameTextService);

  protected readonly query = signal('');
  protected readonly sides: Side[] = ['prefix', 'suffix'];
  protected readonly editText = startTyping;
  protected readonly doneText = stopTyping;

  protected readonly rows = computed(() => {
    const words = this.query().trim().toLowerCase().split(/\s+/).filter(Boolean);
    return this.swap.options().filter((o) => {
      const text = `${o.tiers[0].en} ${o.tiers[0].pt}`.toLowerCase();
      return words.every((w) => text.includes(w));
    });
  });

  constructor() {
    effect(() => {
      this.swap.editing();
      this.query.set('');
    });
  }

  protected slotsOf(side: Side): SwapSlot[] {
    return this.swap.slots().filter((s) => s.side === side);
  }

  protected modText(s: SwapSlot): string {
    return s.mod ? s.mod.lines.map((l) => this.game.stat(lineText(l))).join(' / ') : '';
  }

  protected tierText(t: SwapTier): string {
    return (this.game.pt() ? t.pt : t.en).replace(/\s*\n\s*/g, ' / ');
  }

  protected tiersOf(o: SwapOption): SwapTier[] {
    return o.tiers.slice(0, SHOWN_TIERS);
  }

  protected picked(s: SwapSlot): readonly SwapPick[] {
    return this.swap.picks().get(s.index) ?? [];
  }

  protected pickOf(s: SwapSlot, o: SwapOption): SwapPick | undefined {
    return this.picked(s).find((p) => p.option.id === o.id);
  }

  protected edit(s: SwapSlot): void {
    this.swap.editing.update((i) => (i === s.index ? null : s.index));
  }
}
