// The console's feed (ADR-0084) says how things stand. This turns a reading of it, against what was seen at the last
// look, into what the town does. Pure: no page, no network, nothing made up.
const SIGNS = {
  fine: { word: 'Fine', mark: '✓', cls: 'fine' }, quiet: { word: 'Quiet', mark: 'z', cls: 'quiet' }, needs: { word: 'Needs you', mark: '!', cls: 'needs' },
  closed: { word: 'Closed', mark: '✕', cls: 'closed' }, noadmin: { word: 'No admin yet', mark: '?', cls: 'noadmin' },
};
/** How a company's state shows: by colour (the class) and by a word and a shape. */
export const signOf = (c) => SIGNS[c.health] || SIGNS.needs;

/** What is worth remembering of a reading until the next one: ids and dates only. */
export const memoryOf = (feed) => ({
  companies: feed.companies.map((c) => c.id), letters: feed.letters.map((l) => l.id),
  paid: Object.fromEntries(feed.payments.paid.map((p) => [p.company, p.date])),
});

/** `before`: the memory of the last look, or null. `first`: this page has only now opened, so its town is still empty. */
export function diffEvents(before, next, first = false) {
  const out = [], had = new Set(before?.companies || []), seen = new Set(before?.letters || []);
  for (const c of next.companies) if (first || !had.has(c.id)) out.push({ type: 'companyAdded', id: c.id, fresh: !!before && !had.has(c.id) });
  if (!first) { const here = new Set(next.companies.map((c) => c.id)); for (const id of had) if (!here.has(id)) out.push({ type: 'companyGone', id }); }
  for (const l of next.letters) {
    if (before && !seen.has(l.id)) out.push({ type: 'letterArrived', id: l.id, company: l.company });
    else if (first) out.push({ type: 'letterWaiting', id: l.id, company: l.company });
  }
  if (!first) { const open = new Set(next.letters.map((l) => l.id)); for (const id of seen) if (!open.has(id)) out.push({ type: 'letterSettled', id }); }
  if (before) for (const p of next.payments.paid) if (before.paid?.[p.company] !== p.date) out.push({ type: 'paymentArrived', company: p.company });
  return out;
}

/** What waits for the owner, worst first. Each is a link to the page of the console that does it. */
export function cardsOf(feed) {
  const n = feed.notices, cards = [];
  if (n.stopped) cards.push({ text: 'Agents are stopped', href: '/stop', warning: true });
  if (n.backups) cards.push({ text: 'Backups need you', href: '/backups', warning: true });
  for (const w of feed.waiting) if (w.count > 0) cards.push({ text: `${w.label}: ${w.count}`, href: w.href, warning: /^(Urgent|System warnings)/.test(w.label) });
  return cards.sort((a, b) => b.warning - a.warning);
}
