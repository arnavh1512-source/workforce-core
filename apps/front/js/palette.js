// The colours of the public site (ADR-0097), in one place: the film reads them, front.css carries the same values,
// and test/unit/front-colours.test.ts holds both to being readable. No page and no three.js here.

/** The words on light and on dark ground: main, quieter, and the accent of links and figures. */
export const WORDS = {
  light: { ink: '#161a2b', soft: '#2b3048', accent: '#1c2f8a' },
  dark: { ink: '#fffaf0', soft: '#dcdcf0', accent: '#ffd35c' },
};
/** Each chapter's ground. The first is a sky: `top` over `bg`. */
export const CHAPTERS = [
  { id: 'dawn', bg: '#ffc9a0', top: '#8fd3ff' },
  { id: 'ask', bg: '#62b8ff' },
  { id: 'work', bg: '#ffcb3d' },
  { id: 'check', bg: '#63dba6' },
  { id: 'answer', bg: '#ff917a' },
  { id: 'departments', bg: '#a6defa' },
  { id: 'ambrose', bg: '#4b2d91' },
  { id: 'night', bg: '#101945' },
];
/** The departments' own colours as a ground for words: the town's, some a shade off so that words read on them. */
export const DEPARTMENTS = {
  finance: '#38ad84', sales: '#ff7a3d', invoice: '#5a9bee', hr: '#f07a9a', frontdesk: '#e6a827', marketing: '#8f47c0', reports: '#33adc3',
  support: '#5cab39', legal: '#a23b62', it: '#4f5b93', procurement: '#99621f', inventory: '#0c7d71', operations: '#4d5b6e',
};
/** The band at the top of the other pages. */
export const BANDS = { blue: '#62b8ff', yellow: '#ffcb3d', mint: '#63dba6', violet: '#4b2d91', night: '#101945', coral: '#ff917a', peach: '#ffc9a0' };
/** "Ask for access", the same everywhere: white words on this, in a white line that stands on every ground. */
export const CALL = { bg: '#d42e1d', ink: '#ffffff' };

const channel = (v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
const rgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
export const luminance = (hex) => { const [r, g, b] = rgb(hex).map(channel); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
/** Whether words on this ground are the light ones. */
export const isDark = (hex) => luminance(hex) < 0.19;
export const wordsOn = (hex) => (isDark(hex) ? WORDS.dark : WORDS.light);
/** The ground of the departments' chapter while one of them is picked: its own colour, let into white. */
export const tint = (house) => `#${rgb(DEPARTMENTS[house]).map((v) => Math.round((v * 0.5 + 0.5) * 255).toString(16).padStart(2, '0')).join('')}`;
