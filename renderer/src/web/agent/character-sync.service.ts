import { Injectable, computed, effect, inject, signal, untracked } from '@angular/core';
import type { AgentSyncCode } from '../background/bridge';
import { ConfigService } from '../background/config.service';
import { LogWatcherService } from '../background/log-watcher.service';
import { PobService } from '../background/pob.service';
import { AUTO_GAP_MS, knownSince } from './character-sync';

// Meu personagem follows the character being played, through poe.ninja: when the app opens, when the character changes and on the button.
@Injectable({ providedIn: 'root' })
export class CharacterSyncService {
  private readonly cfg = inject(ConfigService);
  private readonly log = inject(LogWatcherService);
  private readonly pob = inject(PobService);
  private readonly lastAuto = new Map<string, number>();

  readonly on = computed(() => !!this.cfg.config().agent?.sync);
  readonly name = computed(() => this.log.character());
  readonly busy = signal(false);
  // Result of the last read; '' = brought something new or not asked yet.
  readonly result = signal<AgentSyncCode | ''>('');

  init(): void {
    effect(() => {
      const name = this.name();
      const account = this.cfg.config().agent?.account;
      if (this.cfg.loaded() && this.on() && account && name) untracked(() => void this.auto(name));
    });
  }

  private async auto(name: string): Promise<void> {
    const key = name.toLowerCase();
    if (this.busy() || Date.now() - (this.lastAuto.get(key) ?? 0) < AUTO_GAP_MS) return;
    this.lastAuto.set(key, Date.now());
    await this.run(name, true);
    // The player changed character while this one was read.
    if (this.name() && this.name().toLowerCase() !== key) await this.auto(this.name());
  }

  sync(): Promise<void> {
    return this.busy() ? Promise.resolve() : this.run(this.name(), false);
  }

  private async run(name: string, silent: boolean): Promise<void> {
    this.busy.set(true);
    try {
      const newerThan = silent ? knownSince(this.cfg.config().character, name) : 0;
      this.result.set(await this.pob.syncCharacter({ name, newerThan, silent }));
    } finally {
      this.busy.set(false);
    }
  }
}
