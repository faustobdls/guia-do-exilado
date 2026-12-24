import { Injectable, signal } from '@angular/core';
import { itemArt, type ArtItem, type ItemArtMaps } from './follow-art-lookup';

const names = (file: string): Promise<Record<string, string>> =>
  fetch('data/' + file)
    .then((r) => (r.ok ? r.json() : null))
    .then((j: { names?: Record<string, string> } | null) => j?.names ?? {})
    .catch(() => ({}));

// Item art for the equipment: the source's own art when it has one, else files inside the app (gem art: FollowGemData).
@Injectable({ providedIn: 'root' })
export class FollowArtService {
  private readonly maps = signal<ItemArtMaps>({ uniques: {}, bases: {} });
  private started: Promise<void> | null = null;

  load(): Promise<void> {
    // Craft bases (base-icons.json), other bases (equipment-icons.json) and uniques (unique-icons.json).
    this.started ??= Promise.all([names('equipment-icons.json'), names('base-icons.json'), names('unique-icons.json')]).then(([eq, craft, uniques]) =>
      this.maps.set({ uniques, bases: { ...eq, ...craft } }),
    );
    return this.started;
  }

  isUnique(name: string): boolean {
    return name.toLowerCase() in this.maps().uniques;
  }

  // Art of the base only (never a unique's own): its file tells the kind of weapon.
  baseIcon(name: string, base: string): string {
    return itemArt({ name, base: base || name }, { uniques: {}, bases: this.maps().bases });
  }

  itemIcon(item: ArtItem): string {
    return itemArt(item, this.maps());
  }
}
