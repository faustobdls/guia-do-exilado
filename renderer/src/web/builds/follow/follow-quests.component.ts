import { ChangeDetectionStrategy, Component, computed, inject, input } from '@angular/core';
import type { FollowQuestChoice } from '../../../../../ipc/models';
import { DataService } from '../../background/data.service';
import { TPipe } from '../../i18n/i18n';

// The rewards the author picked in the campaign quests that offer a choice (from the Path of Building config).
@Component({
  selector: 'app-follow-quests',
  imports: [TPipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="bx-h">
      <h3>{{ 'follow.quests.title' | t }}</h3>
      <span>{{ 'follow.quests.source' | t }}</span>
    </div>
    <ul class="rows">
      @for (r of rows(); track $index) {
        <li>
          <span class="where"
            ><b>{{ 'follow.quests.act' | t: { n: r.act } }}</b> · {{ r.place }}<small>{{ r.quest }}</small></span
          >
          <span class="reward">{{ r.reward }}</span>
        </li>
      }
    </ul>
  `,
  styleUrls: ['./follow-box.scss'],
  styles: `
    .rows {
      list-style: none;
      margin: 0;
      padding: 0;
      display: grid;
      gap: 6px;
    }
    li {
      display: grid;
      grid-template-columns: minmax(9rem, 2fr) 3fr;
      gap: var(--space-sm);
      align-items: baseline;
      padding: 6px 10px;
      border-left: 2px solid var(--copper-dim);
      border-radius: 0 6px 6px 0;
      background: rgba(201, 138, 82, 0.05);
      font-size: var(--fs-sm);
    }
    .where {
      color: var(--text-2);
      min-width: 0;
      b {
        color: var(--title);
        font-weight: 600;
      }
      small {
        display: block;
        color: var(--muted);
        font-size: var(--fs-xs);
      }
    }
    .reward {
      color: var(--text);
      white-space: pre-line;
      overflow-wrap: anywhere;
    }
    @media (max-width: 640px) {
      li {
        grid-template-columns: 1fr;
      }
    }
  `,
})
export class FollowQuestsComponent {
  private readonly data = inject(DataService);
  readonly quests = input.required<readonly FollowQuestChoice[]>();

  protected readonly rows = computed(() => this.quests().map((q) => ({ act: q.act, place: q.area ? this.area(q.area) : q.quest, quest: q.area ? q.quest : '', reward: q.reward })));

  // Path of Building writes "Halls Of The Dead"; the names list has "Halls of the Dead".
  private area(en: string): string {
    if (this.data.namesMode() === 'en') return en;
    const lower = en.toLowerCase();
    const key = Object.keys(this.data.namesPt().areas).find((k) => k.toLowerCase() === lower);
    return (key && this.data.ptName(key, 'areas')) || en;
  }
}
