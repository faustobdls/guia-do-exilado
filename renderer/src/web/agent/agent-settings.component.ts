import { ChangeDetectionStrategy, Component, computed, inject } from '@angular/core';
import { RouterLink } from '@angular/router';
import { ConfigService } from '../background/config.service';
import type { AgentProviderId } from '../background/models';
import { I18n, TPipe } from '../i18n/i18n';
import { IconComponent } from '../ui/icon.component';
import { SelectComponent, type SelectOption } from '../ui/select.component';
import { AGENT_PROVIDERS, AgentService } from './agent.service';

const ACCOUNT = /^[^\s#/\\?%]{2,60}[#-]\d{3,6}$/;

@Component({
  selector: 'app-agent-settings',
  imports: [TPipe, RouterLink, IconComponent, SelectComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { style: 'display: contents' },
  templateUrl: './agent-settings.component.html',
  styleUrl: '../settings/settings-sections.scss',
})
export class AgentSettingsComponent {
  private readonly cfg = inject(ConfigService);
  private readonly i18n = inject(I18n);
  protected readonly agent = inject(AgentService);

  protected readonly options = computed<SelectOption[]>(() => AGENT_PROVIDERS.map((p) => ({ value: p, label: this.i18n.t('agent.provider.' + p) })));
  protected readonly badAccount = computed(() => !!this.agent.config().account && !ACCOUNT.test(this.agent.config().account));

  protected checked(ev: Event): boolean {
    return (ev.target as HTMLInputElement).checked;
  }

  protected pick(id: string): void {
    void this.agent.pick(id as AgentProviderId);
  }

  // The account of the price check is the same one, when it is written in full.
  protected setSync(sync: boolean): void {
    const saved = this.cfg.config().price.accountName?.trim() ?? '';
    const account = this.agent.config().account || (ACCOUNT.test(saved) ? saved : '');
    void this.agent.patch({ sync, account });
  }

  protected setAccount(ev: Event): void {
    void this.agent.patch({ account: (ev.target as HTMLInputElement).value.trim() });
  }
}
