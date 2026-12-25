import { ChangeDetectionStrategy, Component, ElementRef, computed, effect, inject, signal, untracked, viewChild } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { bridge } from '../background/bridge';
import { ConfigService } from '../background/config.service';
import { I18n, TPipe } from '../i18n/i18n';
import { CharacterService } from '../my-character/character.service';
import { BusyDirective } from '../ui/busy.directive';
import { IconComponent } from '../ui/icon.component';
import { CharacterPickerComponent } from './character-picker.component';
import { pictureUrl } from './picture-file';
import { AGENT_PROVIDERS, AgentService, MAX_PICTURES, boldParts } from './agent.service';

// Official pages to get each program.
const INSTALL_URL = {
  codex: 'https://developers.openai.com/codex/cli',
  antigravity: 'https://antigravity.google/docs/cli',
  claude: 'https://code.claude.com/docs/en/setup',
} as const;
const STARTERS = ['agent.start.gear', 'agent.start.item', 'agent.start.budget', 'agent.start.build'] as const;

@Component({
  selector: 'app-agent',
  imports: [TPipe, FormsModule, RouterLink, IconComponent, BusyDirective, CharacterPickerComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { '(window:focus)': 'onFocus()' },
  templateUrl: './agent.component.html',
  styleUrl: './agent.component.scss',
})
export class AgentComponent {
  protected readonly agent = inject(AgentService);
  protected readonly character = inject(CharacterService);
  private readonly i18n = inject(I18n);
  private readonly cfg = inject(ConfigService);
  private readonly list = viewChild<ElementRef<HTMLElement>>('list');
  private readonly field = viewChild<ElementRef<HTMLTextAreaElement>>('field');

  protected readonly providers = AGENT_PROVIDERS;
  protected readonly starters = STARTERS;
  protected readonly boldParts = boldParts;
  protected readonly draft = signal('');
  protected readonly provider = computed(() => this.agent.config().provider);
  protected readonly ready = computed(() => !!this.agent.state()?.chat && this.agent.state()!.signedIn);

  constructor() {
    effect(() => {
      if (this.cfg.loaded() && this.agent.enabled()) untracked(() => void this.agent.refresh());
    });
    // Follows the answer while the player is at the end of the conversation.
    effect(() => {
      this.agent.messages();
      const el = this.list()?.nativeElement;
      if (el && el.scrollHeight - el.scrollTop - el.clientHeight < 160) requestAnimationFrame(() => (el.scrollTop = el.scrollHeight));
    });
  }

  protected toolNames(ids: readonly string[]): string {
    return ids
      .map((id) => {
        const text = this.i18n.t('agent.tool.' + id);
        return text === 'agent.tool.' + id ? id : text;
      })
      .join(', ');
  }

  // Back from the installer or from another window: what changed there shows by itself.
  protected onFocus(): void {
    if (this.agent.enabled() && !this.ready() && !this.agent.checking() && !this.agent.signingIn()) void this.agent.refresh();
  }

  protected openPage(): void {
    void bridge.files.openExternal(INSTALL_URL[this.provider()]);
  }

  protected start(key: string): void {
    this.draft.set(this.i18n.t(key + '.text'));
    this.field()?.nativeElement.focus();
  }

  protected key(ev: KeyboardEvent): void {
    if (ev.key !== 'Enter' || ev.shiftKey || ev.isComposing) return;
    ev.preventDefault();
    this.send();
  }

  protected readonly full = computed(() => this.agent.pictures().length >= MAX_PICTURES);
  protected readonly canSend = computed(() => (!!this.draft().trim() || !!this.agent.pictures().length) && !this.agent.shooting());

  protected paste(ev: ClipboardEvent): void {
    const files = [...(ev.clipboardData?.files ?? [])].filter((f) => f.type.startsWith('image/'));
    if (!files.length) return;
    ev.preventDefault();
    void this.attach(files);
  }

  protected drop(ev: DragEvent): void {
    ev.preventDefault();
    void this.attach([...(ev.dataTransfer?.files ?? [])]);
  }

  protected chosen(ev: Event): void {
    const input = ev.target as HTMLInputElement;
    void this.attach([...(input.files ?? [])]);
    // The same file can be picked again.
    input.value = '';
  }

  private async attach(files: readonly File[]): Promise<void> {
    this.agent.error.set('');
    for (const f of files) await pictureUrl(f).then((url) => this.agent.addPicture(url), () => this.agent.error.set('bad-image'));
  }

  protected characterReady(name: string): void {
    void this.agent.picked(this.i18n.t(name ? 'agent.pick.ready' : 'agent.pick.readyCode', { name }));
  }

  protected send(): void {
    if (!this.canSend() || this.agent.answering()) return;
    void this.agent.send(this.draft().trim() || this.i18n.t('agent.picture.only'));
    this.draft.set('');
  }
}
