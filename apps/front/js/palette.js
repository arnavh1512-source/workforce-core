// The colours of the public site (ADR-0097), in one place: the film reads them, front.css carries the same values,
// and test/unit/front-colours.test.ts holds both to being readable. No page and no three.js here.

/** The words on light and on dark ground: main, quieter, and the accent of links and figures. */
export const WORDS = {
  light: { ink: '#0f1220', soft: '#3a3f55', accent: '#1c2f8a' },
  dark: { ink: '#fbfaff', soft: '#c9cbdd', accent: '#ffd35c' },
};
/** Each chapter's ground is quiet; its colour is a light behind the town (`glow`) and a second one far from the words (`far`). */
export const CHAPTERS = [
  { id: 'dawn', bg: '#f4f8fc', glow: '#ffbd8a', far: '#9bd6ff' },
  { id: 'ask', bg: '#f4f7fc', glow: '#86c5ff', far: '#c7b6ff' },
  { id: 'work', bg: '#fbf9f3', glow: '#ffd466', far: '#ffb38a' },
  { id: 'check', bg: '#f3faf7', glow: '#7fe0b8', far: '#9bd6ff' },
  { id: 'answer', bg: '#fcf7f5', glow: '#ffa892', far: '#ffd98a' },
  { id: 'departments', bg: '#f5f7fc', glow: '#a9d8ff', far: '#d3c2ff' },
  { id: 'ambrose', bg: '#110d1e', glow: '#5b35b8', far: '#d9643c' },
  { id: 'night', bg: '#090d1b', glow: '#233f94', far: '#b8782a' },
];
/** How strong the second light is at most, laid on the ground. */
export const FAR = 0.45;
/** The departments' own colours as a ground for words: the town's, some a shade off so that words read on them. */
export const DEPARTMENTS = {
  finance: '#38ad84', sales: '#ff7a3d', invoice: '#5a9bee', hr: '#f07a9a', frontdesk: '#e6a827', marketing: '#8f47c0', reports: '#33adc3',
  support: '#5cab39', legal: '#a23b62', it: '#4f5b93', procurement: '#99621f', inventory: '#0c7d71', operations: '#4d5b6e',
};
/** The light in the panel at the top of the other pages. */
export const BANDS = { blue: '#86c5ff', yellow: '#ffd466', mint: '#7fe0b8', violet: '#c3aeff', night: '#a9b9ea', coral: '#ffa892', peach: '#ffc79b' };

const channel = (v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
const rgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
export const luminance = (hex) => { const [r, g, b] = rgb(hex).map(channel); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
/** Whether words on this ground are the light ones. */
export const isDark = (hex) => luminance(hex) < 0.19;
export const wordsOn = (hex) => (isDark(hex) ? WORDS.dark : WORDS.light);
/** A department's colour as a light: let into white. In the departments' chapter, on its page and in its card. */
export const tint = (house) => `#${rgb(DEPARTMENTS[house]).map((v) => Math.round((v * 0.5 + 0.5) * 255).toString(16).padStart(2, '0')).join('')}`;
