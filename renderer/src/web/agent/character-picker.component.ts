import { ChangeDetectionStrategy, Component, OnInit, computed, inject, input, output, signal } from '@angular/core';
import { bridge, type AgentCharacter, type AgentSyncCode } from '../background/bridge';
import { DataService } from '../background/data.service';
import { LogWatcherService } from '../background/log-watcher.service';
import { PobService } from '../background/pob.service';
import { I18n, TPipe } from '../i18n/i18n';
import { CharacterPasteComponent } from '../my-character/character-paste.component';
import { BusyDirective } from '../ui/busy.directive';
import { IconComponent } from '../ui/icon.component';
import { SelectComponent, type SelectOption } from '../ui/select.component';
import { AgentService } from './agent.service';
import { bestPick, mentioned } from './character-sync';

// In the chat, when the agent needs a character: account, which character, sync. done = its name ('' when it came from a PoB2 code).
@Component({
  selector: 'app-character-picker',
  imports: [TPipe, IconComponent, SelectComponent, BusyDirective, CharacterPasteComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './character-picker.component.html',
  styleUrl: './character-picker.component.scss',
})
export class CharacterPickerComponent implements OnInit {
  private readonly agent = inject(AgentService);
  private readonly pob = inject(PobService);
  private readonly log = inject(LogWatcherService);
  private readonly data = inject(DataService);
  private readonly i18n = inject(I18n);

  readonly wanted = input('');
  // What the player asked, to find the name in it.
  readonly question = input('');
  readonly done = output<string>();

  protected readonly account = signal('');
  protected readonly list = signal<readonly AgentCharacter[]>([]);
  protected readonly chosen = signal('');
  protected readonly busy = signal<'' | 'list' | 'sync'>('');
  protected readonly error = signal<AgentSyncCode | ''>('');
  protected readonly pasting = signal(false);
  // The character asked for is not on the site: said out loud, so nobody syncs another one by mistake.
  protected readonly missing = computed(() => {
    const name = this.wanted() || (mentioned(this.list(), this.question()) ? '' : this.log.character());
    return this.list().length && name && !this.list().some((c) => c.name.toLowerCase() === name.toLowerCase()) ? name : '';
  });
  protected readonly options = computed<SelectOption[]>(() =>
    this.list().map((c) => ({ value: c.name, label: [c.name, this.data.gameName(c.className, 'classes'), c.level ? this.i18n.t('agent.pick.level', { n: c.level }) : '', c.league].filter(Boolean).join(' · ') })),
  );

  ngOnInit(): void {
    this.account.set(this.agent.config().account);
    if (this.account()) void this.load(true);
  }

  protected async load(silent: boolean): Promise<void> {
    const account = this.account().trim();
    if (!account || this.busy()) return;
    this.busy.set('list');
    this.error.set('');
    const res = await bridge.agent.characters({ account, silent }).catch(() => ({ ok: false as const, code: 'network' as const }));
    this.busy.set('');
    if (!res.ok) {
      this.list.set([]);
      return this.error.set(res.code);
    }
    this.list.set(res.list);
    this.chosen.set(bestPick(res.list, this.wanted() || mentioned(res.list, this.question()), this.log.character()));
    if (account !== this.agent.config().account) void this.agent.patch({ account });
  }

  protected async sync(): Promise<void> {
    const name = this.chosen();
    if (!name || this.busy()) return;
    this.busy.set('sync');
    this.error.set('');
    const code = await this.pob.syncCharacter({ name, newerThan: 0, silent: false });
    this.busy.set('');
    if (code) this.error.set(code);
    else this.done.emit(name);
  }
}
