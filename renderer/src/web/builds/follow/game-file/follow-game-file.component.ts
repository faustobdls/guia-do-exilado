import { ChangeDetectionStrategy, Component, computed, inject, input, linkedSignal } from '@angular/core';
import type { FollowBuild, FollowStage } from '../../../../../../ipc/models';
import type { FollowBuildFile } from '../../../../../../ipc/types';
import { bridge } from '../../../background/bridge';
import { I18n, TPipe } from '../../../i18n/i18n';
import { IconComponent } from '../../../ui/icon.component';

interface FileState {
  saving: boolean;
  saved: FollowBuildFile | null;
  error: string;
}

// "Usar no jogo": the stage on screen written as a file of the game's own build planner.
@Component({
  selector: 'app-follow-game-file',
  imports: [TPipe, IconComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './follow-game-file.component.html',
  styleUrl: './follow-game-file.component.scss',
})
export class FollowGameFileComponent {
  private readonly i18n = inject(I18n);
  readonly build = input.required<FollowBuild>();
  readonly stage = input.required<FollowStage>();
  readonly title = input('');

  private readonly key = computed(() => `${this.build().id}|${this.build().importedAt}|${this.stage().id}`);
  // Another stage starts clean.
  protected readonly state = linkedSignal<string, FileState>({ source: this.key, computation: () => ({ saving: false, saved: null, error: '' }) });
  protected readonly gemsOut = computed(() => [...new Set(this.state().saved?.missing.gems)].join(', '));

  protected async save(): Promise<void> {
    const key = this.key();
    this.state.set({ saving: true, saved: null, error: '' });
    const r = await bridge.follow.saveBuildFile(this.stage().id, this.title());
    if (key !== this.key()) return;
    this.state.set({ saving: false, saved: r.ok ? r.data : null, error: r.ok ? '' : r.error });
  }

  protected show(): void {
    void bridge.follow.showBuildFile();
  }

  protected passivesOut(n: number): string {
    return this.i18n.t(n === 1 ? 'follow.file.passives.one' : 'follow.file.passives', { n });
  }
}
