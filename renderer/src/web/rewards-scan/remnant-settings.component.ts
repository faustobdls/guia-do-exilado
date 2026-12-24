import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { ConfigService } from '../background/config.service';
import { TPipe } from '../i18n/i18n';
import { HotkeyFieldComponent } from '../ui/hotkey-field.component';
import { firstFreeKey } from './remnant-key';

// Settings › Rune rewards: prices over the game's own list, off until the player turns them on.
@Component({
  selector: 'app-remnant-settings',
  imports: [TPipe, HotkeyFieldComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { style: 'display: contents' },
  templateUrl: './remnant-settings.component.html',
  styleUrl: '../settings/settings-sections.scss',
})
export class RemnantSettingsComponent {
  private cfg = inject(ConfigService);

  protected on(): boolean {
    return this.cfg.config().rewardsScan.remnant;
  }

  // Without a key nothing would happen in the game, so the first free one comes with it.
  protected setOn(ev: Event): void {
    const remnant = (ev.target as HTMLInputElement).checked;
    const hotkeys = this.cfg.config().hotkeys;
    if (remnant && !hotkeys.rewardsScan) this.cfg.patch('hotkeys', { rewardsScan: firstFreeKey(hotkeys) });
    this.cfg.patch('rewardsScan', { remnant });
  }
}
