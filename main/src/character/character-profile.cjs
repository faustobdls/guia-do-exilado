'use strict';
// The player's own character: a managed PoB file, what the Upgrader and the comparator use unless the player picks a library build.

const CHARACTER_PROFILE_ID = 'character';
const CHARACTER_FILE = 'character.xml';

function profilesOf(config) {
  return Array.isArray(config?.pob?.profiles) ? config.pob.profiles : [];
}

// The character's profile only while config.character points to it and it has a file.
function characterProfile(config) {
  const id = String(config?.character?.profileId || '');
  if (!id) return null;
  return profilesOf(config).find((p) => p && p.id === id && p.xmlPath) || null;
}

// What the Upgrader and the comparator use: the library build picked there, else the character. Never the followed build by itself.
function upgraderProfile(config) {
  const id = String(config?.pob?.upgraderProfileId || '');
  const picked = id && id !== CHARACTER_PROFILE_ID ? profilesOf(config).find((p) => p && p.id === id && p.xmlPath) : null;
  return picked || characterProfile(config);
}

Object.assign(exports, { CHARACTER_PROFILE_ID, CHARACTER_FILE, characterProfile, upgraderProfile });
