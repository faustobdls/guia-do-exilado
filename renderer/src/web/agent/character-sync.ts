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

/** Name of the list written in the player's question, for when the model did not pass it on; the longest one wins. */
export function mentioned(list: readonly { name: string }[], question: string): string {
  const words = new Set(question.toLowerCase().split(/[^\p{L}\p{N}_]+/u));
  return list.filter((c) => words.has(c.name.toLowerCase())).sort((a, b) => b.name.length - a.name.length)[0]?.name ?? '';
}

/** Character the picker opens on: the one mentioned, else the one being played, else the last updated ('' = the wanted one is not there). */
export function bestPick(list: readonly { name: string }[], wanted: string, playing: string): string {
  const find = (name: string) => list.find((c) => c.name.toLowerCase() === name.trim().toLowerCase())?.name;
  if (wanted) return find(wanted) ?? '';
  return (playing && find(playing)) || (list[0]?.name ?? '');
}
