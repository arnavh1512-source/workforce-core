import { createRequire } from "node:module"; import { writeFileSync } from "node:fs";
const { chromium } = createRequire("/home/user/")("playwright"); const F = process.argv[2]; const o = "http://127.78.0.1:4810"; const Q = "Where are we losing money, and why?";
const b = await chromium.launch(); const c = await b.newContext({ viewport: { width: 1600, height: 900 }, deviceScaleFactor: 2, storageState: F + "/state.json", timezoneId: "Asia/Kolkata" }); const p = await c.newPage(); p.setDefaultTimeout(15000);
const box = {}; const pageBox = async (k, l) => { const r = await l.boundingBox(); const y = await p.evaluate(() => scrollY); box[k] = { x: r.x, y: r.y + y, w: r.width, h: r.height }; };
await p.goto(o + "/?why=simple"); const ta = p.locator("#ask-ambrose"); await ta.scrollIntoViewIfNeeded(); await p.evaluate(() => { const r = document.querySelector("#ask-ambrose").getBoundingClientRect(); scrollBy(0, r.top - 380); }); 
const r = await ta.boundingBox(), g = await p.getByRole("button", { name: "Ask Ambrose" }).boundingBox(); box.ta = { x: r.x, y: r.y, w: r.width, h: r.height }; box.go = { x: g.x, y: g.y, w: g.width, h: g.height };
await ta.focus(); for (let i = 0; i <= Q.length; i++) { await ta.fill(Q.slice(0, i)); await p.screenshot({ path: `${F}/ui/ask${String(i).padStart(2, "0")}.jpg`, type: "jpeg", quality: 92 }); }
const before = Date.now(); await p.getByRole("button", { name: "Ask Ambrose" }).click(); await p.waitForLoadState(); let href = null;
while (!href && Date.now() - before < 40000) { await p.waitForTimeout(1000); await p.goto(o + "/outcome"); href = await p.locator("a", { hasText: "Where the money is, and why" }).first().getAttribute("href"); await p.goto(o + href); if (!(await p.getByRole("button", { name: "Accept", exact: true }).count())) href = null; }
console.log("answer after", (Date.now() - before) / 1000, "s", href); await p.screenshot({ path: F + "/ui/result.png", fullPage: true });
await pageBox("accept", p.getByRole("button", { name: "Accept", exact: true })); for (const [k, t] of [["answer", "Answer"], ["next", "Next step"], ["decision", "Your decision"], ["why", "Why they may not be paying"], ["still", "Stock that does not move"], ["twice", "A bill paid twice"], ["list", "The list"]]) await pageBox(k, p.getByRole("heading", { name: t, exact: true }));
await pageBox("table", p.locator("main table").first()); box.page = await p.evaluate(() => ({ w: innerWidth, h: document.documentElement.scrollHeight }));
await p.getByRole("button", { name: "Accept", exact: true }).click(); await p.waitForLoadState(); await p.screenshot({ path: F + "/ui/accepted.png", fullPage: true });
writeFileSync(F + "/ui/box.json", JSON.stringify(box, null, 1)); console.log(JSON.stringify(box)); await b.close();
