import { ChangeDetectionStrategy, Component, computed, inject } from '@angular/core';
import { CHARACTER_PROFILE_ID, PobService } from '../background/pob.service';
import { FollowService } from '../builds/follow/follow.service';
import { I18n, TPipe } from '../i18n/i18n';
import { SelectComponent, type SelectOption } from '../ui/select.component';

// What the Upgrader compares with: the player's character or a library build that came with a PoB.
@Component({
  selector: 'app-upgrader-source',
  imports: [TPipe, SelectComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (options().length > 1) {
      <span>{{ 'upg.src' | t }}</span>
      <app-select [options]="options()" [value]="value()" [sort]="false" [disabled]="pob.busy()" [label]="'upg.src' | t" (valueChange)="pick($event)" />
    }
  `,
  styles: `
    :host {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: center;
      gap: 4px 10px;
      color: var(--text-2);
      font-size: var(--fs-sm);
      &:empty {
        display: none;
      }
    }
    app-select {
      min-width: 14rem;
    }
  `,
})
export class UpgraderSourceComponent {
  protected readonly pob = inject(PobService);
  private readonly follow = inject(FollowService);
  private readonly i18n = inject(I18n);

  protected readonly value = computed(() => this.pob.upgraderBuildId() || (this.pob.characterProfile() ? CHARACTER_PROFILE_ID : ''));
  protected readonly options = computed<SelectOption[]>(() => {
    const files = new Set(this.pob.profiles().filter((p) => p.xmlPath).map((p) => p.id));
    const seen = new Set<string>();
    const builds = this.follow.library().builds.flatMap((b): SelectOption[] => {
      if (!files.has(b.profileId) || seen.has(b.profileId)) return [];
      seen.add(b.profileId);
      const name = b.name || this.i18n.t('follow.head.noName');
      return [{ value: b.profileId, label: b.character ? `${name} · ${b.character}` : name }];
    });
    const mine = this.pob.characterProfile();
    // Without a character pasted the first line only says to pick one.
    return [mine ? { value: CHARACTER_PROFILE_ID, label: this.i18n.t('nav.myCharacter') } : { value: '', label: this.i18n.t('upg.src.pick') }, ...builds];
  });

  protected pick(id: string | number): void {
    void this.pob.setUpgraderBuild(id === CHARACTER_PROFILE_ID ? '' : String(id));
  }
}
