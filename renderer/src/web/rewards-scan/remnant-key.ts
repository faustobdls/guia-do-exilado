// Function keys only: a letter with Alt also reaches the game and walks the character.
const CANDIDATES = ['F10', 'F9', 'F11', 'F8', 'F7'];

// '' = all taken: the player picks one.
export function firstFreeKey(hotkeys: Readonly<Record<string, string>> | object): string {
  const used = new Set(Object.values(hotkeys).map((k) => String(k ?? '').toLowerCase()));
  return CANDIDATES.find((k) => !used.has(k.toLowerCase())) ?? '';
}
