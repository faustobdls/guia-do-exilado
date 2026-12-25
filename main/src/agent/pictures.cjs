'use strict';
// Pictures for the agent: the ones the player attaches, and one of the game when they click for it. Never on its own, no timer.
const { nativeImage } = require('electron');

const MAX_PICTURES = 4;
const MAX_CHARS = 12 * 1024 * 1024;
// Longest side: the text of an item stays readable and every provider takes it.
const MAX_SIDE = 2000;
const JPEG_QUALITY = 88;
// Time for Windows to draw the screen again without the app's windows.
const HIDE_MS = 150;

function shrink(img) {
  const { width, height } = img.getSize();
  const k = MAX_SIDE / Math.max(width, height);
  return k < 1 ? img.resize({ width: Math.round(width * k), height: Math.round(height * k), quality: 'best' }) : img;
}

/** Page's data URLs → [{ mime, data }], decoded and written again here so only real pictures go on; null when one is not. */
function cleanPictures(list) {
  if (list === undefined || list === null) return [];
  if (!Array.isArray(list) || list.length > MAX_PICTURES) return null;
  const out = [];
  for (const url of list) {
    if (typeof url !== 'string' || url.length > MAX_CHARS || !/^data:image\/(png|jpeg);base64,/.test(url)) return null;
    const img = nativeImage.createFromDataURL(url);
    if (img.isEmpty()) return null;
    out.push({ mime: 'image/jpeg', data: shrink(img).toJPEG(JPEG_QUALITY).toString('base64') });
  }
  return out;
}

/** The game's window as a data URL, without the app's own windows over it; '' when the game is closed or minimized. */
async function gamePicture({ capture, windows, wait = (ms) => new Promise((r) => setTimeout(r, ms)) }) {
  const own = windows().filter((w) => w && !w.isDestroyed());
  try {
    for (const w of own) w.setContentProtection(true);
    await wait(HIDE_MS);
    const img = await capture();
    return img && !img.isEmpty() ? `data:image/jpeg;base64,${shrink(img).toJPEG(JPEG_QUALITY).toString('base64')}` : '';
  } finally {
    for (const w of own) if (!w.isDestroyed()) w.setContentProtection(false);
  }
}

module.exports = { cleanPictures, gamePicture, MAX_PICTURES };
