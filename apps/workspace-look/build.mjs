// Writes the sample pages in pages/ from made-up data: node apps/workspace-look/build.mjs
// The faces and building icons are the town's own (apps/town/js), read from there so they stay the same.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { AGENTS, DOMAINS } from "../town/js/data.js";

const here = new URL("./", import.meta.url);
const ui = readFileSync(new URL("../town/js/ui.js", here), "utf8");
const cut = (from, to) => ui.slice(ui.indexOf(from), ui.indexOf(to));
const HOUSES = new Function(`${cut("const HOUSES = {", "const house = ")}; return HOUSES;`)();
const townFace = new Function("AGENTS", "DOMAINS", "$", `const LOOKS = Object.fromEntries(AGENTS.map((a) => [a.id, a]));\n${cut("function face(id, small)", "// One small drawing per house")}; return face;`)(AGENTS, DOMAINS, (tag, p) => p.html);
const face = (id, big) => `<span class="face${big ? " big" : ""}">${townFace(id)}</span>`;

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
const n = (s) => `<bdi>${esc(s)}</bdi>`;

// ---- icons: ours, one stroke ------------------------------------------------------
const PATHS = {
  home: "M4 11l8-7 8 7M6 10v10h12V10M10 20v-5h4v5",
  box: "M4 8h16v12H4zM3 4h18v4H3zM10 12h4",
  search: "M11 4a7 7 0 1 1 0 14 7 7 0 0 1 0-14zM16 16l4 4",
  more: "M5 12h.01M12 12h.01M19 12h.01",
  chev: "M6 9l6 6 6-6",
  info: "M12 3a9 9 0 1 1 0 18 9 9 0 0 1 0-18zM12 11v5M12 8h.01",
  warn: "M12 4l9 16H3zM12 10v4M12 17h.01",
  lock: "M6 11h12v9H6zM9 11V8a3 3 0 0 1 6 0v3",
  check: "M5 13l4 4L19 7",
  clock: "M12 3a9 9 0 1 1 0 18 9 9 0 0 1 0-18zM12 7v5l3 2",
  send: "M4 12h15M13 6l6 6-6 6",
  down: "M12 4v11M7 10l5 5 5-5M5 20h14",
  open: "M14 4h6v6M20 4l-9 9M11 5H5v14h14v-6",
  pen: "M4 20l1-4L16 5l3 3L8 19zM14 7l3 3",
  move: "M3 7h7l2 2h9v10H3zM10 14h6M13 11l3 3-3 3",
  bin: "M5 7h14M9 7V4h6v3M7 7l1 13h8l1-13",
  plus: "M12 5v14M5 12h14",
  person: "M12 4a4 4 0 1 1 0 8 4 4 0 0 1 0-8zM4 20c1-4 4-6 8-6s7 2 8 6",
  clip: "M8 12l6-6a3 3 0 0 1 4 4l-8 8a5 5 0 0 1-7-7l8-8",
};
const i = (k) => `<svg class="i${k === "more" ? " fat" : ""}" viewBox="0 0 24 24" aria-hidden="true"><path d="${PATHS[k]}"/></svg>`;

// ---- departments and their buildings ---------------------------------------------
// [site slug, name, town id, shape]
const DEPTS = [
  ["hr", "HR", "hr", "gable"], ["finance", "Finance", "finance", "bank"], ["sales", "Sales", "sales", "shop"],
  ["customer_support", "Customer support", "support", "dome"], ["legal", "Legal/Compliance", "legal", "bank"], ["it", "IT", "it", "tower"],
  ["procurement", "Procurement", "procurement", "saw"], ["marketing", "Marketing", "marketing", "shop"], ["invoices", "Invoices", "invoice", "gable"],
  ["reports", "Reports", "reports", "tower"], ["front_desk", "Front desk", "frontdesk", "dome"], ["inventory", "Inventory", "inventory", "saw"],
  ["operations", "Operations", "operations", "gable"],
];
const DEPT = Object.fromEntries(DEPTS.map(([slug, name, town, shape]) => [slug, { slug, name, town, shape, color: DOMAINS[town].color }]));
DEPT.outcome = { slug: "outcome", name: "Outcome", town: null, shape: "glass", color: "#b87d00" };
const FOLDER = '<path d="M3 6h7l2 3h9v10H3z"/>';
const icon = (d) => d.town ? HOUSES[d.town] : FOLDER;
const WALL = "#fff6e6", SIDE = "#efe1c8", INK = "#2c2a3b", GLASS = "#bfe0f2";
const rect = (x, y, w, h, fill, rx = 0) => `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${rx}" fill="${fill}"/>`;
const path = (d, fill) => `<path d="${d}" fill="${fill}"/>`;
const win = (x, y, w = 14, h = 14) => rect(x, y, w, h, GLASS, 3) + rect(x + w / 2 - 1, y, 2, h, WALL);
const door = (x, c) => path(`M${x} 90V74a8 8 0 0 1 16 0v16z`, c);
const sign = (d, y) => `<circle cx="60" cy="${y}" r="13" fill="#fff" stroke="${d.color}" stroke-width="3"/><g transform="translate(${60 - 8.4} ${y - 8.4}) scale(.7)" fill="none" stroke="${INK}" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round">${icon(d)}</g>`;
const bush = (x) => `<circle cx="${x}" cy="85" r="7" fill="#6cb35a"/><circle cx="${x + 6}" cy="87" r="5" fill="#5aa04b"/>`;
function parts(d) {
  const c = d.color;
  switch (d.shape) {
    case "bank": return rect(22, 42, 76, 48, WALL) + path("M14 42L60 14l46 28z", c) + rect(16, 42, 88, 6, SIDE) + [30, 42, 70, 82].map((x) => rect(x, 52, 8, 34, SIDE, 2)).join("") + door(52, c) + rect(16, 87, 88, 5, SIDE) + sign(d, 34);
    case "shop": return rect(20, 30, 80, 60, WALL) + rect(16, 24, 88, 10, c, 4) + path("M18 50h84l-4 14H22z", c) + [30, 58, 86].map((x) => path(`M${x - 4} 50h10l-1 14h-10z`, "#fff")).join("") + rect(28, 68, 30, 18, GLASS, 3) + door(70, c) + sign(d, 34);
    case "dome": return path("M28 46a32 30 0 0 1 64 0z", c) + rect(58, 8, 4, 10, INK, 2) + rect(22, 46, 76, 44, WALL) + rect(18, 44, 84, 7, SIDE, 3) + win(30, 60) + win(76, 60) + door(52, c) + sign(d, 38);
    case "tower": return rect(34, 16, 52, 74, WALL) + rect(30, 12, 60, 10, c, 4) + rect(74, 2, 3, 10, INK) + rect(18, 54, 16, 36, SIDE) + rect(86, 62, 16, 28, SIDE) + rect(16, 50, 20, 6, c, 2) + rect(84, 58, 20, 6, c, 2) + [52, 66].flatMap((y) => [win(40, y, 14, 9), win(66, y, 14, 9)]).join("") + door(52, c) + sign(d, 35);
    case "saw": return rect(18, 46, 84, 44, WALL) + path("M18 46V26l28 20V26l28 20V26l28 20z", c) + rect(16, 44, 88, 6, SIDE) + rect(26, 62, 24, 28, SIDE, 2) + [68, 74, 80].map((y) => rect(26, y, 24, 2, WALL)).join("") + win(72, 62, 20, 14) + sign(d, 55);
    case "glass": return path("M20 90V44a40 30 0 0 1 80 0v46z", GLASS) + path("M20 44a40 30 0 0 1 80 0h-6a34 24 0 0 0-68 0z", c) + [40, 60, 80].map((x) => rect(x - 1, 46, 2, 44, "#fff")).join("") + rect(20, 66, 80, 2, "#fff") + rect(16, 87, 88, 5, c, 2) + sign(d, 40);
    default: return rect(24, 44, 72, 46, WALL) + path("M16 46L60 16l44 30v4H16z", c) + rect(80, 18, 8, 18, c) + win(32, 60) + win(74, 60) + door(52, c) + sign(d, 40);
  }
}
const building = (slug, cls = "") => `<svg ${cls ? `class="${cls}" ` : ""}viewBox="0 0 120 96" aria-hidden="true">${parts(DEPT[slug])}${rect(4, 90, 112, 4, "#cdbfa2", 2)}${bush(9)}${bush(102)}</svg>`;
const deptIcon = (slug) => `<svg class="i" viewBox="0 0 24 24" aria-hidden="true">${icon(DEPT[slug])}</svg>`;
const tag = (slug) => `<span class="tag d-${slug}">${deptIcon(slug)}${esc(DEPT[slug].name)}</span>`;

// ---- the town picture for sign in (its own file, served by the site) --------------
function townPicture() {
  const tree = (x, y, s = 1) => `<g transform="translate(${x} ${y}) scale(${s})"><rect x="-3" y="-18" width="6" height="18" fill="#8a6a45"/><circle cy="-30" r="18" fill="#6cb35a"/><circle cx="9" cy="-22" r="11" fill="#5aa04b"/></g>`;
  const cloud = (x, y) => `<g fill="#fff" transform="translate(${x} ${y})"><circle r="18"/><circle cx="22" cy="-8" r="22"/><circle cx="46" r="17"/><rect width="46" height="17"/></g>`;
  const house = (slug, x, y, s) => `<g transform="translate(${x} ${y}) scale(${s}) translate(-60 -94)">${parts(DEPT[slug])}</g>`;
  const person = (id, x, y, legs) => `<ellipse cx="${x + 33}" cy="${y + 90}" rx="24" ry="5" fill="#3b5a2a" opacity=".2"/><rect x="${x + 21}" y="${y + 62}" width="10" height="28" rx="4" fill="${legs}"/><rect x="${x + 35}" y="${y + 62}" width="10" height="28" rx="4" fill="${legs}"/><svg x="${x}" y="${y}" width="66" height="66" viewBox="0 0 48 48">${townFace(id).replace(/^<svg[^>]*><rect[^>]*\/>|<\/svg>$/g, "")}</svg>`;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 640 640" preserveAspectRatio="xMidYMax slice">${rect(0, 0, 640, 640, "#cfe8f5")}${cloud(70, 110)}${cloud(430, 70)}${cloud(330, 190)}
<circle cx="560" cy="150" r="34" fill="#ffd66b"/>
${path("M0 400C150 340 300 370 420 385S600 350 640 365V640H0z", "#b9dc93")}${path("M0 450h640v190H0z", "#a5d07e")}
${tree(30, 420, 1.3)}${tree(232, 400)}${tree(610, 420, 1.4)}${tree(420, 396, .9)}
${house("legal", 130, 436, 1.5)}${house("reports", 330, 424, 1.35)}${house("sales", 515, 440, 1.55)}
${path("M0 470h640v34H0z", "#e9ddc3")}${path("M290 504h60l40 136H250z", "#e9ddc3")}
${house("finance", 130, 604, 1.7)}${house("hr", 520, 606, 1.65)}
${person("dash", 290, 418, "#7a1f14")}${person("gigi", 248, 506, "#7a0b45")}${person("fern", 326, 532, "#16256b")}
${tree(16, 640, 1.5)}${tree(628, 636, 1.2)}</svg>`;
}

// ---- the frame of a signed-in page -------------------------------------------------
const COMPANY = "Shreeji Agro Foods & Cold Storage";
const MARK = '<svg viewBox="0 0 36 36" aria-hidden="true"><rect width="36" height="36" rx="10" fill="#2c2a3b"/><path d="M7 19l11-10 11 10z" fill="#ff7f6b"/><path d="M10 19h16v10H10z" fill="#fff6e6"/><path d="M15 29v-6h6v6z" fill="#2f9e78"/></svg>';
const link = (href, label, ico, o = {}) => `<li${o.cls ? ` class="${o.cls}"` : ""}><a href="${href}"${o.here ? ' aria-current="page"' : ""}>${ico}<span>${label}</span></a></li>`;
const item = (href, label, ico, cls = "") => `<li${cls ? ` class="${cls}"` : ""}><a href="${href}">${ico}${label}</a></li>`;
const head = (title, sheets) => `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<title>${esc(title)}</title>
${sheets.map((s) => `<link rel="stylesheet" href="${s}">`).join("\n")}
</head>`;
function page(title, body, o = {}) {
  const me = o.staff ? "Mohammed Ibrahim Qureshi" : "Asha Venkataraman";
  const count = (c) => c ? ` <span class="count">${c}<span class="sr"> waiting</span></span>` : "";
  return `${head(title, ["../look.css"])}
<body>
<a class="skip" href="#main">Skip to the page</a>
<header class="top">
<a class="brand" href="home.html">${MARK}<span>${esc(COMPANY)}</span></a>
<nav aria-label="Main"><ul class="nav">
${link("home.html", "Home", i("home"), { here: o.at === "home" })}
${link("outcome.html", "Outcome", i("box"), { here: o.at === "outcome" })}
${link("#guide", "Guide", face("gigi"), { cls: "m-only" })}
${link("#sorter", `Sorter<span class="d-wide"> inbox</span>${count(3)}`, face("fern"))}
${o.staff ? "" : link("people.html", "People", i("person"), { here: o.at === "people", cls: "d-only" })}
<li class="pop-li"><details class="pop"><summary>${i("more")}<span>More</span></summary><ul class="menu">
${o.staff ? "" : item("people.html", "People", i("person"), "m-only") + item("#changes", "Changes", i("clock")) + item("stop.html", "Stop agents", i("warn")) + item("ai-key.html", "AI key", i("lock"))}
${item("#maker", "Our agents", i("plus"))}${item("help.html", "Get help", i("info"))}${item("#feedback", "Give feedback", i("pen"))}${item("#town", "Agent Town", i("open"))}
</ul></details></li>
</ul></nav>
<form class="ask" role="search" method="get" action="#guide"><input type="search" name="q" aria-label="Ask the Guide" placeholder="Where is …? How do I …?"><button>Ask</button></form>
<details class="pop account nav-end"><summary><span class="avatar" aria-hidden="true">${me.split(" ").map((w) => w[0]).slice(0, 2).join("")}</span><span class="who">${esc(me.split(" ")[0])}</span><span class="sr"> account</span></summary><ul class="menu">
<li class="meta">${n(me)}</li>${item("#account", "My account", i("person"))}${item("#devices", "My devices", i("lock"))}<li><hr></li><li><form method="post" action="#"><button>${i("send")}Sign out</button></form></li></ul></details>
</header>
<main id="main">
${body}
</main>
</body>
</html>
`;
}

// ---- pieces ------------------------------------------------------------------------
/** A date in the person's words; the full one on hover and for screen readers. */
const when = (short, full, iso) => `<time datetime="${iso}" title="${full}"><span aria-hidden="true">${short}</span><span class="sr">${full}</span></time>`;
const today = (t) => when(`today, ${t}`, `23 December 2026, ${t} India time`, `2026-12-23T${t}+05:30`);
const yday = (t) => when(`yesterday, ${t}`, `22 December 2026, ${t} India time`, `2026-12-22T${t}+05:30`);
const older = (d, iso) => when(`${d} Dec`, `${d} December 2026`, iso);
const doc = (kind) => `<svg class="doc k-${kind}" viewBox="0 0 36 44" aria-hidden="true"><path class="sheet" d="M3 1h22l8 8v34H3z"/><path class="sheet" d="M25 1v8h8"/><rect class="band" x="0" y="23" width="30" height="13" rx="3"/><text x="15" y="32.5" text-anchor="middle">${kind.toUpperCase()}</text></svg>`;
const actions = (label, rows) => `<details class="pop"><summary class="icon">${i("more")}<span class="sr">Actions for ${esc(label)}</span></summary><ul class="menu">${rows}</ul></details>`;
const act = (ico, label, bad) => `<li><button${bad ? ' class="bad"' : ""}>${i(ico)}${label}</button></li>`;
const fileRow = ([kind, name, by, at, size]) => `<li>${doc(kind)}<div class="grow"><a class="name" href="#file">${n(name)}</a><span class="meta"><span>${n(by)}</span>${at}<span class="num">${size}</span></span></div>${actions(name, act("open", "Open") + act("down", "Download") + act("pen", "Rename") + act("move", "Move") + act("send", "Send to another department") + "<li><hr></li>" + act("bin", "Remove to the bin", true))}</li>`;
const notice = (kind, ico, text) => `<li class="notice ${kind}">${i(ico)}<p>${text}</p><form method="post" action="#"><button class="quiet">Dismiss</button></form></li>`;
const notices = (list, more) => `<ul class="notices" aria-label="Notices">${list}</ul>${more ? `<p class="more-note d-only"><a href="#changes">and ${more} more in Changes</a></p><p class="more-note m-only"><a href="#changes">and ${more + list.split("<li ").length - 2} more in Changes</a></p>` : ""}`;
const dropArea = (label, note, button = "Give it to the File Sorter") => `<form class="drop" method="post" action="#" enctype="multipart/form-data">
${face("fern", true)}<div><h2 id="drop-h">${label}</h2><p>${note} PDF, Word, Excel, CSV, text or pictures, 20 MB each.</p></div>
<input type="file" name="file" multiple required aria-labelledby="drop-h"><button class="go">${button}</button></form>`;
const agentLine = `<ul class="agents" aria-label="Agents at work"><li><a href="#guide">${face("gigi")}Guide</a></li><li><a href="#sorter">${face("fern")}File Sorter <span class="count">3<span class="sr"> waiting</span></span></a></li><li><a href="outcome.html">${face("dash")}Dash, carrier</a></li></ul>`;
const waitRow = (ico, title, meta, dept, button) => `<li>${ico}<div class="grow"><span class="name">${title}</span><span class="meta">${meta}</span></div>${tag(dept)}<a class="btn" href="#open">${button}</a></li>`;
const waiting = (staff) => `<section aria-labelledby="w"><div class="head"><h2 id="w">Waiting for you</h2><a href="#sorter">See all 6</a></div><ul class="list">
${waitRow(face("fern"), `File ${n("GSTR-2B नवंबर 2026.xlsx")} into Finance?`, `<span>File Sorter is sure</span>${today("09:12")}`, "finance", "Look")}
${staff ? "" : waitRow(face("fern"), "Is this a leave form or an offer letter?", `<span>File Sorter asks</span>${today("08:40")}`, "hr", "Answer")}
${waitRow(face("dash"), "Money waiting with 14 late customers", `<span>A result arrived</span>${yday("18:05")}`, "finance", "Read")}
${waitRow(i("send"), "Sales asks: what is the credit limit for Patel Traders?", `<span>Courier parcel</span>${yday("16:30")}`, "finance", "Open")}
</ul></section>`;

const COUNTS = { hr: [38, 1], finance: [1284, 2], sales: [412, 0], customer_support: [96, 0], legal: [57, 0], it: [23, 0], procurement: [141, 0], marketing: [64, 0], invoices: [2306, 0], reports: [88, 0], front_desk: [12, 0], inventory: [205, 1], operations: [73, 0] };
const houseCard = (slug) => `<li class="d-${slug}"><a class="house" href="${slug === "finance" ? "department.html" : "#d"}"><span class="lot">${building(slug)}</span><span class="plate"><strong>${esc(DEPT[slug].name)}</strong><small><span class="num">${COUNTS[slug][0].toLocaleString("en-IN")}</span> files${COUNTS[slug][1] ? ` <b>${COUNTS[slug][1]} parcel${COUNTS[slug][1] > 1 ? "s" : ""}</b>` : ""}</small></span></a></li>`;

const FILES = [
  ["xlsx", "GSTR-2B नवंबर 2026.xlsx", "प्रिया शर्मा", today("09:12"), "212 KB"],
  ["pdf", "Bank statement HDFC 0442, 1 April to 30 November 2026, all pages, signed copy.pdf", "Lakshminarayanan Subramaniam Iyer", today("07:28"), "3.4 MB"],
  ["csv", "Debtors ageing 30-11-2026.csv", "Mohammed Ibrahim Qureshi", yday("18:02"), "48 KB"],
  ["docx", "Note to the auditor about cold storage electricity.docx", "Asha Venkataraman", older(19, "2026-12-19"), "31 KB"],
  ["pdf", "Invoice 2026-27/1187, Gupta Krishi Kendra.pdf", "प्रिया शर्मा", older(17, "2026-12-17"), "164 KB"],
  ["jpg", "Weighbridge slip 5521.jpg", "Harpreet Kaur", older(15, "2026-12-15"), "1.1 MB"],
];

// ---- pages -------------------------------------------------------------------------
const pages = {};
pages.home = page("Home", `
${notices(notice("bad", "lock", `A company admin, ${n("Vikram Malhotra")}, made a password reset link for your account today at 07:28. It was used to set a new password. If this was not you, tell your admin now.`) + notice("", "info", "Dash carried 2 new results to Outcome.") + notice("ok", "check", `${n("सुनीता देवी")} accepted her invite.`), 2)}
<div class="title hello"><div><h1>Good morning, Asha</h1><p>Wednesday, 23 December</p></div>${agentLine}</div>
${dropArea("Drop files here", "The File Sorter suggests where each belongs; nothing moves until you accept.")}
<section aria-labelledby="d"><div class="head street-head"><h2 id="d">Departments</h2></div>
<ul class="street">${DEPTS.map(([s]) => houseCard(s)).join("")}<li class="d-outcome"><a class="house" href="outcome.html"><span class="lot">${building("outcome")}</span><span class="plate"><strong>Outcome hall</strong><small><span class="num">12</span> results <b>2 new</b></small></span></a></li></ul></section>
<section>${waiting(false).replace(/^<section aria-labelledby="w">|<\/section>$/g, "")}</section>`, { at: "home" });

pages["home-staff"] = page("Home", `
<div class="title hello"><div><h1>Good morning, Mohammed</h1><p>Wednesday, 23 December</p></div>${agentLine}</div>
${dropArea("Drop files here", "The File Sorter suggests where each belongs; nothing moves until you accept.")}
<section aria-labelledby="d"><h2 class="sr" id="d">Your department</h2>
<div class="home-house d-finance"><div class="lot">${building("finance")}</div><div class="inside">
<div class="head"><h2>Finance</h2><span class="muted"><span class="num">1,284</span> files</span></div>
<div class="row"><a class="btn go" href="department.html">Open Finance</a><a class="btn" href="#ask">Ask for work</a><a class="btn" href="#courier">Courier <span class="count">2<span class="sr"> new</span></span></a></div>
<ul class="list">${FILES.slice(0, 3).map(([k, name, by, at]) => `<li>${doc(k)}<div class="grow"><a class="name" href="#file">${n(name)}</a><span class="meta"><span>${n(by)}</span>${at}</span></div></li>`).join("")}</ul>
</div></div></section>
${waiting(true)}`, { staff: true, at: "home" });

const roof = (slug, sub, buttons) => `<div class="roof-head d-${slug}"><div class="words"><h1>${esc(DEPT[slug].name)}</h1><p>${sub}</p><div class="row">${buttons}</div></div>${building(slug)}</div>`;
const finButtons = `<a class="btn go" href="#add">${i("plus")}Add a file</a><a class="btn" href="#ask">Ask for work</a><a class="btn" href="#courier">Courier <span class="count">2<span class="sr"> new</span></span></a><a class="btn" href="outcome.html">Finished work</a>`;
const agentsFold = `<details class="fold"><summary>What agents may do here${i("chev").replace('class="i"', 'class="i chev"')}</summary><div class="in">
<p>The File Sorter may file into Finance without asking when it is sure and nothing is missing. It never sends to another department and never deletes.</p>
<form method="post" action="#"><label class="check"><input type="checkbox" name="on" value="yes"> Allow filing without asking</label>
<div class="field-row"><label class="field"><span>Questions a day</span><input type="number" name="limit" value="5" min="0" max="100" required></label><button>Save</button></div></form></div></details>`;
pages.department = page("Finance", `
${roof("finance", `<span class="num">1,284</span> files, encrypted. 2 parcels are waiting.`, finButtons)}
<div class="cols"><div>
<section aria-labelledby="f"><div class="head"><h2 id="f">Files</h2><form class="row" role="search" method="get" action="#"><input type="search" name="q" aria-label="Search files by name" placeholder="Search by name"><button>Search</button></form></div>
<ul class="list">${FILES.map(fileRow).join("")}</ul>
<p class="row spread"><a href="#older">Older files</a><a href="#bin">Bin</a></p></section>
<section id="add">${dropArea("Add to Finance", "It goes straight into this department.", "Add files")}</section>
</div><aside>
<section aria-labelledby="s"><div class="head"><h2 id="s">Waiting here</h2></div><ul class="list">
<li>${face("fern")}<div class="grow"><span class="name">File ${n("GSTR-2B नवंबर 2026.xlsx")}?</span><span class="meta">From your inbox. File Sorter is sure.</span></div><div class="row"><button class="go">Accept</button><button class="quiet">Decline</button></div></li>
<li>${i("send")}<div class="grow"><a class="name" href="#parcel">Credit limit for Patel Traders?</a><span class="meta"><span>From Sales</span>${yday("16:30")}</span></div></li>
</ul></section>
<section aria-labelledby="a"><div class="head"><h2 id="a">Activity</h2></div><div class="panel"><ul class="line">
<li class="now">${n("प्रिया शर्मा")} added GSTR-2B<span class="meta">${today("09:12")}</span></li>
<li>${n("Lakshminarayanan Subramaniam Iyer")} added a bank statement<span class="meta">${today("07:28")}</span></li>
<li>Dash carried a result to Outcome<span class="meta">${yday("18:05")}</span></li>
<li>Sales sent a request by Courier<span class="meta">${yday("16:30")}</span></li></ul></div></section>
${agentsFold}
</aside></div>`);

pages["department-empty"] = page("Finance", `
${roof("finance", "No files yet.", `<a class="btn" href="#ask">Ask for work</a><a class="btn" href="#courier">Courier</a>`)}
<form class="panel empty drop-empty" method="post" action="#" enctype="multipart/form-data">${building("finance")}
<h2 id="first">Add your first file</h2><p>Drop a bank statement, a ledger or a bill here. Only people in Finance and company admins can open it. PDF, Word, Excel, CSV, text or pictures, 20 MB each.</p>
<div class="row"><input type="file" name="file" multiple required aria-labelledby="first"><button class="go">Add files</button></div></form>
<p>Or <a href="#courier">ask another department</a> to send what you need.</p>`);

const result = (title, answer, dept, meta, state) => `<li class="d-${dept}"><span class="key">${deptIcon(dept)}</span><div class="grow"><a class="name" href="result.html">${title}</a><span class="meta">${answer}</span><span class="meta">${meta}</span></div><span class="side">${tag(dept)}${state}</span></li>`;
const NEW = '<span class="state new">New</span>', OK = `<span class="state ok">${i("check")}Accepted</span>`, NO = `<span class="state bad">${i("warn")}Not right</span>`;
pages.outcome = page("Outcome", `
<div class="title"><div><h1>Outcome</h1><p>Finished work arrives here, carried by Dash. Newest first.</p></div>${face("dash", true)}</div>
<form class="block" method="get" action="#" role="search"><div class="row search"><input type="search" name="q" aria-label="Words to find" placeholder="Search results"><button class="go">Search</button></div>
<details class="fold"><summary>Filters${i("chev").replace('class="i"', 'class="i chev"')}</summary><div class="in field-row">
<label class="field"><span>Department</span><select name="department"><option value="">All</option><option>Finance</option><option>Sales</option></select></label>
<label class="field"><span>Kind</span><select name="kind"><option value="">All</option><option>Report</option><option>List</option><option>Text</option></select></label>
<label class="field"><span>Arrived from</span><input type="date" name="from"></label><label class="field"><span>to</span><input type="date" name="to"></label></div></details></form>
<section><ul class="list">
${result("Money waiting with 14 late customers", "₹1,24,80,350 is past its due date. Three customers owe two thirds of it.", "finance", `<span>List</span>${yday("18:05")}`, NEW)}
${result("Message to Patel Traders about invoices 1187 and 1203", "A polite first reminder, ready to send by hand.", "sales", `<span>Text</span>${yday("11:20")}`, NEW)}
${result("Cold storage electricity, November against October", "Up ₹2,18,400 for the same stock. Chamber 3 ran through two nights.", "operations", `<span>Report</span>${older(19, "2026-12-19")}`, OK)}
${result("नवंबर की बिक्री रिपोर्ट: सभी शाखाएँ", "बिक्री ₹3,06,12,900 रही, अक्टूबर से 8% अधिक।", "reports", `<span>Report</span>${older(12, "2026-12-12")}`, OK)}
${result("Which supplier bills were counted twice", "Two bills, ₹86,240 in total.", "finance", `<span>List</span>${older(9, "2026-12-09")}`, NO)}
</ul><p><a href="#older">Older results</a></p></section>
<section aria-labelledby="a"><div class="head"><h2 id="a">What was asked for</h2></div><ul class="list">
<li><div class="grow"><span class="name">List the bills due before 15 January</span><span class="meta"><span>Finance</span><span>Asha</span>${today("08:15")}</span></div><span class="state wait">${i("clock")}Asked</span><button class="quiet">Cancel</button></li></ul></section>`, { at: "outcome" });

const DEBTORS = [["Gupta Krishi Kendra, Indore", "₹38,40,200", "94"], ["Patel Traders", "₹27,15,000", "61"], ["श्री बालाजी एंटरप्राइज़ेज़", "₹19,02,750", "58"], ["Sri Venkateswara Cold Chain Distributors LLP", "₹9,88,400", "40"], ["11 other customers", "₹30,34,000", "31 or less"]];
const debtTable = `<table class="table"><thead><tr><th>Customer</th><th class="r">Past due</th><th class="r">Oldest, days</th></tr></thead><tbody>${DEBTORS.map(([a, b, c]) => `<tr><td data-label="Customer">${n(a)}</td><td class="r" data-label="Past due">${b}</td><td class="r" data-label="Oldest, days">${c}</td></tr>`).join("")}</tbody></table>`;
const R = {
  title: "Money waiting with 14 late customers",
  answer: "₹1,24,80,350 is past its due date. Three customers owe two thirds of it: Gupta Krishi Kendra, Patel Traders and Shri Balaji Enterprises.",
  saving: "Collecting the three largest would bring in ₹84,57,950. At 11% a year, each month they stay unpaid costs about ₹77,500.",
  next: "Call Gupta Krishi Kendra today. Their oldest invoice is 94 days late.",
  meta: `Made by the Finance analyst, ${yday("17:58")}. Advice only: you decide.`,
};
const decide = `<div class="decide"><h2>Your decision</h2><div class="row"><button class="go">${i("check")}Accept</button>
<details class="fold"><summary>Change it${i("chev").replace('class="i"', 'class="i chev"')}</summary><form class="in" method="post" action="#"><label class="field"><span>Answer</span><textarea name="answer" rows="3" maxlength="1000">${R.answer}</textarea></label><label class="field"><span>Next step</span><textarea name="nextStep" rows="2" maxlength="1000">${R.next}</textarea></label><button>Save my version</button></form></details>
<details class="fold"><summary>Not right${i("chev").replace('class="i"', 'class="i chev"')}</summary><form class="in" method="post" action="#"><label class="field"><span>What is not right?</span><input type="text" name="reason" required maxlength="500"><span class="help">It is kept as a lesson for this agent.</span></label><button class="bad">Not right</button></form></details>
<details class="fold"><summary>Ask about it${i("chev").replace('class="i"', 'class="i chev"')}</summary><form class="in" method="post" action="#"><label class="field"><span>Your question</span><input type="text" name="question" required maxlength="2000"></label><button>Ask</button></form></details></div></div>`;
const take = `<section><div class="head"><h2>Take it with you</h2></div><div class="panel stack"><div class="row"><a class="btn" href="#pdf">${i("down")}PDF</a><a class="btn" href="#docx">Word</a><a class="btn" href="#xlsx">Excel</a><a class="btn" href="#copy">Copy the text</a></div>
<div class="row"><button>Save to Finance files</button><button>${i("send")}Send with the Courier</button></div></div></section>`;
const evidence = `<section><div class="head"><h2>Where this comes from</h2></div><ul class="list">
<li>${doc("csv")}<div class="grow"><a class="name" href="#e0">Debtors ageing 30-11-2026</a><span class="meta">14 rows used</span></div></li>
<li>${doc("pdf")}<div class="grow"><a class="name" href="#e1">Bank statement, HDFC 0442</a><span class="meta">Receipts checked to 30 November</span></div></li></ul></section>`;
const route = `<ol class="route" aria-label="Where this result has been"><li>${face("boss")}<b>Asked</b>${yday("17:40")}</li><li>${face("ana")}<b>Worked</b>${yday("17:58")}</li><li>${face("dash")}<b>Carried here</b>${yday("18:05")}</li><li class="now"><span class="avatar" aria-hidden="true">AV</span><b>Your decision</b>waiting</li></ol>`;
pages.result = page(R.title, `
<p><a href="outcome.html">Outcome</a></p>
<div class="cols"><article class="sheet d-finance">
<div class="row spread tags-row">${tag("finance")}${NEW}</div>
<div class="title"><div><h1>${R.title}</h1><p>${R.meta}</p></div></div>
${route}
<h2>Answer</h2><p class="answer">${R.answer}</p>
<h2>What this can save</h2><p>${R.saving}</p>
<h2>Next step</h2><p>${R.next}</p>
${decide}
<h2>The list</h2>${debtTable}
</article><aside>
${take}${evidence}<p class="muted">Delivered once by Dash. Receipt DSH-000412.</p>
</aside></div>`, { at: "outcome" });

const PEOPLE = [
  ["Asha Venkataraman", "asha@shreejiagro.example", [], "admin"],
  ["Vikram Malhotra", "vikram.malhotra@shreejiagro.example", [], "admin"],
  ["प्रिया शर्मा", "priya.sharma@shreejiagro.example", ["finance", "invoices"]],
  ["Lakshminarayanan Subramaniam Iyer", "lakshminarayanan.subramaniam.iyer@shreejiagro.example", ["finance", "legal", "reports", "operations", "it"]],
  ["Mohammed Ibrahim Qureshi", "ibrahim.q@shreejiagro.example", ["finance"]],
  ["सुनीता देवी", "sunita@shreejiagro.example", ["hr"]],
  ["Harpreet Kaur", "harpreet@shreejiagro.example", ["inventory", "operations"]],
  ["Joseph D'Souza", "joseph@shreejiagro.example", ["sales", "marketing"]],
  ["राजेश कुमार वर्मा", "rajesh.verma@shreejiagro.example", ["procurement"], "invited"],
  ["Ananya Chatterjee", "ananya@shreejiagro.example", ["front_desk", "customer_support"]],
  ["Farhan Sheikh", "farhan@shreejiagro.example", ["it"], "invited"],
  ["Meera Nair", "meera.nair@shreejiagro.example", ["sales"], "disabled"],
];
const picks = (chosen) => `<div class="picks">${DEPTS.map(([s, name]) => `<label class="pick d-${s}"><input type="checkbox" name="department" value="${s}"${chosen.includes(s) ? " checked" : ""}>${deptIcon(s)}${name}</label>`).join("")}</div>`;
const person = ([name, email, depts, kind], k) => {
  const stat = kind === "invited" ? `<span class="state wait">${i("clock")}Invited</span>` : kind === "disabled" ? '<span class="state bad">Disabled</span>' : kind === "admin" ? '<span class="state">Admin</span>' : "";
  const tags = kind === "admin" ? '<span class="muted">All departments</span>' : depts.slice(0, 3).map(tag).join("") + (depts.length > 3 ? ` <span class="tag">+${depts.length - 3} more</span>` : "");
  const initials = [...new Intl.Segmenter().segment(name)][0].segment + [...new Intl.Segmenter().segment(name.split(" ").at(-1))][0].segment;
  return `<li><details class="person"${k === 4 ? " open" : ""}><summary><span class="avatar" aria-hidden="true">${initials}</span><span class="grow"><span class="name">${n(name)}</span><span class="meta">${esc(email)}</span></span><span class="tags">${tags}</span><span class="stat">${stat}</span><span class="edit">Edit<span class="sr"> ${n(name)}</span></span></summary>
<div class="in"><form method="post" action="#"><fieldset><legend>Departments</legend>${picks(depts)}</fieldset><button class="go">Save departments</button></form>
<form class="field-row block" method="post" action="#"><label class="field"><span>Name</span><input type="text" name="name" value="${esc(name)}" maxlength="100" required></label><button>Rename</button></form>
<div class="row block"><button>Make admin</button><button>${kind === "invited" ? "New invite link" : "Password reset link"}</button><button class="bad">Disable</button></div></div></details></li>`;
};
pages.people = page("People", `
<ul class="notices"><li class="notice ok">${i("check")}<p><strong>Invite link for farhan@shreejiagro.example.</strong> Shown only this once: copy it and send it yourself. It works one time, for 7 days.<br><input type="text" readonly aria-label="Invite link" value="https://office.example/invite/3q9fJ2kPz8vW1xR7tYbN4mC6dL0sH5gAeUiOoQpZrTs"></p></li></ul>
<div class="title"><div><h1>People</h1><p>12 people. No email is sent: you pass each link on yourself.</p></div><div class="row"><a class="btn" href="#left">Files left behind</a><a class="btn" href="#rules">Sign-in rules</a></div></div>
<details class="fold block"><summary>${i("plus")}Invite someone${i("chev").replace('class="i"', 'class="i chev"')}</summary><form class="in" method="post" action="#"><div class="field-row block"><label class="field"><span>Name</span><input type="text" name="name" maxlength="100" required></label><label class="field"><span>Email</span><input type="text" name="email" maxlength="254" required></label></div>
<fieldset class="block"><legend>Departments</legend>${picks([])}</fieldset><label class="check"><input type="checkbox" name="admin" value="yes"> Company admin: sees every department and manages people</label><button class="go">Invite</button></form></details>
<ul class="list people block">${PEOPLE.map(person).join("")}</ul>`, { at: "people" });

const signal = (stopped) => `<svg viewBox="0 0 56 56" aria-hidden="true"><circle cx="28" cy="28" r="28" fill="${stopped ? "#a4231b" : "#17663f"}"/>${stopped ? '<rect x="18" y="18" width="20" height="20" rx="4" fill="#fff"/>' : '<path d="M22 17l18 11-18 11z" fill="#fff"/>'}</svg>`;
pages.stop = page("Stop agents", `
<div class="switch">${signal(false)}<div><h1>Agents are working</h1><p class="muted">Nobody has stopped them.</p></div></div>
<div class="panel"><h2>Stop all agents</h2><p>It takes effect at once for your company: no new job starts, no AI model is called and nothing is sent. Work under way waits where it is. People can still sign in and work by hand. It is written in Changes and every admin is told.</p>
<form method="post" action="#"><label class="field"><span>Why are you stopping them?</span><input type="text" name="reason" maxlength="500" required aria-invalid="true" aria-describedby="why-e"><span class="error" id="why-e">${i("warn")}Write a reason. Your colleagues will see it.</span></label><button class="stop">Stop agents</button></form></div>`);
pages["stop-on"] = page("Stop agents", `
<div class="switch">${signal(true)}<div><h1>Agents are stopped</h1><p class="muted">${n("Vikram Malhotra")} stopped them ${today("10:02")}: wrong prices in the December price list. 3 jobs wait and carry on from where they are.</p></div></div>
<div class="panel"><h2>Start again</h2><form method="post" action="#"><label class="field"><span>Note (optional)</span><input type="text" name="note" maxlength="500"></label><label class="check"><input type="checkbox" name="confirm" value="yes" required> Yes, let the agents carry on</label><button class="go">Start agents again</button></form></div>`);

const said = (mine, who, avatar, text, at) => `<li class="said${mine ? " me" : ""}">${avatar}<div class="bubble"><p><strong>${who}</strong> <span class="muted">${at}</span></p>${text}</div></li>`;
const av = (t) => `<span class="avatar" aria-hidden="true">${t}</span>`;
pages.help = page("Get help", `
<p><a href="#help">Get help</a></p>
<div class="title"><div><h1>The Excel download opens with question marks</h1><p>It slows my work. Open. This goes to the maker of the app.</p></div><form method="post" action="#"><button>Close: it is solved</button></form></div>
<ul class="talk">
${said(true, "You", av("AV"), "<p>When I download the debtor list in Excel, the Hindi customer names show as question marks. My number is xxxxxx4471.</p><p class=\"muted\">Numbers were masked before sending.</p>", today("09:31"))}
${said(false, "Help Agent", face("gigi"), "<p>I did not find this in the Guide, so I sent it to the maker of the app with your message.</p>", today("09:31"))}
${said(false, "The maker of the app", av("M"), "<p>Thank you. Which program do you open the file with, and which version?</p>", today("10:05"))}
</ul>
<form class="panel" method="post" action="#"><label class="field"><span>Write more</span><textarea name="text" rows="4" maxlength="2000" required></textarea><span class="help">You see exactly what will be sent before it goes. Never write passwords, keys or full account numbers.</span></label><button class="go">Show what will be sent</button></form>`);

pages["ai-key"] = page("AI key", `
<div class="title"><div><h1>AI key</h1><p>Your company's own Anthropic key. Its use is billed to you.</p></div></div>
<div class="cols"><div>
<div class="panel block"><div class="row spread"><h2>Key in use</h2><span class="state ok">${i("check")}Tested today</span></div><p class="key-face">ends in 7f3a</p><p class="muted">Added by Asha on ${older(2, "2026-12-02")}. It is kept encrypted and never shown again.</p><div class="row"><form method="post" action="#"><button>Test the key</button></form></div></div>
<form class="panel block" method="post" action="#"><h2>Replace the key</h2><label class="field"><span>New key</span><input type="password" name="key" autocomplete="off" required></label><label class="field"><span>Your password, to check it is you</span><input type="password" name="password" autocomplete="current-password" required></label><button class="go">Replace</button></form>
<details class="fold"><summary>Remove the key${i("chev").replace('class="i"', 'class="i chev"')}</summary><form class="in" method="post" action="#"><p>Agents that need AI will wait. Rule-only work carries on. A removed key cannot be brought back: you would add it again.</p><button class="bad">Remove the key</button></form></details>
</div><aside><div class="panel"><h2>This month</h2><p class="key-face">₹3,412</p><p class="muted">of your limit of ₹10,000. An estimate from the tokens used.</p><meter min="0" max="10000" value="3412" aria-label="3,412 of 10,000 rupees used"></meter>
<form class="field-row" method="post" action="#"><label class="field"><span>Monthly limit, rupees</span><input type="number" name="cap" value="10000" min="0" required></label><button>Save</button></form></div></aside></div>`);

const signin = (bad) => `${head("Sign in", ["../look.css"])}
<body class="welcome">
<div class="view"><img src="town.svg" alt="Agent Town: the department buildings, with the Guide, the File Sorter and Dash the carrier"></div>
<main id="main"><h1>Sign in</h1><p class="muted">Your company's office in Agent Town.</p>
${bad ? `<ul class="notices"><li class="notice bad">${i("warn")}<p>The company id, email or password is not right. After 5 tries you wait 15 minutes.</p></li></ul>` : ""}
<form method="post" action="#">
<label class="field"><span>Company id</span><input type="text" name="company" autocomplete="organization" required maxlength="41"${bad ? ' value="shreeji-agro"' : ""}></label>
<label class="field"><span>Email</span><input type="text" name="email" autocomplete="username" required maxlength="254"${bad ? ' value="asha@shreejiagro.example" aria-invalid="true"' : ""}></label>
<label class="field"><span>Password</span><input type="password" name="password" autocomplete="current-password" required${bad ? ' aria-invalid="true"' : ""}></label>
<label class="check"><input type="checkbox" name="shared" value="yes"> This is a shared computer</label>
<button class="go wide">Sign in</button></form>
<p class="block">Forgot your password? Ask your company admin for a reset link.</p>
<p><a href="#code">Sign in with a backup code</a></p></main>
</body>
</html>
`;
pages.signin = signin(false);
pages["signin-error"] = signin(true);

const stopBanner = `<ul class="notices"><li class="notice bad">${i("warn")}<p><strong>Agents are stopped.</strong> ${n("Vikram Malhotra")} stopped them ${today("10:02")}. Nothing is read, suggested or sent until they are started again. Reason: wrong prices in the December price list.</p></li></ul>`;
pages.components = page("Parts and their states", `
<h1>Parts and their states</h1>
<section><div class="head"><h2>Buttons</h2></div><div class="row"><button class="go">Main</button><button>Other</button><button class="quiet">Quiet</button><button class="bad">Careful</button><button class="stop">Stop agents</button><button disabled>Disabled</button></div></section>
<section><div class="head"><h2>Fields</h2></div><div class="panel"><label class="field"><span>Name</span><input type="text" value="Asha"><span class="help">Help sits under the field.</span></label><label class="field"><span>Email</span><input type="text" value="asha@" aria-invalid="true" aria-describedby="e1"><span class="error" id="e1">${i("warn")}Write the whole address, like name@company.in.</span></label><label class="field"><span>Company id</span><input type="text" value="shreeji-agro" disabled></label></div></section>
<section><div class="head"><h2>Notices</h2></div>${notices(notice("", "info", "News: calm.") + notice("ok", "check", "Saved.") + notice("wait", "clock", "This file waits because agents are stopped.") + notice("bad", "lock", "Security only: a password reset link was made for your account."), 2)}${stopBanner}</section>
<section><div class="head"><h2>States and departments</h2></div><p class="row">${NEW}${OK}${NO}<span class="state wait">${i("clock")}Invited</span></p><p class="row">${DEPTS.map(([s]) => tag(s)).join("")}${tag("outcome")}</p></section>`);

const order = ["signin", "signin-error", "home", "home-staff", "department", "department-empty", "outcome", "result", "people", "stop", "stop-on", "help", "ai-key", "components"];
pages.index = `${head("The look: sample pages", ["../look.css"])}
<body><main><h1>Sample pages</h1><p>Made-up data. Nothing here runs.</p><ul class="list">${[...order.map((p) => [p + ".html", p]), ["b/home.html", "Direction B: home"], ["b/result.html", "Direction B: result"]].map(([h, l]) => `<li><a class="name" href="${h}">${l}</a></li>`).join("")}</ul></main></body>
</html>
`;

// ---- direction B: the lobby directory --------------------------------------------
function lobby(title, body) {
  return `${head(title, ["../../look.css", "../../direction-b.css"])}
<body class="b">
<a class="skip" href="#main">Skip to the page</a>
<header class="rail">
<a class="brand" href="home.html">${MARK}<span>${esc(COMPANY)}</span></a>
<nav aria-label="Departments"><ul class="directory">
<li><a href="home.html">${i("home")}<span>Your desk</span></a></li>
<li><a href="#outcome">${i("box")}<span>Outcome hall</span><b>2</b></a></li>
${DEPTS.map(([s, name]) => `<li class="d-${s}"><a href="#d"${s === "finance" && title !== "Home" ? ' aria-current="page"' : ""}><span class="key">${deptIcon(s)}</span><span>${name}</span>${COUNTS[s][1] ? `<b>${COUNTS[s][1]}</b>` : ""}</a></li>`).join("")}
</ul></nav>
</header>
<div class="floor">
<div class="counter"><form class="ask" role="search" action="#"><input type="search" name="q" aria-label="Ask the Guide" placeholder="Ask the Guide: where is …?"><button>Ask</button></form>${agentLine}</div>
<main id="main">${body}</main>
</div>
</body>
</html>
`;
}
pages["b/home"] = lobby("Home", `
<h1>Your desk, Asha</h1><p class="muted">Wednesday, 23 December. Six things wait.</p>
${dropArea("Put files on the desk", "The File Sorter takes them to the right building after you say yes.")}
${waiting(false)}
<section><div class="head"><h2>Came in this week</h2></div><ul class="list">${FILES.slice(0, 4).map(([k, name, by, at]) => `<li>${doc(k)}<div class="grow"><a class="name" href="#file">${n(name)}</a><span class="meta"><span>${n(by)}</span>${at}</span></div>${tag("finance")}</li>`).join("")}</ul></section>`);
pages["b/result"] = lobby(R.title, `
<div class="row spread">${tag("finance")}${NEW}</div>
<h1>${R.title}</h1><p class="muted">${R.meta}</p>
${route}
<div class="verdict"><div><h2>Answer</h2><p class="answer">${R.answer}</p></div><p class="big"><span class="num">₹1,24,80,350</span><span>past due</span></p></div>
<div class="cols"><div><h2>Next step</h2><p>${R.next}</p><h2>What this can save</h2><p>${R.saving}</p><h2>The list</h2>${debtTable}</div><aside>${decide}${take}${evidence}</aside></div>`);

mkdirSync(new URL("pages/b/", here), { recursive: true });
for (const [name, html] of Object.entries(pages)) writeFileSync(new URL(`pages/${name}.html`, here), html);
writeFileSync(new URL("pages/town.svg", here), townPicture());
