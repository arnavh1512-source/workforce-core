// The company site's feed (ADR-0083) says how things stand. This turns two readings of it into the town's own
// events (README, "Connect real activity"). Pure: no page, no network, nothing made up.
import { DOMAINS, AGENTS } from './data.js';

/** The site's departments and the buildings they are. */
export const BUILDING = { hr: 'hr', finance: 'finance', sales: 'sales', customer_support: 'support', legal: 'legal', it: 'it', procurement: 'procurement', marketing: 'marketing', invoices: 'invoice', reports: 'reports', front_desk: 'frontdesk', inventory: 'inventory', operations: 'operations' };
const by = (list) => new Map((list || []).map((x) => [x.id, x]));
const oldestFirst = (list) => [...(list || [])].reverse();
/** Who works on a request: the department's lead, or Ambrose for what an admin asked of the whole company. */
const worker = (r) => (r.advisor ? 'ambrose' : DOMAINS[BUILDING[r.department]]?.lead);

/** `prev` null: the page has only now opened, so what is already finished is simply there. */
export function diffEvents(prev, next) {
  const out = [], first = !prev;
  const was = new Map((prev?.departments || []).map((d) => [d.slug, d.working]));
  for (const d of next.departments) {
    const building = BUILDING[d.slug];
    if (building && d.working !== (was.get(d.slug) || 0)) out.push({ type: 'busy', building, busy: d.working > 0, count: d.working });
  }
  const before = by(prev?.requests), now = by(next.requests);
  for (const r of oldestFirst(next.requests)) {
    const agent = worker(r);
    if (agent && r.state === 'working' && before.get(r.id)?.state !== 'working') out.push({ type: 'start', agent, job: r.id, title: 'A request', label: 'working on a request' });
  }
  for (const r of before.values()) {
    const agent = worker(r), to = now.get(r.id)?.state;
    if (!agent || r.state !== 'working' || to === 'working') continue;
    if (to === 'asked') { out.push({ type: 'waiting', agent, job: r.id }); continue; }
    if (to === 'being_carried') out.push({ type: 'progress', agent, job: r.id, progress: 0.99, label: 'finished, on its way to Outcome' });
    out.push({ type: 'done', agent, job: r.id });
  }
  const results = by(prev?.results);
  for (const r of oldestFirst(next.results)) {
    const from = BUILDING[r.department], had = results.get(r.id);
    if (!from) continue;
    if (!had) {
      // A new one is fetched by Dash; one that was there before the page opened lies on its shelf already.
      out.push({ type: first || r.status !== 'new' ? 'resultDelivered' : 'resultReady', id: r.id, from, title: r.title });
      if (r.status === 'accepted') out.push({ type: 'resultAccepted', id: r.id });
    } else if (r.status === 'accepted' && had.status !== 'accepted') out.push({ type: 'resultAccepted', id: r.id });
  }
  const parcels = by(prev?.parcels);
  for (const p of oldestFirst(next.parcels)) {
    const from = BUILDING[p.from], to = BUILDING[p.to], had = parcels.get(p.id);
    if (!from || !to) continue;
    if (!had) out.push({ type: 'parcel_sent', id: p.id, from, to, title: p.title || 'A parcel' });
    if (p.status !== (had?.status || 'new') && (p.status === 'accepted' || p.status === 'returned')) out.push({ type: `parcel_${p.status}`, id: p.id });
  }
  const files = by(prev?.files);
  for (const f of oldestFirst(next.files)) if (!files.has(f.id) && BUILDING[f.department]) out.push({ type: 'filed', name: f.name, building: BUILDING[f.department] });
  return out;
}

const some = (n, one, many = one + 's') => `${n} ${n === 1 ? one : many}`;
/** What waits for this person, each a link to the page where it is dealt with. The town itself does nothing. */
export function waitingCards(feed) {
  const cards = [], add = (href, text, slug) => cards.push({ href, text, ...(slug ? { slug } : {}) });
  const mine = feed.departments.filter((d) => BUILDING[d.slug]);
  if (feed.warnings) add('/', `${some(feed.warnings, 'warning')} about your account. Read this first.`);
  // An agent's plan for something this person keeps asking for (ADR-0087).
  const plan = feed.plan && mine.find((d) => d.slug === feed.plan.department);
  if (plan) { add(`/repeats/${feed.plan.id}`, `${AGENTS.find((a) => a.id === DOMAINS[BUILDING[plan.slug]].lead).name}: ${feed.plan.line}`, plan.slug); cards.at(-1).plan = true; }
  const results = mine.reduce((n, d) => n + d.newResults, 0);
  if (results) add('/outcome', `${some(results, 'new result')} to read in Outcome`);
  for (const d of mine) if (d.newParcels) add(`/d/${d.slug}/courier`, `${some(d.newParcels, 'new parcel')} for ${d.name}`, d.slug);
  for (const d of mine) if (d.wanted) add(`/d/${d.slug}/courier`, `${some(d.wanted, 'request')} for a file from ${d.name}`, d.slug);
  if (feed.waiting.suggestions) add('/suggestions', `File Sorter: ${some(feed.waiting.suggestions, 'suggestion')} to look at`);
  if (feed.waiting.questions) add('/questions', `File Sorter has ${some(feed.waiting.questions, 'question')}`);
  // A request that only waits its turn needs nobody.
  const held = new Set();
  for (const r of feed.requests) {
    const d = mine.find((x) => x.slug === r.department);
    if (!d || r.state !== 'asked' || !r.whyText || r.why === 'queued' || r.why === 'stopped' || held.has(r.department)) continue;
    held.add(r.department); add(`/d/${r.department}/ask`, `A request in ${d.name} waits. ${r.whyText}`, d.slug);
  }
  return cards;
}
