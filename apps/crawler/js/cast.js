// The five characters. Tam and Bruno are the owner town's own; the other three are dressed here with the same kit.
import { createChar, CAST, SKINS } from '../../owner-town/js/chars.js';

export const SPECS = {
  gigi: { name: 'Gigi', title: 'Guide', hair: '#ff3f9a', cut: 'twin', eyes: '#2f9bff', skin: SKINS[0], shirt: '#ffd23d', tie: '#ff1a8c', skirt: '#3a2f7a', ribbon: '#22b8f0', gear: ['badge'], scale: 1.2 },
  fern: { name: 'Fern', title: 'File Sorter', hair: '#22c58a', cut: 'pony', eyes: '#8a5cff', skin: SKINS[1], shirt: '#1a46e0', tie: '#ffffff', skirt: '#14246e', ribbon: '#ffd23d', gear: ['satchel'], accent: '#ffd23d', scale: 1.2 },
  ambrose: { name: 'Ambrose', title: 'Advisor', hair: '#b08cff', cut: 'short', eyes: '#e07a10', skin: SKINS[2], shirt: '#7a1fd6', tie: '#ffd23d', glasses: '#f0c14a', pants: '#2c2a5e', scale: 1.22 },
  tam: CAST.tam,
  bruno: CAST.bruno,
};

export const createCrawlerPerson = (id) => createChar(SPECS[id] || SPECS.gigi);
