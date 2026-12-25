import type { CharacterConfig } from '../background/models';

// Between two automatic reads of the same character; poe.ninja itself takes hours to notice a change.
export const AUTO_GAP_MS = 10 * 60 * 1000;

const isNinja = (url: string): boolean => /^https:\/\/poe\.ninja\/poe2\/profile\//.test(url);

function nameInUrl(url: string): string {
  try {
    return decodeURIComponent(url.split('/').at(-1) ?? '').toLowerCase();
  } catch {
    return '';
  }
}

/**
 * What the app already has, so the automatic sync only brings something newer: the same character from poe.ninja counts by the time the
 * site read it, and a code the player pasted by the time it was pasted. Another character always comes.
 */
export function knownSince(c: CharacterConfig | null | undefined, name: string): number {
  if (!c?.profileId) return 0;
  if (!isNinja(c.sourceUrl)) return c.pastedAt;
  return nameInUrl(c.sourceUrl) === name.trim().toLowerCase() ? (c.ninjaUpdated ?? 0) : 0;
}

/** Hours (or days) since then, for "updated on poe.ninja 3 h ago". */
export function age(at: number, now: number): { unit: 'now' | 'h' | 'd'; n: number } {
  const hours = Math.floor(Math.max(0, now - at) / 3_600_000);
  if (hours < 1) return { unit: 'now', n: 0 };
  return hours < 48 ? { unit: 'h', n: hours } : { unit: 'd', n: Math.floor(hours / 24) };
}
