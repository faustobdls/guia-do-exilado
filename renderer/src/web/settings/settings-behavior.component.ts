import { ChangeDetectionStrategy, Component, computed, inject } from '@angular/core';
import { bridge } from '../background/bridge';
import { ConfigService } from '../background/config.service';
import { TPipe } from '../i18n/i18n';
import { SettingsState } from './settings.state';
import { SessionSettingsComponent } from '../map-check/session-settings.component';

@Component({
  selector: 'app-settings-behavior',
  imports: [TPipe, SessionSettingsComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { style: 'display: contents' },
  templateUrl: './settings-behavior.component.html',
  styleUrl: './settings-sections.scss',
})
export class SettingsBehaviorComponent {
  protected readonly state = inject(SettingsState);
  private readonly cfg = inject(ConfigService);

  protected readonly escHold = computed(() => this.state.c().window.escHoldMs ?? 500);

  protected setEscHold(v: string): void {
    const n = Math.round(Number(v) / 50) * 50;
    if (Number.isFinite(n)) this.cfg.patch('window', { escHoldMs: Math.max(150, Math.min(1500, n)) });
  }

  protected openItemLog(): void {
    void bridge.files.openItemLog();
  }
}
