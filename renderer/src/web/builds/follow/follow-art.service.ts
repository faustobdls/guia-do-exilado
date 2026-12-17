import { Injectable, computed, signal } from '@angular/core';

const names = (file: string): Promise<Record<string, string>> =>
  fetch('data/' + file)
    .then((r) => (r.ok ? r.json() : null))
    .then((j: { names?: Record<string, string> } | null) => j?.names ?? {})
    .catch(() => ({}));

// Item art for the equipment, from files inside the app (gem colour and art: FollowGemData).
@Injectable({ providedIn: 'root' })
export class FollowArtService {
  private readonly bases = signal<Record<string, string>>({});
  // Longest names first: a magic "Abundant Transcendent Life Flask of the Medic" finds "Transcendent Life Flask", not "Life Flask".
  private readonly byLength = computed(() => Object.keys(this.bases()).sort((a, b) => b.length - a.length));
  private started: Promise<void> | null = null;

  load(): Promise<void> {
    // Craft bases (base-icons.json) plus helmets, boots and weapons (equipment-icons.json).
    this.started ??= Promise.all([names('equipment-icons.json'), names('base-icons.json')]).then(([eq, craft]) => this.bases.set({ ...eq, ...craft }));
    return this.started;
  }

  itemIcon(name: string, base: string): string {
    const b = this.bases();
    const exact = b[name.toLowerCase()] ?? b[base.toLowerCase()];
    if (exact) return exact;
    // Magic items carry the base between their prefix and suffix (sources often give only that full name).
    const text = ` ${(base || name).toLowerCase()} `;
    const inside = this.byLength().find((k) => k.length > 4 && text.includes(` ${k} `));
    return inside ? b[inside] : '';
  }
}
