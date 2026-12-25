/**
 * Mochi, our own little slime (ADR-0082), hides on one ordinary page a day. Opening it shows
 * one short tip that is true about this site, or a gentle joke about work. No figures, nothing
 * about people.
 */
import { html, Safe } from "../../console/html.ts";

/** Pages everyone can open. Never one of security, money, errors, stopping, help or sign-in. */
export const MOCHI_PAGES = ["/", "/outcome", "/news", "/guide", "/meet", "/drop", "/suggestions", "/questions", "/feedback"] as const;

const hash = (s: string) => [...s].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7);
export const mochiPage = (date: string): string => MOCHI_PAGES[hash(date) % MOCHI_PAGES.length]!;
export const mochiTip = (date: string): string => TIPS[hash(`tip ${date}`) % TIPS.length]!;

export const TIPS: readonly string[] = [
  "The bell shows what is new for you. Nothing is sent by email or WhatsApp.",
  "Drop files takes several files at once.",
  "Accept on a result records that you checked it. It never sends anything.",
  "Not right? Say why on the result. The reason is kept with it.",
  "My account lets you choose what the bell tells you about.",
  "You can turn me off: My account, then Seasons and small fun.",
  "The box at the top asks the Guide where something is.",
  "Dates on this site are in India time.",
  "Rest the pointer on a date to see it in full.",
  "Outcome keeps finished work. You can filter it by department.",
  "Any real result has a box to ask further, in your own words.",
  "A result can be saved as a Word file.",
  "A result that holds a list can be saved as an Excel file.",
  "Evidence on a result shows what the answer was made from.",
  "A practice result is never saved or sent.",
  "A company admin can set work to repeat every day, week or month.",
  "Meet your departments says what each one can do today.",
  "Give feedback is there when something could be better.",
  "On a shared computer, tick the box at sign-in. It ends with the browser.",
  "The File Sorter asks you when it is not sure.",
  "Sign out everywhere, on My account, ends every session of yours.",
  "Zoom in if it helps. The pages are made to wrap.",
  "The Tab key walks through the page, and Enter presses the button.",
  "On a phone, Menu at the top opens the whole list.",
  "A removed file waits in the department's bin.",
  "Files you have not filed yet wait under Drop files.",
  "A short, plain question tends to get a clearer answer.",
  "Say what the work is for. It helps the answer aim.",
  "What it can do, on a department, also lists what it never does.",
  "I tried to file myself under Finance. I kept rolling off the desk.",
  "My to-do list has one item: stay round.",
  "I read the whole page. I am a slime, so it took a while.",
  "The printer and I do not speak.",
  "Tea is not a deadline, but it helps with one.",
  "I am very good at waiting. I just sit.",
  "Name it final. Then name the next one final 2. It is tradition.",
  "Somewhere there is a folder called New folder (7). Let it rest.",
  "My favourite button is Undo. Some of us wobble.",
  "Blink. Stretch. The page will wait.",
  "Water is a good idea. I am mostly water.",
  "A short walk solves more than a long stare.",
  "I would take notes, but the pen sinks in.",
  "An empty list is not lonely. It is finished.",
  "If the meeting could be a file, drop the file.",
];

const SLIME = new Safe('<svg class="slime" viewBox="0 0 48 40" aria-hidden="true"><path d="M4 33c0-7 6-8 8-15C14 9 19 5 25 5s11 5 12 13c1 7 7 8 7 15 0 4-9 5-20 5S4 37 4 33z" fill="#7fd1b9"/><path d="M14 20c1-6 4-9 8-10-3 3-5 6-5 11z" fill="#c9efe3"/><circle cx="19" cy="24" r="2.400" fill="#2c2a3b"/><circle cx="30" cy="24" r="2.400" fill="#2c2a3b"/><path d="M21 30q3.500 3 7 0" fill="none" stroke="#2c2a3b" stroke-width="1.600" stroke-linecap="round"/></svg>');

export const mochi = (date: string): Safe => html`<details class="mochi"><summary><span class="sr">Mochi is hiding here</span>${SLIME}</summary><p>${mochiTip(date)}</p></details>`;
