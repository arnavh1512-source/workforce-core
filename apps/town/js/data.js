// Who lives in the town, where they work, and the jobs they do.
// What is true of each (keep it so):
//   works    the Guide, File Sorter and Courier work on the company site (Help is the button in the town).
//   connected `CONNECTED`: the lead of each department is its agent on the company site (ADR-0065): any request, from the
//            files; there it has run only with a stand-in, not with a real model.
//   written  any other `def` (the id of an agent definition here): written, not on the company site.
//   planned  everyone else (`planned: true`): in the town, not built.

/** The helpers the owner wants to find at a glance: their name tag and their one colour. */
export const STARS = [
  { id: 'gigi', title: 'Guide', color: '#ff1a8c', action: 'Ask me where something is' },
  { id: 'fern', title: 'File Sorter', color: '#1a46e0', action: 'Give me files to sort' },
  { id: 'ambrose', title: 'Advisor', color: '#7a1fd6', action: 'Show me ideas' },
  { id: 'tam', title: 'Trainer', color: '#e3101f', action: 'Teach the team something' },
  { id: 'dash', title: 'Carrier', color: '#b87d00', action: 'Show the Outcome hall' },
];

/** The agent the company site runs in every department, each with its own role (ADR-0065). */
export const CONNECTED = new Set(['company-advisor']);

export const DOMAINS = {
  townhall:  { id: 'townhall',  name: 'Town Hall',  color: '#d9553f', lead: 'maya',  blurb: 'The boss, the manager and the two all-rounders.' },
  finance:   { id: 'finance',   name: 'Finance',    color: '#2f9e78', lead: 'ana', blurb: 'Money in and out: profit, costs, cash and where money leaks. Ask it anything: its agent is connected, not tried with a real model there yet.' },
  sales:     { id: 'sales',     name: 'Sales',      color: '#ff7a3d', lead: 'remy', blurb: 'What sells, to whom and why, and first messages to leads. Ask it anything: its agent is connected, not tried with a real model there yet.' },
  reports:   { id: 'reports',   name: 'Reports',    color: '#2aa3b8', lead: 'reggie', blurb: 'Clear reports and tables from any of the files. Ask it anything: its agent is connected, not tried with a real model there yet.' },
  frontdesk: { id: 'frontdesk', name: 'Front Desk', color: '#e0a21f', lead: 'ivy', blurb: 'The Guide and the Courier work here, and the front desk’s agent writes replies to customers. Ask it anything: its agent is connected, not tried with a real model there yet.' },
  invoice:   { id: 'invoice',   name: 'Invoices',   color: '#3f86e0', lead: 'ines', blurb: 'What is billed, paid, pending and late. Ask it anything: its agent is connected, not tried with a real model there yet.' },
  hr:        { id: 'hr',        name: 'HR',         color: '#ef6f91', lead: 'hana', blurb: 'Hiring, first weeks and people’s problems. Ask it anything: its agent is connected, not tried with a real model there yet.' },
  marketing: { id: 'marketing', name: 'Marketing',  color: '#a65fd4', lead: 'milo', blurb: 'What each advert brings in, and plans and posts. Ask it anything: its agent is connected, not tried with a real model there yet.' },
  support:   { id: 'support',   name: 'Support',    color: '#4f9d2d', lead: 'suki', blurb: 'What customers complain about, why, and the reply. Ask it anything: its agent is connected, not tried with a real model there yet.' },
  legal:     { id: 'legal',     name: 'Legal',      color: '#a23b62', lead: 'lena', blurb: 'Key points, dates and risks in contracts, for a person to decide. Ask it anything: its agent is connected, not tried with a real model there yet.' },
  it:        { id: 'it',        name: 'IT',         color: '#4f5b93', lead: 'gus', blurb: 'Access, backups and systems. Ask it anything: its agent is connected, not tried with a real model there yet.' },
  procurement: { id: 'procurement', name: 'Procurement', color: '#a8702c', lead: 'priya', blurb: 'Suppliers and quotes compared by their full cost. Ask it anything: its agent is connected, not tried with a real model there yet.' },
  inventory: { id: 'inventory', name: 'Inventory', color: '#0f8478', lead: 'kofi', blurb: 'What is in stock, what runs out and what to order. Ask it anything: its agent is connected, not tried with a real model there yet.' },
  operations: { id: 'operations', name: 'Operations', color: '#4d5b6e', lead: 'opal', blurb: 'How the work flows, and the steps and checklists for it. Ask it anything: its agent is connected, not tried with a real model there yet.' },
};
export const DOMAIN_ORDER = ['townhall', 'finance', 'sales', 'support', 'legal', 'it', 'procurement', 'inventory', 'operations', 'reports', 'frontdesk', 'hr', 'marketing', 'invoice'];

const skins = ['#ffd9b8', '#f2bd94', '#d99a6c', '#a86b42', '#7a4a2c', '#ffe3cb'];
const A = (id, name, home, title, does, def, taste, look, good = '') =>
  ({ id, name, home, title, does, def, real: !!def, taste, good, role: 'worker', look });

// Planned people.
const P = (id, name, home, title, does, taste, look, good) => ({ ...A(id, name, home, title, does, null, taste, look, good), planned: true });
// Those that work on the company site.
const W = (id, name, home, title, does, taste, look, good) => A(id, name, home, title, does, null, taste, look, good);

// taste: how this one likes to get around. good: words that make it the right one for a request.
export const AGENTS = [
  { ...A('boss', 'Bruno', 'townhall', 'The boss', 'Will decide what matters today and call the team.', null, 'car',
    { skin: skins[1], hair: 'short', hairColor: '#8d8f96', shirt: '#ffffff', tie: '#d8352a', extra: ['glasses', 'moustache'], scale: 1.12 }), role: 'boss', planned: true },
  { ...A('maya', 'Maya', 'townhall', 'Manager', 'Turns a goal into a plan and hands out the steps.', 'planner', 'car',
    { skin: skins[3], hair: 'bun', hairColor: '#2b1d18', shirt: '#fff4e2', tie: '#2f8f6b', extra: ['headset'], scale: 1.05 }, 'plan organise schedule split'), role: 'manager' },
  A('wes', 'Wes', 'townhall', 'All-rounder', 'Takes one clear piece of work and finishes it.', 'worker', 'run',
    { skin: skins[0], hair: 'spiky', hairColor: '#c8702f', shirt: '#5aa9e6', tie: '#1d4e89', extra: null }, 'write summary note list anything'),
  A('vera', 'Vera', 'townhall', 'Checker', 'Checks finished work against what was asked.', 'verifier', 'glider',
    { skin: skins[2], hair: 'bob', hairColor: '#3a2418', shirt: '#b7d968', tie: '#4b7a1f', extra: 'glasses' }, 'check verify proof review'),

  A('ana', 'Ana', 'finance', 'Finance agent', 'Answers anything about money from the files.', 'company-advisor', 'jetpack',
    { skin: skins[2], hair: 'ponytail', hairColor: '#241712', shirt: '#53c08f', tie: '#14573d', extra: null }, 'cash flow profit margin cost money find'),
  A('connie', 'Connie', 'finance', 'Consolidator', 'Makes sure no money is counted twice.', 'diagnosis-consolidator', 'car',
    { skin: skins[5], hair: 'curly', hairColor: '#b5482a', shirt: '#f4c95d', tie: '#8c5a00', extra: 'bow' }, 'merge double total combine'),
  A('charlie', 'Charlie', 'finance', 'Challenger', 'Argues the opposite of every finding.', 'diagnosis-challenger', 'run',
    { skin: skins[4], hair: 'short', hairColor: '#17100d', shirt: '#ef7b63', tie: '#7a1f14', extra: 'beard' }, 'risk challenge why wrong'),
  A('victor', 'Victor', 'finance', 'Verifier', 'Tries to disprove each figure before anyone trusts it.', 'diagnosis-verifier', 'car',
    { skin: skins[1], hair: 'bald', hairColor: '#5a3d2b', shirt: '#9fb7d9', tie: '#26456f', extra: 'glasses' }, 'verify number figure check sum'),
  A('sylvie', 'Sylvie', 'finance', 'Report writer', 'Writes the owner a two-minute report in plain words.', 'diagnosis-synthesiser', 'glider',
    { skin: skins[0], hair: 'long', hairColor: '#e2b15b', shirt: '#f09ab5', tie: '#9c2f55', extra: null }, 'write report explain owner'),

  A('remy', 'Remy', 'sales', 'Sales agent', 'Answers anything about sales and leads from the files.', 'company-advisor', 'glider',
    { skin: skins[3], hair: 'curly', hairColor: '#1f1410', shirt: '#f6a63c', tie: '#8a4b00', extra: null }, 'research find lead look up facts'),
  A('otto', 'Otto', 'sales', 'Site auditor', 'Runs the fixed checks on a lead’s website.', 'sales-auditor', 'jetpack',
    { skin: skins[0], hair: 'side', hairColor: '#4a2f1d', shirt: '#6fc7c2', tie: '#17605c', extra: 'cap' }, 'website site audit speed page'),
  A('scout', 'Scout', 'sales', 'Scorer', 'Scores how good a fit each lead is.', 'sales-scorer', 'run',
    { skin: skins[1], hair: 'pigtails', hairColor: '#a3341f', shirt: '#ffd166', tie: '#b25a00', extra: null }, 'score rank best lead'),
  A('dara', 'Dara', 'sales', 'Drafter', 'Writes one short, honest first message.', 'sales-drafter', 'car',
    { skin: skins[4], hair: 'bun', hairColor: '#120c0a', shirt: '#ff8fa3', tie: '#a01d3c', extra: 'glasses' }, 'message email write draft outreach'),
  A('rita', 'Rita', 'sales', 'Reviewer', 'Says if a draft is ready or needs another go.', 'sales-reviewer', 'glider',
    { skin: skins[5], hair: 'bob', hairColor: '#6b4a8a', shirt: '#c5b4f0', tie: '#4f3a8a', extra: null }, 'review tone ready'),
  A('felix', 'Felix', 'sales', 'Follow-up planner', 'Picks when to follow up once, or not at all.', 'sales-followup-planner', 'jetpack',
    { skin: skins[2], hair: 'quiff', hairColor: '#20201f', shirt: '#8bd17c', tie: '#2c6b1e', extra: null }, 'follow up follow-up remind when date'),

  A('reggie', 'Reggie', 'reports', 'Reports agent', 'Makes any report from the files.', 'company-advisor', 'car',
    { skin: skins[3], hair: 'afro', hairColor: '#1a1210', shirt: '#5b9bf0', tie: '#163f86', extra: 'beard' }, 'weekly monthly report sales numbers'),
  A('quinn', 'Quinn', 'reports', 'Quality keeper', 'Keeps the log of what was sent back and why.', 'bi-quality-agent', 'run',
    { skin: skins[5], hair: 'bob', hairColor: '#d96b2b', shirt: '#a5dcf5', tie: '#1f6f94', extra: 'glasses' }, 'quality log mistake'),
  A('paige', 'Paige', 'reports', 'Publisher', 'Turns a checked report into a page and a PDF.', 'bi-publish-agent', 'jetpack',
    { skin: skins[2], hair: 'wavy', hairColor: '#33201a', shirt: '#ffb74d', tie: '#8c4300', extra: 'bow' }, 'publish pdf page send'),
  A('alma', 'Alma', 'reports', 'Alert watcher', 'Drafts a short alert when a number jumps.', 'bi-alert-agent', 'jetpack',
    { skin: skins[1], hair: 'ponytail', hairColor: '#5c2a4a', shirt: '#ff7f6b', tie: '#8f1f12', extra: null }, 'alert drop jump warning unusual stock'),
  A('rhea', 'Rhea', 'reports', 'Review packer', 'Builds the monthly pack with ideas to try.', 'bi-review-pack-agent', 'glider',
    { skin: skins[4], hair: 'curly', hairColor: '#3b1d12', shirt: '#f7d774', tie: '#7d5b00', extra: null }, 'pack month compare ideas'),
  A('tess', 'Tess', 'reports', 'Test runner', 'Runs practice reports that can never be sent.', 'bi-test-report-agent', 'run',
    { skin: skins[0], hair: 'bun', hairColor: '#8b5a2b', shirt: '#b4e2a8', tie: '#356b28', extra: 'cap' }, 'test practice try'),

  A('ivy', 'Ivy', 'frontdesk', 'Front desk agent', 'Writes replies to customers from what the business has written down.', 'company-advisor', 'run',
    { skin: skins[2], hair: 'long', hairColor: '#1c1412', shirt: '#f58fb8', tie: '#8f2458', extra: 'headset' }, 'customer reply answer booking book question'),

  A('hana', 'Hana', 'hr', 'HR agent', 'Helps with hiring, first weeks and people’s problems.', 'company-advisor', 'car',
    { skin: skins[0], hair: 'bob', hairColor: '#191414', shirt: '#ff9e9e', tie: '#a12f3f', extra: 'glasses' }, 'hire hiring candidate job interview'),
  P('omar', 'Omar', 'hr', 'First-week guide', 'Will help new people settle in.', 'glider',
    { skin: skins[3], hair: 'short', hairColor: '#120d0b', shirt: '#87c9f0', tie: '#1c5682', extra: 'beard' }, 'onboard welcome holiday leave team'),
  A('milo', 'Milo', 'marketing', 'Marketing agent', 'Says what each advert brings in, and plans the next.', 'company-advisor', 'jetpack',
    { skin: skins[1], hair: 'spiky', hairColor: '#f0c24b', shirt: '#3fc1c9', tie: '#0f6b72', extra: null, gear: ['ideasboard'] }, 'campaign plan offer launch ad'),
  P('cleo', 'Cleo', 'marketing', 'Content maker', 'Will draft posts for a person to approve.', 'car',
    { skin: skins[4], hair: 'curly', hairColor: '#20130f', shirt: '#ffcf56', tie: '#c7502b', extra: 'bow' }, 'post social content caption photo'),
  A('ines', 'Ines', 'invoice', 'Invoices agent', 'Says what is billed, paid, pending and late.', 'company-advisor', 'run',
    { skin: skins[5], hair: 'long', hairColor: '#7a3b1d', shirt: '#cbb994', tie: '#5b4422', extra: null }, 'invoice bill create'),
  P('penn', 'Penn', 'invoice', 'Invoice chasing, junior', 'Will draft kind reminders for late payments.', 'car',
    { skin: skins[2], hair: 'short', hairColor: '#6e4a2c', shirt: '#9ad0b5', tie: '#23604a', extra: 'cap', pack: '#a65fd4', junior: true, gear: ['backpack', 'lanyard', 'clock'] }, 'late overdue payment chase reminder'),
  // Dash carries finished work to the Outcome hall (ADR-0055): built, on the company site.
  A('dash', 'Dash', 'townhall', 'Carrier', 'Carries every finished piece of work to the Outcome hall. Moves it only: never changes it.', null, 'run',
    { skin: skins[3], hair: 'quiff', hairColor: '#241410', shirt: '#f2b60c', tie: '#7a4a00', pants: '#7a1f14', extra: ['cap'], accent: '#e8333a', scale: 1.62 }, 'outcome result finished deliver carry'),
  // ---- newer townsfolk. None of them is built yet, so each is `planned`. `gear` is the outfit (people.js). --------
  W('fern', 'Fern', 'townhall', 'File Sorter', 'Reads each new file and suggests the right building. Asks you when unsure.', 'run',
    { skin: skins[1], hair: 'bob', hairColor: '#8a3f22', shirt: '#1a46e0', tie: '#ffffff', pants: '#16256b', extra: 'roundglasses', gear: ['sortcap', 'satchel'], scale: 1.62 }, 'sort file folder document inbox'),
  P('ambrose', 'Ambrose', 'townhall', 'Advisor', 'Will offer one idea at a time from his stall in the park. You decide.', 'run',
    { skin: skins[2], hair: 'short', hairColor: '#e9e6df', shirt: '#7a1fd6', tie: '#ffe23a', pants: '#35146b', extra: 'moustache', gear: ['strawhat', 'apron', 'bulb'], scale: 1.62 }, 'advice idea suggest improve'),
  W('gigi', 'Gigi', 'frontdesk', 'Guide', 'Walks you to the place you ask about and explains it. Waits near the entrance.', 'run',
    { skin: skins[4], hair: 'ponytail', hairColor: '#140d0a', shirt: '#ff1a8c', tie: '#ffffff', pants: '#7a0b45', extra: null, gear: ['guideflag', 'badge'], scale: 1.62 }, 'where how guide help show'),
  W('pip', 'Pip', 'frontdesk', 'Courier', 'Carries parcels of work between the Courier posts, with a record of each.', 'run',
    { skin: skins[0], hair: 'short', hairColor: '#5a321c', shirt: '#ffb400', tie: '#8a4b00', extra: ['cap', 'freckles'], accent: '#e8333a', pants: '#2f4a7a' }, 'courier parcel deliver send between'),
  P('mira', 'Mira', 'townhall', 'Agent Maker', 'Will make a new agent for a company, after the quote is paid. Her workshop is at the front of town.', 'run',
    { skin: skins[2], hair: 'bun', hairColor: '#4a2b63', shirt: '#22b8c9', tie: '#0d5f6b', pants: '#123f55', extra: 'glasses', accent: '#ffd23f', gear: ['apron'] }, 'new agent make build workshop quote'),
  P('bea', 'Bea', 'frontdesk', 'Feedback Collector', 'Will collect what you think of the town. Feedback is shared with AK, who runs this app.', 'run',
    { skin: skins[3], hair: 'curly', hairColor: '#2a1710', shirt: '#b98cff', tie: '#4f3a8a', extra: 'bow', accent: '#ffd23f', gear: ['sugbox'] }, 'feedback opinion complain idea'),
  A('suki', 'Suki', 'support', 'Support agent', 'Says what customers complain about, and drafts the reply.', 'company-advisor', 'car',
    { skin: skins[5], hair: 'bob', hairColor: '#1b1720', shirt: '#7ed04a', tie: '#2c6b1e', extra: 'headset', gear: ['heartpin'] }, 'support ticket question customer problem'),
  P('tilly', 'Tilly', 'support', 'Support triage, junior', 'Will label each question: now, soon or later.', 'run',
    { skin: skins[2], hair: 'pigtails', hairColor: '#40241a', shirt: '#c9ee8f', tie: '#4b7a1f', extra: null, pack: '#ff7f6b', junior: true, gear: ['backpack', 'lanyard', 'tags'] }, 'triage urgent label'),
  A('lena', 'Lena', 'legal', 'Legal agent', 'Reads contracts and says what a person must decide.', 'company-advisor', 'car',
    { skin: skins[3], hair: 'bun', hairColor: '#9b9aa3', shirt: '#e9e4ee', tie: '#a23b62', extra: 'glasses', gear: ['robe', 'gavel'] }, 'contract law legal compliance rule policy'),
  P('noor', 'Noor', 'legal', 'Contract keeper', 'Will keep contracts in order and note their end dates.', 'run',
    { skin: skins[1], hair: 'long', hairColor: '#241410', shirt: '#f2a7c0', tie: '#8f2458', extra: 'scarf', accent: '#6b4fc0', gear: ['lawbook'] }, 'renewal clause signature'),
  A('gus', 'Gus', 'it', 'IT agent', 'Checks access, backups and systems.', 'company-advisor', 'jetpack',
    { skin: skins[0], hair: 'spiky', hairColor: '#3a2620', shirt: '#6b77b8', tie: '#2f3550', extra: 'glasses', gear: ['hood', 'laptop'] }, 'computer password access laptop backup'),
  P('cody', 'Cody', 'it', 'Connector', 'Will plug the team’s tools together, with your permission each time.', 'run',
    { skin: skins[4], hair: 'short', hairColor: '#120d0b', shirt: '#ff9a3d', tie: '#8c4300', extra: 'beard', gear: ['toolbelt', 'plug'], pants: '#4a5a72' }, 'connect plug integration api sync'),
  P('ada', 'Ada', 'it', 'Automation Builder', 'Will build small machines: preview, dry run, your approval, and undo.', 'glider',
    { skin: skins[2], hair: 'curly', hairColor: '#b5482a', shirt: '#ffd84a', tie: '#7d5b00', extra: 'freckles', pants: '#3f6fc4', gear: ['overalls', 'blueprint'] }, 'automate automation workflow machine'),
  A('priya', 'Priya', 'procurement', 'Procurement agent', 'Compares suppliers and quotes by their full cost.', 'company-advisor', 'car',
    { skin: skins[3], hair: 'long', hairColor: '#17100d', shirt: '#c98a4b', tie: '#5c3b17', extra: null, hat: '#f7f3ea', gear: ['hardhat', 'hivis'] }, 'supplier order buy purchase quote price'),
  P('bo', 'Bo', 'procurement', 'Order checker', 'Will check that what arrived is what was ordered.', 'run',
    { skin: skins[5], hair: 'buzz', hairColor: '#6e4a2c', shirt: '#8fb0d6', tie: '#26456f', extra: 'cap', accent: '#a8702c', gear: ['carton'] }, 'delivery stock arrived'),
  P('tam', 'Tam', 'hr', 'Training agent', 'Will hold short lessons for the others in the park.', 'run',
    { skin: skins[4], hair: 'buzz', hairColor: '#17100d', shirt: '#e3101f', tie: '#ffffff', extra: 'cap', accent: '#e3101f', pants: '#2a2c3d', gear: ['whistle', 'pointer', 'stripes'], scale: 1.62 }, 'train training lesson teach learn'),
  P('sam', 'Sam', 'hr', 'Scheduling, junior', 'Will find times that suit everyone.', 'run',
    { skin: skins[1], hair: 'side', hairColor: '#c8702f', shirt: '#ffc2d1', tie: '#a12f3f', extra: null, pack: '#4aa8ff', junior: true, gear: ['backpack', 'lanyard', 'calendar'] }, 'schedule calendar meeting appointment rota'),
  P('nell', 'Nell', 'marketing', 'Competitor Analyst', 'Will watch what competitors show in public. In Marketing, because it feeds the campaign ideas.', 'glider',
    { skin: skins[0], hair: 'wavy', hairColor: '#d98a2b', shirt: '#c7a36a', tie: '#6b4a1f', extra: null, gear: ['binoculars', 'trench'] }, 'competitor rival compare market watch'),
  P('dot', 'Dot', 'invoice', 'Data entry, junior', 'Will type numbers from papers into the right places.', 'run',
    { skin: skins[4], hair: 'bun', hairColor: '#1a1210', shirt: '#a5dcf5', tie: '#1f6f94', extra: 'glasses', pack: '#ffcf45', junior: true, gear: ['backpack', 'lanyard', 'keyboard'] }, 'enter type data copy'),
  P('robin', 'Robin', 'sales', 'Research, junior', 'Will help Remy by gathering public facts and noting where each came from.', 'run',
    { skin: skins[3], hair: 'quiff', hairColor: '#1f1410', shirt: '#ffc27a', tie: '#b25a00', extra: 'freckles', pack: '#2fae7d', junior: true, gear: ['backpack', 'lanyard', 'magnifier'] }, 'gather source background'),
  A('kofi', 'Kofi', 'inventory', 'Inventory agent', 'Says what runs out, what does not sell and what to order.', 'company-advisor', 'car',
    { skin: skins[4], hair: 'afro', hairColor: '#140d0a', shirt: '#35b8a6', tie: '#0f5f56', extra: 'beard', gear: ['scanner'] }, 'stock inventory count scan shelf'),
  P('mina', 'Mina', 'inventory', 'Stock counter, junior', 'Will count the shelves and note any difference.', 'run',
    { skin: skins[5], hair: 'ponytail', hairColor: '#d9a13f', shirt: '#ffd166', tie: '#b25a00', extra: 'bow', accent: '#35b8a6', junior: true, gear: ['lanyard', 'crate'] }, 'count box crate delivery'),
  A('opal', 'Opal', 'operations', 'Operations agent', 'Says where work gets stuck, and writes the steps.', 'company-advisor', 'glider',
    { skin: skins[2], hair: 'long', hairColor: '#5a2a3a', shirt: '#8d9bb5', tie: '#2f3550', extra: 'headset', gear: ['checkboard'] }, 'operations checklist handover daily process'),
  P('hugo', 'Hugo', 'operations', 'Site helper', 'Will note what needs fixing around the place and who should know.', 'run',
    { skin: skins[0], hair: 'side', hairColor: '#9a5a2a', shirt: '#ff8a3c', tie: '#8c3b00', extra: 'moustache', hat: '#2f9e78', gear: ['beret', 'radio'] }, 'repair fix facility site maintenance'),
];

// Invented businesses. None of these exist in the real system.
export const CLIENTS = ['Blue Fern Cafe', 'Oak & Thread', 'Sunny Side Dental', 'Pebble Toys', 'Harbour Bikes', 'Little Loaf Bakery', 'Mango Lane', 'North Star Gym', 'Willow Salon', 'Copper Kettle'];

export const YES = ['On it!', 'On my way!', 'Leave it with me!', 'Got it, going now!', 'Sure thing, off I go!', 'Consider it done!', 'Right away!'];

// A step: who, what it is called in the list, what it looks like while working (doing),
// thoughts at the desk, seconds at the desk, and how the caller asks for it.
// Each `ask` is caller, answerer, caller; the answerer closes with a YES line.
// {me} caller, {you} answerer, {client}, {n} and {m} small numbers.
const S = (agent, label, doing, secs, ask, thoughts = []) => ({ agent, label, doing, secs, ask, thoughts });

export const TEMPLATES = [
  {
    id: 'diagnosis', domain: 'finance', title: 'Money check-up for {client}', why: 'The owner wants to know where money is leaking.',
    result: 'A two-minute report: what we saw, what is uncertain, what to check next.',
    steps: [
      S('ana', 'Find the problems', 'reading six months of records for {client}', 24, [
        ['{you}, {client} sent their books.', 'Ooh, what are we looking for?', 'The {n} strongest problems. Only real ones.'],
        ['Got a minute for {client}?', 'Always. Is it the sales file?', 'Sales and costs. Find the cause, not the symptom.'],
      ], ['Why did March dip?', 'Costs rose, prices did not', 'This gap needs a note']),
      S('connie', 'Remove double counting', 'checking that no money is counted twice', 16, [
        ['{you}, I found {n} problems.', 'Do any of them overlap?', 'Two might count the same money.'],
        ['Findings are ready for you.', 'Same money in two places?', 'Maybe. Refunds and returns look alike.'],
      ], ['Same {n} orders, twice', 'Merged into one']),
      S('charlie', 'Argue the opposite', 'looking for another explanation', 17, [
        ['Your favourite part, {you}.', 'I get to disagree?', 'With all {n} of them, please.'],
        ['Can you poke holes in this?', 'Could it just be the season?', 'That is what I want you to test.'],
      ], ['Could be the holidays', 'No, it holds up', 'What would prove me wrong?']),
      S('victor', 'Check every figure', 'working out each figure a second way', 20, [
        ['{n} findings survived me.', 'Then I will try to break them.', 'Start with the biggest number.'],
        ['One of these looks shaky.', 'Which record is behind it?', 'Row {m}. See if you get the same.'],
      ], ['Second route agrees', 'Row {m} checks out', 'This one needs more data']),
      S('sylvie', 'Write the report', 'writing it up in plain words', 20, [
        ['All verified. Over to you, {you}.', 'How long should it be?', 'Two minutes to read. Plain words.'],
        ['Figures are safe to use now.', 'Anything still uncertain?', 'One. Say so clearly.'],
      ], ['Shorter sentence', 'Most valuable first', 'No promises']),
    ],
    report: [['Report for {client} is ready, boss.', 'What is the headline?', 'Two leaks, and one thing to check.', 'Lovely work, {you}.']],
  },
  {
    id: 'outreach', domain: 'sales', title: 'First message to {client}', why: 'Their website has a problem we could fix.',
    result: 'One short, honest first message.', needsOk: 'Send the first message to {client}', okBy: 'dara',
    preview: 'Hello, your booking page took {m} seconds to open on a phone. We can fix that. Reply STOP and we won’t write again.',
    steps: [
      S('remy', 'Read their pages', 'reading {client}’s public pages', 18, [
        ['{you}, new lead: {client}.', 'What do we know so far?', 'Only their website. Facts only, please.'],
        ['Can you look into {client}?', 'Public pages only, right?', 'Right. Note the page for each fact.'],
      ], ['Open until six', 'They book by phone', 'Source noted']),
      S('otto', 'Check their website', 'running the site checks', 14, [
        ['Facts are in. Check their site?', 'Is it slow?', 'Felt slow to me. You measure it.'],
        ['{you}, one website to test.', 'Phone version too?', 'Especially the phone version.'],
      ], ['{m} seconds to load', 'No booking button']),
      S('scout', 'Score the lead', 'scoring the fit', 10, [
        ['{n} checks failed over here.', 'Ouch. Good fit for us then?', 'You tell me. Give it a score.'],
      ], ['Good city, good fit']),
      S('dara', 'Write a draft', 'writing one short message', 18, [
        ['{client} scored well.', 'What should I write about?', 'The slow booking page. Just that.'],
        ['Time for a first message.', 'Friendly and short?', 'And with an easy way to say no.'],
      ], ['No pressure words', 'One problem only', 'Say it simply']),
      S('rita', 'Review the draft', 'reading the draft like a stranger would', 13, [
        ['Fresh draft for you, {you}.', 'Does it promise anything?', 'Nothing we cannot show.'],
        ['Can you read this one cold?', 'Sure. How long is it?', 'Four lines. Be strict.'],
      ], ['Clear', 'Every claim has a source']),
    ],
    report: [['Draft for {client} is ready.', 'Has it gone out?', 'No. It waits for the OK.', 'Good. That is the rule.']],
  },
  {
    id: 'followup', domain: 'sales', title: 'When to follow up', why: '{n} leads have not replied yet.',
    result: 'A date for each lead, or none if they said no.',
    steps: [S('felix', 'Pick the dates', 'checking who replied and who said no', 20, [
      ['{you}, {n} leads went quiet.', 'Did anyone say no?', 'One did. Leave that one alone.'],
      ['Should we nudge {client}?', 'When did we last write?', 'Nine days ago.'],
    ], ['A week later is polite', 'This one said no: none'])],
    report: [['Follow-up dates are set.', 'Not too pushy?', 'Once each, a week apart.', 'Perfect.']],
  },
  {
    id: 'weekly', domain: 'reports', title: 'Weekly report for {client}', why: 'It is report day for this shop.',
    result: 'A checked weekly report as a page and a PDF.', needsOk: 'Send the weekly report to {client}', okBy: 'paige',
    preview: 'Orders went up a little, returns went down. Two products may run out this week. Full page and PDF attached.',
    steps: [
      S('reggie', 'Draft the report', 'writing the week up from the numbers', 22, [
        ['{you}, it is report day.', 'Which shop first?', '{client}. Every number needs a source.'],
        ['Weekly for {client}, please.', 'Same layout as last week?', 'Yes, with stock at the top.'],
      ], ['Orders up {n}%', 'Returns are down', 'Stock looks thin']),
      S('quinn', 'Log the quality', 'writing down what was sent back and why', 12, [
        ['Draft is through the checks.', 'Did anything bounce?', 'One number. It is fixed now.'],
        ['Can you log this one, {you}?', 'How many tries?', 'Two. The reason is in the file.'],
      ], ['One retry, fixed']),
      S('paige', 'Make the page and PDF', 'laying out the page and the PDF', 16, [
        ['Report is clean, {you}.', 'Page and PDF?', 'Both. Do not send it yet.'],
        ['Ready to lay this out?', 'Always. How many pages?', 'Two. Keep the chart big.'],
      ], ['Bigger chart', 'PDF is ready']),
    ],
    report: [['{client}’s weekly is ready.', 'Sent?', 'Not without the OK.', 'Good, let us wait.']],
  },
  {
    id: 'alert', domain: 'reports', title: 'Something jumped at {client}', why: 'A number moved more than it should.',
    result: 'A short alert that says what changed and by how much.',
    steps: [
      S('alma', 'Draft the alert', 'comparing today with a normal day', 15, [
        ['{you}, returns jumped at {client}.', 'Since when?', 'This morning. What changed?'],
        ['Is {client} out of stock?', 'Let me look. Which item?', 'The one that sells the most.'],
      ], ['Twice a normal day', 'Cause: no data yet']),
      S('vera', 'Check it', 'comparing the alert with the rule', 12, [
        ['Can you check my alert?', 'Which rule tripped?', 'Returns above the limit.'],
      ], ['The rule matches']),
    ],
    report: [['It was a real jump, boss.', 'Do we know why?', 'Not yet, and the note says so.', 'Honest. I like it.']],
  },
  {
    id: 'pack', domain: 'reports', title: 'Monthly pack for {client}', why: 'The month closed and they like to compare.',
    result: 'This month next to last month, with ideas as drafts only.',
    steps: [S('rhea', 'Build the pack', 'putting two months side by side', 24, [
      ['{you}, month end for {client}.', 'Compare with last month?', 'Yes, and add {n} ideas to try.'],
      ['Could you do a monthly pack?', 'Win-back ideas too?', 'As drafts. Nothing goes out.'],
    ], ['Repeat buyers up', 'Idea: cart reminder'])],
    report: [['The monthly pack is done.', 'Any nice surprise?', 'More people came back.', 'That makes my day.']],
  },
  {
    id: 'practice', domain: 'reports', title: 'Practice report', why: 'We changed the layout and want to try it safely.',
    result: 'A practice report. Practice reports can never be sent.',
    steps: [S('tess', 'Run the practice', 'running a practice report', 18, [
      ['{you}, can you try the new layout?', 'With made-up data?', 'Always, for practice.'],
    ], ['Looks fine on a phone', 'Try it with no orders'])],
    report: [['Practice run went well.', 'Anything broken?', 'One label. I noted it.', 'Good catch.']],
  },
  {
    id: 'plan', domain: 'townhall', title: 'Plan the week', why: 'A new goal came in and needs splitting up.',
    result: 'A checked plan with one owner for each step.',
    steps: [
      S('maya', 'Make the plan', 'splitting the goal into steps', 16, [
        ['{you}, a new goal just came in.', 'Big or small?', 'Big. Split it into {n} steps.'],
      ], ['Who is free?', 'This before that']),
      S('wes', 'Do the first step', 'finishing the first piece', 18, [
        ['{you}, are you free?', 'Just playing. What is up?', 'First step of the plan. It is yours.'],
        ['I have a neat little job.', 'My favourite size.', 'Write the summary, one page.'],
      ], ['One page, no more', 'Does this answer it?']),
      S('vera', 'Check it', 'checking it against what was asked', 13, [
        ['Done. Will you check it?', 'What did they ask for?', 'It is on the first line.'],
        ['Fresh eyes needed, {you}.', 'I have two. Send it.', 'Be picky!'],
      ], ['Asked for three, got three', 'All there']),
    ],
    report: [['First step is checked.', 'On time?', 'Early, actually.', 'Ice cream for everyone.']],
  },
  {
    id: 'reply', domain: 'frontdesk', title: 'A customer question', why: 'A customer asked {client} about a booking.',
    result: 'A friendly reply taken from the business’s own notes.', needsOk: 'Send the reply to a customer of {client}', okBy: 'ivy',
    preview: 'Hello! Yes, we are open on Saturday from ten to four. Would half past eleven suit you?',
    steps: [S('ivy', 'Draft the reply', 'looking it up in {client}’s notes', 16, [
      ['{you}, a customer is asking.', 'What do they need?', 'Is Saturday open at {client}?'],
      ['Someone wants to book.', 'Which day?', 'Saturday morning, if it is free.'],
    ], ['Saturday, ten to four', '11:30 is free'])],
    report: [['The reply is written.', 'From our own notes?', 'Every word. It waits for the OK.', 'Thank you, {you}.']],
  },
  {
    id: 'inbox', domain: 'frontdesk', title: 'Sort the morning messages', why: 'Messages piled up overnight at {client}.',
    result: 'Messages sorted: answers ready, and the tricky ones for a person.',
    steps: [S('ivy', 'Sort the messages', 'sorting messages into easy and tricky', 18, [
      ['{n} messages came in overnight.', 'Any complaints?', 'One. That goes to a person.'],
    ], ['This one needs a person', 'Same question again'])],
    report: [['Inbox is sorted.', 'Anything tricky?', 'One complaint, for a person.', 'Right call.']],
  },
  {
    id: 'hiring', domain: 'hr', title: 'Shortlist for {client}', why: 'They are hiring and {m} people applied.',
    result: 'A shortlist with a reason for each. A person decides.',
    steps: [
      S('hana', 'Read the applications', 'reading each application twice', 19, [
        ['{you}, {m} people applied.', 'What matters most?', 'Weekend hours and kindness.'],
        ['Can you read some applications?', 'Shortlist of three?', 'Three, with a reason for each.'],
      ], ['Great with people', 'Free at weekends']),
      S('omar', 'Prepare the first week', 'planning a gentle first week', 15, [
        ['We may have someone new soon.', 'Shall I plan a first week?', 'Yes. Make it a kind one.'],
      ], ['Day one: meet everyone', 'Day two: the tills']),
    ],
    report: [['Shortlist is ready, boss.', 'Who do you pick?', 'I do not. A person does.', 'Well said.']],
  },
  {
    id: 'campaign', domain: 'marketing', title: 'Spring idea for {client}', why: 'They want more weekday visitors.',
    result: 'A small campaign plan and one post.', needsOk: 'Publish one post for {client}', okBy: 'cleo',
    preview: 'Quiet Tuesdays are our favourite. Come by between two and four, the good table is free.',
    steps: [
      S('milo', 'Plan the campaign', 'matching ideas to quiet days', 18, [
        ['{you}, {client} has quiet Tuesdays.', 'Shall we fill them?', 'With one small, honest idea.'],
        ['Need a spring idea.', 'For the whole month?', 'Two weeks. Keep it small.'],
      ], ['Tuesday, two to four', 'One idea is enough']),
      S('cleo', 'Draft the post', 'writing a post and picking a photo', 16, [
        ['The plan is Tuesday afternoons.', 'What is the mood?', 'Cosy. Not shouty.'],
        ['Over to you for the words.', 'Any must-haves?', 'The time and a smile.'],
      ], ['Too shouty', 'There. Cosy']),
    ],
    report: [['One post is drafted.', 'Is it live?', 'No, it waits for the OK.', 'Good.']],
  },
  {
    id: 'invoicing', domain: 'invoice', title: 'Match the payments', why: '{m} payments came in and need a home.',
    result: 'Payments matched to invoices, with the odd ones listed.',
    steps: [
      S('ines', 'Match the payments', 'matching payments to invoices', 18, [
        ['{you}, payments came in.', 'Do they all have a name?', '{n} do not. Can you match them?'],
      ], ['Same amount, same day', 'This one is odd']),
      S('penn', 'List what is late', 'listing what is still unpaid', 14, [
        ['All matched but {n}.', 'Are those late?', 'Two of them. List them for me?'],
      ], ['Nine days late', 'Paid yesterday, nice']),
    ],
    report: [['Payments are matched.', 'Anyone late?', 'Two. They are on the list.', 'Good to know.']],
  },
  {
    id: 'reminder', domain: 'invoice', title: 'A kind reminder', why: 'One invoice at {client} is nine days late.',
    result: 'A kind reminder.', needsOk: 'Send a payment reminder for {client}', okBy: 'penn',
    preview: 'Hello, a small reminder that invoice {m} was due last week. If it is already on its way, thank you.',
    steps: [S('penn', 'Draft the reminder', 'finding kind words', 15, [
      ['{you}, one invoice is late.', 'How late?', 'Nine days. Be kind about it.'],
      ['Can you nudge {client}?', 'First reminder?', 'The first. Gentle, please.'],
    ], ['Friendlier', 'Say thank you'])],
    report: [['Reminder is drafted.', 'Not too stern?', 'Very kind. It waits for the OK.', 'Lovely.']],
  },
  {
    id: 'tickets', domain: 'support', title: 'Open questions at {client}', why: '{m} customer questions are waiting.',
    result: 'Each question labelled, with answers drafted for a person.',
    steps: [
      S('tilly', 'Label the questions', 'labelling each question now, soon or later', 17, [
        ['{you}, {m} questions came in.', 'Which first?', 'The upset ones. Label them all.'],
      ], ['This one is urgent', 'Asked twice already']),
      S('suki', 'Share them out', 'matching each question to someone who knows', 15, [
        ['All labelled. {n} are urgent.', 'Who takes them?', 'You choose. Kind answers only.'],
      ], ['A person should see this', 'Easy one first']),
    ],
    report: [['The questions are sorted.', 'Any unhappy ones?', '{n}. They are on top for a person.', 'Well done.']],
  },
  {
    id: 'contract', domain: 'legal', title: 'Read a contract for {client}', why: 'A renewal date is coming up.',
    result: 'The dates and the unclear lines, for a person to decide.',
    steps: [
      S('noor', 'Find the dates', 'noting every date and notice period', 17, [
        ['{you}, {client} sent a contract.', 'When does it end?', 'That is what I need you to find.'],
      ], ['Renews on its own', 'Notice: {m} days']),
      S('lena', 'Check the clauses', 'reading the small print slowly', 20, [
        ['I found the dates.', 'Anything odd?', 'One line. Please read it closely.'],
      ], ['This line is unclear', 'A person decides this']),
    ],
    report: [['The contract notes are ready.', 'Can we sign?', 'That is for you, not me.', 'Quite right.']],
  },
  {
    id: 'access', domain: 'it', title: 'Set up a new laptop', why: 'Someone new starts soon.',
    result: 'A checklist of access to give, waiting for a person.',
    steps: [
      S('gus', 'Make the checklist', 'listing what the new person needs', 16, [
        ['{you}, someone starts Monday.', 'What do they need?', 'Email, files and the till.'],
      ], ['Only what they need', 'No shared passwords']),
      S('cody', 'Test the connections', 'checking that each tool answers', 15, [
        ['The list is done.', 'Shall I test the tools?', 'Yes. Change nothing yet.'],
      ], ['Plug in, test, unplug', '{n} of {n} answer']),
    ],
    report: [['The setup list is ready.', 'Did you change anything?', 'Nothing. It waits for a person.', 'Good.']],
  },
  {
    id: 'automation', domain: 'it', title: 'A little machine for {client}', why: 'The same list is copied by hand every week.',
    result: 'A small automation with a preview, a dry run, your approval and an undo.', needsOk: 'Switch on the new little machine for {client}', okBy: 'ada',
    sendLabel: 'Switch on (pretend), undo ready', sendDoing: 'switching it on, only pretend, with undo ready',
    preview: 'Preview: each Monday, copy last week’s orders into one list. Dry run: {m} rows, nothing changed. Undo: switch it off and the list is removed.',
    steps: [
      S('ada', 'Preview', 'drawing a preview of what it would do', 12, [
        ['{you}, can a machine do this list?', 'Likely. Preview first?', 'Preview, dry run, then we ask.'],
      ], ['Preview looks right']),
      S('ada', 'Dry run', 'doing a dry run that changes nothing', 12, [['Ready for the dry run?', 'Nothing will change.', 'Exactly. Go on.']], ['Dry run: nothing changed']),
    ],
    report: [['The machine passed its dry run.', 'Is it on?', 'Only if you say so. Undo stays ready.', 'Good.']],
  },
  {
    id: 'order', domain: 'procurement', title: 'Compare suppliers for {client}', why: 'Their packaging is running low.',
    result: 'Three quotes side by side. A person chooses.', needsOk: 'Send a price request to {n} suppliers for {client}', okBy: 'priya',
    preview: 'Hello, could you tell us your price and delivery time for {m} boxes? This is a request only, not an order.',
    steps: [
      S('priya', 'Compare the quotes', 'putting prices and delivery times side by side', 19, [
        ['{you}, boxes are running low.', 'Same supplier as before?', 'Compare {n}. Note delivery times.'],
      ], ['Cheaper, but slower', 'Ask about the minimum']),
      S('bo', 'Check the last order', 'counting what arrived last time', 13, [
        ['One thing to check, {you}.', 'The last delivery?', 'Yes. Did everything arrive?'],
      ], ['{m} of {m} arrived', 'One box dented']),
    ],
    report: [['The quotes are side by side.', 'Did we order?', 'No. Nothing without your OK.', 'Perfect.']],
  },
  {
    id: 'rivals', domain: 'marketing', title: 'What others offer near {client}', why: 'A new shop opened down the road.',
    result: 'What competitors show in public, with where it was seen.',
    steps: [S('nell', 'Look around', 'reading what competitors show in public', 18, [
      ['{you}, a new shop opened.', 'Near {client}?', 'Yes. Public things only, please.'],
    ], ['Their sign says {n}pm', 'Source noted'])],
    report: [['I had a good look round.', 'Anything sneaky?', 'No. Only what they show everyone.', 'Good.']],
  },
  {
    id: 'typing', domain: 'invoice', title: 'Type in the paper slips', why: '{m} paper slips piled up.',
    result: 'The numbers typed in, with unreadable ones listed.',
    steps: [S('dot', 'Type them in', 'typing each slip twice to be sure', 17, [
      ['{you}, {m} paper slips.', 'All today?', 'As many as you can. Flag the smudged ones.'],
    ], ['Is that a 1 or a 7?', 'Smudged. I will ask.'])],
    report: [['The slips are typed.', 'All of them?', 'All but {n} smudged ones.', 'Good to know.']],
  },
  {
    id: 'calendar', domain: 'hr', title: 'Find a time for the team', why: 'Everyone needs to meet next week.',
    result: 'Two times that suit everyone, for a person to pick.',
    steps: [S('sam', 'Find two times', 'looking for a gap everyone shares', 15, [
      ['{you}, the team needs to meet.', 'This week?', 'Next week. Offer two times.'],
    ], ['Tuesday at ten?', 'Not over lunch'])],
    report: [['I found two times.', 'Which one?', 'You pick. I do not book it myself.', 'Lovely.']],
  },
  {
    id: 'facts', domain: 'sales', title: 'Background on {client}', why: 'Remy wants a second pair of eyes.',
    result: 'Public facts with their sources.',
    steps: [S('robin', 'Gather the facts', 'collecting facts and their sources', 16, [
      ['{you}, can you help with {client}?', 'My first one!', 'Public pages. Note every source.'],
    ], ['Source: their own page', 'Ooh, a fact!'])],
    report: [['Robin’s facts are in.', 'Checked?', 'Each one has its source.', 'Nicely done.']],
  },
  {
    id: 'stockcount', domain: 'inventory', title: 'Count the stock at {client}', why: 'The shelf and the list may not agree.',
    result: 'What is running low, and where the count differs.',
    steps: [
      S('mina', 'Count the shelves', 'counting each shelf twice', 16, [
        ['{you}, shall we count?', 'Every shelf?', 'Every one. Write down what you see.'],
      ], ['Shelf {n}: all there', 'One box short?']),
      S('kofi', 'Check the list', 'scanning and comparing with the list', 17, [
        ['The count is done.', 'Does it match?', 'You scan, we will see.'],
      ], ['Beep. {m} in stock', 'Cups are running low']),
    ],
    report: [['The stock count is in.', 'Anything low?', '{n} things. They are listed for you.', 'Good to know.']],
  },
  {
    id: 'handover', domain: 'operations', title: 'Today’s handover at {client}', why: 'The next shift needs to know what is open.',
    result: 'A short handover note with anything still open.',
    steps: [
      S('hugo', 'Walk round', 'noting what needs attention', 15, [
        ['{you}, time for the rounds.', 'What am I looking for?', 'Anything broken or left open.'],
      ], ['A loose shelf', 'Lights all fine']),
      S('opal', 'Write the handover', 'ticking off the list and writing the note', 17, [
        ['I have my notes.', 'Anything urgent?', 'One. Please put it first.'],
      ], ['Tick, tick, tick', 'This one stays open']),
    ],
    report: [['The handover is written.', 'Anything open?', '{n} things, each with a name.', 'Very tidy.']],
  },
];

// Phone chats between friends who are both playing.
export const PHONE_CHATS = [
  ['Where are you?', 'By the pond. The ducks say hi.', 'Save me a spot!', 'Hurry, bread is running out.'],
  ['Did you see that flip?', 'I saw you land on your tie.', 'That was the plan!', 'Sure it was.'],
  ['Race you to the slide?', 'You always win.', 'Because I start early.', 'I knew it!'],
  ['Ice cream later?', 'Strawberry?', 'Is there another kind?', 'You are my best friend.'],
  ['Look up!', 'Why? Oh, a balloon!', 'I waved. It waved back.', 'Balloons do not wave.'],
  ['Are you on the swings?', 'Nearly touching the sky.', 'Can you see my house?', 'I can see your socks.'],
  ['We need a goalkeeper.', 'I have small hands.', 'And a big heart!', 'Fine. Two goals, tops.'],
  ['What was that noise?', 'I fell off the seesaw.', 'Are you all right?', 'My tie broke the fall.'],
  ['Dance practice tonight?', 'I only know one move.', 'Which one?', 'All of them, badly.'],
  ['How is the view up there?', 'Tiny. You look like an ant.', 'A handsome ant?', 'The most handsome.'],
  ['I lost my shoe.', 'Check the trampoline.', 'It is still bouncing.', 'Follow that shoe!'],
  ['Guess who smiled today.', 'Bruno? No way.', 'A whole second!', 'Write that down.'],
];
// Face to face.
export const CHATS = [
  ['Nice tie!', 'Thanks, it is my only one.', 'It suits you.', 'You have the same one.'],
  ['I counted the ducks.', 'How many?', 'They kept moving.', 'So, many.'],
  ['Do clouds ever land?', 'That is called fog.', 'Oh. That is clever.', 'I read it on a mug.'],
  ['My desk faces the park.', 'Mine too!', 'Everyone’s does.', 'Best town ever.'],
  ['Would you rather fly or drive?', 'Fly. No parking.', 'But no radio.', 'I hum.'],
  ['I had a dream about files.', 'Was it scary?', 'They were all in order.', 'Beautiful.'],
  ['Knock knock.', 'Who is there?', 'Invoice.', 'Invoice who? Paid!'],
  ['Did you hear the clock?', 'It is always right.', 'Twice a day?', 'No, that is a broken one.'],
  ['You have ice cream on you.', 'Where?', 'Everywhere.', 'It is a look.'],
];
export const SHOUTS = {
  slide: ['Wheee!', 'Again, again!', 'Coming through!'], swings: ['Higher!', 'I can see the sea!'], seesaw: ['Up!', 'My turn!', 'Hold on!'],
  carousel: ['So dizzy!', 'Faster!'], trampoline: ['Watch this!', 'Boing!', 'Double flip!'], football: ['Pass!', 'Over here!', 'Mine!', 'Nice one!'],
  goal: ['Goal!', 'Did you see that?', 'Yes!'], dance: ['I love this song!', 'Everybody!'], pond: ['Here, ducky!', 'One each!'], tag: ['You’re it!', 'Catch me!', 'Too slow!'],
  air: ['Woohoo!', 'Hello down there!', 'What a view!'], drive: ['Beep beep!', 'Sunday drive!'], wave: ['Hello, you!', 'Hi there!'], icecream: ['Yum.', 'Brain freeze!'],
};

// Made-up file names for the Files list in a building's card. Real files come with the login step.
export const FILES = {
  townhall: ['Weekly plan.docx', 'Team rota.xlsx', 'Meeting notes.txt'],
  finance: ['Sales ledger March.xlsx', 'Supplier costs.csv', 'Bank summary.pdf'],
  sales: ['Lead list.csv', 'First message draft.docx', 'Price sheet.pdf'],
  support: ['Open questions.csv', 'Answers we use.docx', 'Returns notes.pdf'],
  legal: ['Lease agreement.pdf', 'Supplier contract.docx', 'Privacy checklist.pdf'],
  it: ['Laptop list.xlsx', 'Backup report.txt', 'Access checklist.docx'],
  procurement: ['Quote for boxes.pdf', 'Order 0142.pdf', 'Delivery note.pdf'],
  reports: ['Weekly shop report.pdf', 'Monthly pack.pdf', 'Alert log.csv'],
  frontdesk: ['Opening hours.docx', 'Booking sheet.xlsx', 'Welcome note.txt'],
  hr: ['Job applications.pdf', 'First week plan.docx', 'Holiday calendar.xlsx'],
  marketing: ['Spring ideas.docx', 'Post calendar.xlsx', 'Photo list.csv'],
  invoice: ['Invoice 2041.pdf', 'Payments received.csv', 'Late list.xlsx'],
  inventory: ['Stock list.xlsx', 'Count sheet.csv', 'Low stock notes.txt'],
  operations: ['Daily checklist.docx', 'Handover notes.txt', 'Repair log.xlsx'],
  skyport: ['Flight log.txt', 'Jetpack checks.pdf'],
};
// The Advisor's ideas: a title and two short sentences.
export const IDEAS = [
  ['Send invoices the same day', 'Jobs that are billed the day they finish tend to be paid sooner. Penn could draft them for you to check.'],
  ['One list for supplier prices', 'Keeping quotes side by side makes a price rise easy to spot. Priya could keep the list.'],
  ['A note for quiet days', 'A small offer on the quietest weekday costs little to try. Milo could draft it.'],
  ['Read contract end dates early', 'A reminder a month before a renewal leaves time to decide. Noor could keep the dates.'],
  ['Answer the oldest question first', 'People who have waited longest are the most likely to give up. Tilly could put them on top.'],
];
// Tam's lessons: the topic, then what is said.
export const LESSONS = [
  ['Checking before sending', 'Today: check before you send.', 'Read it as the customer would.', 'If unsure, ask a person.'],
  ['Where a fact came from', 'Today: note your sources.', 'No source, no claim.', 'Say what you do not know.'],
  ['Kind replies', 'Today: kind and short.', 'One question, one answer.', 'Never promise what you cannot.'],
  ['Private things stay private', 'Today: privacy.', 'Share only what is needed.', 'When in doubt, leave it out.'],
];
// Who the newer people mostly work with, and how.
export const LINKS = {
  fern: [['pip', 'carries what belongs elsewhere'], ['maya', 'manager']], pip: [['fern', 'hands over files to move'], ['ivy', 'at the Front Desk']],
  gigi: [['ivy', 'greets customers beside her'], ['bea', 'passes on feedback']], bea: [['gigi', 'waits by the entrance'], ['ambrose', 'turns ideas into advice']],
  ambrose: [['boss', 'advises the boss'], ['maya', 'would plan an idea you like']], cody: [['gus', 'IT lead'], ['ada', 'her machines use his plugs']], ada: [['cody', 'connects the tools'], ['gus', 'IT lead']],
  nell: [['milo', 'turns findings into ideas'], ['cleo', 'drafts the posts']], tam: [['tilly', 'a regular pupil'], ['dot', 'a regular pupil']], suki: [['tilly', 'labels the questions'], ['ivy', 'Front Desk']],
  tilly: [['suki', 'her lead'], ['tam', 'teaches her']], lena: [['noor', 'keeps the contracts'], ['boss', 'decides with a person']], noor: [['lena', 'her lead'], ['priya', 'supplier contracts']],
  gus: [['cody', 'connects tools'], ['ada', 'builds machines']], priya: [['bo', 'checks deliveries'], ['lena', 'reads the contracts']], bo: [['priya', 'his lead'], ['pip', 'brings parcels']],
  kofi: [['mina', 'counts with him'], ['priya', 'orders what runs low']], mina: [['kofi', 'her lead'], ['tam', 'teaches her']], opal: [['hugo', 'does the rounds'], ['maya', 'shares the plan']], hugo: [['opal', 'his lead'], ['gus', 'for anything with a plug']],
  sam: [['hana', 'interview times'], ['tam', 'lesson times']], dot: [['ines', 'invoice numbers'], ['tam', 'teaches her']], robin: [['remy', 'whose research this helps'], ['tam', 'teaches the basics']],
};

export function fill(text, v) { return text.replace(/\{(\w+)\}/g, (m, k) => (v[k] ?? m)); }
