import { Injectable, computed, inject } from '@angular/core';
import { ConfigService } from '../background/config.service';
import { PobService } from '../background/pob.service';
import { I18n } from '../i18n/i18n';
import { LevelService } from '../leveling/level.service';
import { age } from '../agent/character-sync';
import { isStaleLevel } from './character-diff';

// Shared by the My character page and the Upgrader bar.
@Injectable({ providedIn: 'root' })
export class CharacterService {
  private readonly cfg = inject(ConfigService);
  private readonly pob = inject(PobService);
  private readonly level = inject(LevelService);
  private readonly i18n = inject(I18n);

  readonly info = computed(() => this.cfg.config().character ?? null);
  readonly active = computed(() => !!this.pob.characterProfile());

  // The character came from poe.ninja: how long ago the site read it, instead of the date it was pasted.
  readonly ninjaAge = computed(() => {
    const at = this.info()?.ninjaUpdated;
    if (!at) return '';
    const a = age(at, Date.now());
    return this.i18n.t('character.sync.age.' + a.unit, { n: a.n });
  });

  readonly pastedDate = computed(() => this.formatDate(this.info()?.pastedAt ?? 0));

  formatDate(at: number): string {
    if (!at) return '';
    return new Date(at).toLocaleString(this.i18n.locale(), { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });
  }

  // Level from Client.txt well past the pasted code's level: the code is old.
  readonly stale = computed<{ now: number; code: number } | null>(() => {
    if (!this.active()) return null;
    const now = this.level.charLevel();
    const code = this.info()?.level;
    return isStaleLevel(now, code) ? { now: now as number, code: code as number } : null;
  });
}
