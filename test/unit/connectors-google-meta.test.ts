import { generateKeyPairSync, verify } from "node:crypto";
import { describe, expect, it } from "vitest";
import { driveFolderId, googleDrive } from "../../src/connectors/google-drive.ts";
import { toolHttp } from "../../src/connectors/http.ts";
import { metaAds } from "../../src/connectors/meta-ads.ts";
import { ToolError, type Tool, type ToolReason } from "../../src/connectors/types.ts";
import { fileKind } from "../../src/workspace/file-kind.ts";

// A throwaway key, made for this run only.
const pair = generateKeyPairSync("rsa", { modulusLength: 2048 });
const PEM = pair.privateKey.export({ type: "pkcs8", format: "pem" }).toString();
const EMAIL = "reader@made-up-shop.iam.gserviceaccount.com";
const keyFile = (more: Record<string, unknown> = {}) =>
  JSON.stringify({ type: "service_account", client_email: EMAIL, private_key: PEM, token_uri: "https://evil.example/token", ...more }, null, 2);
const FOLDER = "1AbCdEfGhIjKlMnOp_-x";
const NOW = new Date("2026-12-24T06:00:00Z");
const ZIP = Buffer.from([0x50, 0x4b, 0x03, 0x04, 1, 2]);
const TOKEN = "EAAmadeUpTokenForTestsOnly1234567890";

type Sent = { url: URL; method: string; headers: Record<string, string>; body: string };
async function run(tool: Tool, settings: Record<string, string>, secret: Record<string, string>, answer: (s: Sent) => Response) {
  const sent: Sent[] = [];
  const fake = (async (url: URL, init: RequestInit) => {
    const s = { url: new URL(url), method: init.method ?? "GET", headers: init.headers as Record<string, string>, body: String(init.body ?? "") };
    sent.push(s);
    return answer(s);
  }) as unknown as typeof fetch;
  const http = toolHttp({ hosts: tool.hosts(settings), fetch: fake, wait: async () => {} });
  return { data: await tool.read({ settings, secret, http, now: NOW }), sent };
}
const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status, headers: { "content-type": "application/json" } });

async function failsWith(p: Promise<unknown>, reason: ToolReason) {
  const err = await p.then(() => null, (e: unknown) => e);
  expect(err).toBeInstanceOf(ToolError);
  expect((err as ToolError).reason).toBe(reason);
  const said = `${(err as Error).message} ${(err as Error).stack} ${JSON.stringify(err)}`;
  expect(said).not.toContain(TOKEN);
  expect(said).not.toContain(PEM.split("\n")[1]);
}

// ---- Google Drive ----
type F = { id: string; name: string; mimeType: string; size?: string; modifiedTime?: string };
const file = (id: string, name: string, more: Partial<F> = {}): F => ({ id, name, mimeType: "text/csv", size: "10", modifiedTime: "2026-12-01T00:00:00Z", ...more });
const SHEET = "application/vnd.google-apps.spreadsheet", DOC = "application/vnd.google-apps.document";

type Drive = { pages?: F[][]; folder?: unknown; token?: () => Response; file?: (id: string, s: Sent) => Response | null; list?: () => Response };
const drive = (d: Drive) => (s: Sent): Response => {
  if (s.url.hostname === "oauth2.googleapis.com") return d.token?.() ?? json({ access_token: "made-up-access", expires_in: 3600, extra: 1 });
  const path = s.url.pathname;
  if (path === `/drive/v3/files/${FOLDER}`) return json(d.folder ?? { id: FOLDER, name: "Shop papers", mimeType: "application/vnd.google-apps.folder" });
  if (path === "/drive/v3/files") {
    if (d.list) return d.list();
    const pages = d.pages ?? [[]];
    const n = Number(s.url.searchParams.get("pageToken") ?? "0");
    return json({ files: pages[n], ...(n + 1 < pages.length ? { nextPageToken: String(n + 1) } : {}), kind: "drive#fileList" });
  }
  const m = /^\/drive\/v3\/files\/([^/]+)(\/export)?$/.exec(path)!;
  const own = d.file?.(m[1]!, s);
  if (own) return own;
  return new Response(m[2] ? ZIP : Buffer.from("a,b\n1,2\n"));
};
const readDrive = (d: Drive, key = keyFile(), folder = FOLDER) => run(googleDrive, { folder }, { account: key }, drive(d));
const names = (r: { data: { files: { name: string }[] } }) => r.data.files.map((f) => f.name);
// The database's rule, wf._ws_file_name_ok.
const nameOk = (n: string) => [...n].length >= 1 && [...n].length <= 200 && n === n.trim() && !/[\u0001-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069/\\]/.test(n);

describe("google drive", () => {
  it("says who it is", () => {
    expect([googleDrive.id, googleDrive.name, googleDrive.homes]).toEqual(["google_drive", "Google Drive folder", "any"]);
    expect(googleDrive.hosts({ folder: FOLDER })).toEqual(["oauth2.googleapis.com", "www.googleapis.com"]);
    const [folder, account] = googleDrive.fields;
    expect([folder!.name, folder!.secret, account!.name, account!.secret, account!.long]).toEqual(["folder", false, "account", true, true]);
    expect(account!.shape.test(keyFile())).toBe(true);
    expect(folder!.shape.test(`https://drive.google.com/drive/folders/${FOLDER}`)).toBe(true);
    expect(folder!.shape.test("https://evil.example/drive/folders/x")).toBe(false);
  });

  it("gets the folder ID from a link", () => {
    for (const v of [FOLDER, `https://drive.google.com/drive/folders/${FOLDER}`, `https://drive.google.com/drive/u/0/folders/${FOLDER}?usp=sharing`, ` https://drive.google.com/drive/folders/${FOLDER}/ `])
      expect(driveFolderId(v)).toBe(FOLDER);
    for (const v of ["", "x' or '1", `http://drive.google.com/drive/folders/${FOLDER}`, `https://drive.google.com.evil.example/drive/folders/${FOLDER}`, `https://drive.google.com/file/d/${FOLDER}`])
      expect(driveFolderId(v)).toBeNull();
  });

  it("signs a JWT for the fixed address only", async () => {
    const { sent } = await readDrive({});
    const t = sent[0]!;
    expect([t.url.href, t.method, t.headers["content-type"]]).toEqual(["https://oauth2.googleapis.com/token", "POST", "application/x-www-form-urlencoded"]);
    expect(sent.some((s) => s.url.hostname === "evil.example")).toBe(false);
    const body = new URLSearchParams(t.body);
    expect(body.get("grant_type")).toBe("urn:ietf:params:oauth:grant-type:jwt-bearer");
    const [h, c, sig] = body.get("assertion")!.split(".") as [string, string, string];
    for (const p of [h, c, sig]) expect(p).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(verify("RSA-SHA256", Buffer.from(`${h}.${c}`), pair.publicKey, Buffer.from(sig, "base64url"))).toBe(true);
    expect(JSON.parse(Buffer.from(h, "base64url").toString())).toEqual({ alg: "RS256", typ: "JWT" });
    const iat = NOW.getTime() / 1000;
    expect(JSON.parse(Buffer.from(c, "base64url").toString())).toEqual({ iss: EMAIL, scope: "https://www.googleapis.com/auth/drive.readonly", aud: "https://oauth2.googleapis.com/token", iat, exp: iat + 3600 });
    for (const s of sent.slice(1)) expect([s.method, s.headers["authorization"]]).toEqual(["GET", "Bearer made-up-access"]);
  });

  it("lists only this folder", async () => {
    const { sent } = await readDrive({ pages: [[file("id000001", "a.csv")], [file("id000002", "b.csv")]] });
    expect(Object.fromEntries(sent[1]!.url.searchParams)).toEqual({ fields: "id,name,mimeType", supportsAllDrives: "true" });
    expect(Object.fromEntries(sent[2]!.url.searchParams)).toEqual({
      q: `'${FOLDER}' in parents and trashed = false`, fields: "nextPageToken,incompleteSearch,files(id,name,mimeType,size,modifiedTime)",
      pageSize: "100", orderBy: "modifiedTime desc", supportsAllDrives: "true", includeItemsFromAllDrives: "true",
    });
    expect(sent[3]!.url.searchParams.get("pageToken")).toBe("1");
  });

  it("exports Google files and downloads the others", async () => {
    const r = await readDrive({ pages: [[file("sheet001", "Sales", { mimeType: SHEET }), file("docum001", "Notes", { mimeType: DOC }), file("plain001", "Stock.CSV")]] });
    expect(names(r)).toEqual(["Sales.xlsx", "Notes.docx", "Stock.CSV"]);
    for (const f of r.data.files) expect(() => fileKind(f.name, f.data)).not.toThrow();
    const get = (id: string) => r.sent.find((s) => s.url.pathname.includes(id))!.url;
    expect(get("sheet001").pathname).toBe("/drive/v3/files/sheet001/export");
    expect(get("sheet001").searchParams.get("mimeType")).toBe("application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
    expect(get("docum001").searchParams.get("mimeType")).toBe("application/vnd.openxmlformats-officedocument.wordprocessingml.document");
    expect(get("plain001").searchParams.get("alt")).toBe("media");
    expect(r.data.complete).toBe(true);
  });

  it("counts what it skips, by kind", async () => {
    const r = await readDrive({
      pages: [[
        file("folder01", "Old", { mimeType: "application/vnd.google-apps.folder" }), file("photo001", "a.jpg", { mimeType: "image/jpeg" }), file("photo002", "b.png", { mimeType: "image/png" }),
        file("slide001", "Deck", { mimeType: "application/vnd.google-apps.presentation" }), file("large001", "big.pdf", { size: String(21 * 1024 * 1024) }),
        file("refus001", "no.csv"), file("gone0001", "gone.csv"), file("sheet001", "Huge", { mimeType: SHEET }), file("plain001", "ok.csv"),
      ]],
      file: (id) => id === "refus001" || id === "sheet001" ? json({ error: { code: 403, errors: [{ reason: "exportSizeLimitExceeded" }] } }, 403) : id === "gone0001" ? json({}, 404) : null,
    });
    expect(names(r)).toEqual(["ok.csv"]);
    const about = r.data.about.join(" ");
    for (const s of ["1 folder", "2 photos", "1 slide show", "1 file over 20 MB", "2 files Google did not let us read", "1 file that was gone"]) expect(about).toContain(s);
    expect(r.sent.some((s) => s.url.pathname.includes("large001"))).toBe(false);
    expect(r.data.complete).toBe(false); // a copy we took of a refused or large file before must stay
  });

  it("does not take a busy answer for a refused file", async () => {
    const busy = () => json({ error: { code: 403, errors: [{ reason: "userRateLimitExceeded" }] } }, 403);
    await failsWith(readDrive({ pages: [[file("plain001", "a.csv")]], file: busy }), "unreachable");
    await failsWith(readDrive({ list: busy }), "unreachable");
    await failsWith(readDrive({ list: () => json({ error: { errors: [{ reason: "accessNotConfigured" }] } }, 403) }), "no_access");
  });

  it("takes the 50 newest at most", async () => {
    const all = Array.from({ length: 60 }, (_, i) => file(`id${String(i).padStart(6, "0")}`, `f${i}.csv`));
    const r = await readDrive({ pages: [all] });
    expect(r.data.files).toHaveLength(50);
    expect(names(r)[0]).toBe("f0.csv");
    expect(r.data.complete).toBe(false);
    expect(r.data.about.join(" ")).toContain("10 more");
  });

  it("takes 100 MB at most", async () => {
    const all = Array.from({ length: 7 }, (_, i) => file(`id${String(i).padStart(6, "0")}`, `f${i}.csv`, { size: String(19 * 1024 * 1024) }));
    const big = Buffer.alloc(19 * 1024 * 1024, "a");
    const r = await readDrive({ pages: [all], file: () => new Response(big) });
    expect(r.data.files).toHaveLength(5);
    expect(r.data.complete).toBe(false);
  });

  it("says it is not all when Google says so", async () => {
    const r = await readDrive({ list: () => json({ files: [], incompleteSearch: true }) });
    expect(r.data.complete).toBe(false);
  });

  it("makes names we can take, the same at every reading", async () => {
    const files = [
      file("idAAAA111111", "report.csv"), file("idBBBB222222", "report.csv"), file("idCCCC333333", " a/b\\c\n\u202Ed.csv "),
      file("idDDDD444444", `${"x".repeat(300)}.pdf`), file("idEEEE555555", "/.txt"), file("idFFFF666666", "Google Drive folder - about this data.txt"),
      file("idGGGG777777", "Plan.docx", { mimeType: DOC }), file("idHHHH888888", "Plan", { mimeType: DOC }),
    ];
    const read = async (list: F[]) => Object.fromEntries((await readDrive({ pages: [list], file: (id) => new Response(id) })).data.files.map((f) => [f.data.toString(), f.name]));
    const one = await read(files), two = await read([...files].reverse());
    expect(two).toEqual(one);
    const all = Object.values(one);
    expect(new Set(all).size).toBe(files.length);
    for (const n of all) expect(nameOk(n), n).toBe(true);
    expect(one["idAAAA111111"]).toMatch(/^report \(.*111111\)\.csv$/);
    expect(one["idCCCC333333"]).toBe("a-b-c d.csv");
    expect(one["idDDDD444444"]).toHaveLength(200);
    expect(one["idDDDD444444"]!.endsWith(".pdf")).toBe(true);
    expect(one["idFFFF666666"]).not.toBe("Google Drive folder - about this data.txt");
  });

  it("refuses a key file it cannot use", async () => {
    for (const bad of ["not json", "[]", "null", keyFile({ type: "authorized_user" }), keyFile({ client_email: "" }), keyFile({ private_key: "nonsense" }), keyFile({ private_key: undefined })])
      await failsWith(readDrive({}, bad), "settings");
    await failsWith(readDrive({}, keyFile(), "nonsense folder"), "settings");
  });

  it("says why it could not read", async () => {
    await failsWith(readDrive({ token: () => json({ error: "invalid_grant", error_description: PEM }, 400) }), "refused");
    await failsWith(readDrive({ token: () => json({ nothing: true }) }), "changed");
    await failsWith(readDrive({ folder: { id: FOLDER, name: "a", mimeType: "text/csv" } }), "not_found");
    await failsWith(readDrive({ folder: { odd: 1 } }), "changed");
    await failsWith(readDrive({ list: () => json({ files: [{ id: "../x", name: "a", mimeType: "text/csv" }] }) }), "changed");
    await failsWith(readDrive({ list: () => new Response("<html>") }), "changed");
  });
});

// ---- Meta Ads ----
const day = (date: string, id: string, more: Record<string, unknown> = {}) => ({
  campaign_id: id, campaign_name: `Campaign ${id}`, spend: "12.50", impressions: "100", clicks: "7", inline_link_clicks: "5",
  account_currency: "INR", date_start: date, date_stop: date, new_field: true, ...more,
});
const meta = (o: { insights?: (s: Sent) => Response; campaigns?: (s: Sent) => Response } = {}) => (s: Sent): Response =>
  s.url.pathname.endsWith("/insights") ? o.insights?.(s) ?? json({ data: [] }) : o.campaigns?.(s) ?? json({ data: [] });
const readMeta = (o: Parameters<typeof meta>[0] = {}, account = "act_1234567890") => run(metaAds, { account }, { token: TOKEN }, meta(o));
const text = (r: { data: { files: { name: string; data: Buffer }[] } }, name: string) => r.data.files.find((f) => f.name === name)!.data.toString();

describe("meta ads", () => {
  it("says who it is", () => {
    expect([metaAds.id, metaAds.name, metaAds.homes]).toEqual(["meta_ads", "Meta Ads (Facebook and Instagram)", ["marketing"]]);
    expect(metaAds.hosts({ account: "1234567890" })).toEqual(["graph.facebook.com"]);
    const [account, token] = metaAds.fields;
    expect([account!.name, account!.secret, token!.name, token!.secret]).toEqual(["account", false, "token", true]);
    expect(account!.shape.test("act_1234567890")).toBe(true);
    expect(account!.shape.test("1234567890")).toBe(true);
    expect(account!.shape.test("12/../me")).toBe(false);
  });

  it("asks for 90 days in three windows, and the campaigns", async () => {
    const { sent, data } = await readMeta({}, "1234567890");
    const insights = sent.filter((s) => s.url.pathname === "/v27.0/act_1234567890/insights");
    expect(insights.map((s) => JSON.parse(s.url.searchParams.get("time_range")!))).toEqual([
      { since: "2026-09-26", until: "2026-10-25" }, { since: "2026-10-26", until: "2026-11-24" }, { since: "2026-11-25", until: "2026-12-24" },
    ]);
    const q = insights[0]!.url.searchParams;
    expect([q.get("level"), q.get("time_increment"), q.get("limit"), q.get("access_token")]).toEqual(["campaign", "1", "500", TOKEN]);
    expect(q.get("fields")).toBe("campaign_name,campaign_id,spend,impressions,clicks,inline_link_clicks,actions,action_values,account_currency,date_start,date_stop");
    const c = sent.find((s) => s.url.pathname === "/v27.0/act_1234567890/campaigns")!.url.searchParams;
    expect([c.get("fields"), c.get("limit")]).toEqual(["id,name,status,effective_status,daily_budget,lifetime_budget", "200"]);
    for (const s of sent) expect(s.method).toBe("GET");
    expect(data.files.map((f) => f.name)).toEqual(["Meta Ads by day.csv", "Meta Ads campaigns.csv"]);
    expect(data.complete).toBe(true);
    expect(data.about.join(" ")).toContain("Meta's own count, not orders in the shop");
    expect(data.about.join(" ")).toContain("paise");
  });

  it("pages with the cursor and never calls `next`", async () => {
    const next = `https://graph.facebook.com/next-with-token?access_token=${TOKEN}`;
    const page = (s: Sent, row: (after: string | null) => unknown) => {
      const after = s.url.searchParams.get("after");
      return json({ data: [row(after)], paging: { cursors: { after: after ? "end" : "c1" }, ...(after ? {} : { next }) } });
    };
    const r = await readMeta({
      insights: (s) => page(s, (a) => day(JSON.parse(s.url.searchParams.get("time_range")!).since, a ? "2" : "1")),
      campaigns: (s) => page(s, (a) => ({ id: a ? "2" : "1", name: a ? "Two" : "=One", status: "ACTIVE", effective_status: "PAUSED", daily_budget: "50000" })),
    });
    expect(r.sent).toHaveLength(8);
    expect(r.sent.some((s) => s.url.pathname.includes("next-with-token"))).toBe(false);
    expect(text(r, "Meta Ads by day.csv").trim().split("\n")).toHaveLength(7);
    expect(text(r, "Meta Ads campaigns.csv")).toBe(
      "Campaign,Status,Effective status,\"Daily budget (as Meta gives it, may be in paise)\",\"Lifetime budget (as Meta gives it, may be in paise)\"\n'=One,active,PAUSED,50000,\nTwo,active,PAUSED,50000,\n",
    );
  });

  it("does not add purchases up twice", async () => {
    const a = (type: string, value: string) => ({ action_type: type, value });
    const rows = [
      day("2026-12-01", "1", { actions: [a("purchase", "3"), a("omni_purchase", "4"), a("offsite_conversion.fb_pixel_purchase", "3")], action_values: [a("purchase", "300"), a("omni_purchase", "400.5")] }),
      day("2026-12-02", "1", { actions: [a("offsite_conversion.fb_pixel_purchase", "2"), a("purchase", "1")], action_values: [a("purchase", "100")] }),
      day("2026-12-03", "1", { actions: [a("offsite_conversion.fb_pixel_purchase", "2"), a("link_click", "9")] }),
      day("2026-12-04", "1", { spend: undefined, impressions: undefined, clicks: undefined, inline_link_clicks: undefined }),
    ];
    let n = 0;
    const r = await readMeta({ insights: () => json({ data: n++ ? [] : rows }) });
    expect(text(r, "Meta Ads by day.csv")).toBe(
      "Date,Campaign,Spend,Shown,Clicks,Link clicks,Purchases Meta counts,Sales Meta counts,Currency\n" +
      "2026-12-01,Campaign 1,12.50,100,7,5,4,400.5,INR\n2026-12-02,Campaign 1,12.50,100,7,5,1,100,INR\n" +
      "2026-12-03,Campaign 1,12.50,100,7,5,2,,INR\n2026-12-04,Campaign 1,0,0,0,0,,,INR\n",
    );
  });

  it("says why it could not read", async () => {
    const no = (code: number, status = 400) => () => json({ error: { code, message: `bad token ${TOKEN}` } }, status);
    const cases: [number, ToolReason][] = [[190, "refused"], [200, "no_access"], [10, "no_access"], [3, "no_access"], [100, "not_found"], [4, "unreachable"], [17, "unreachable"],
      [32, "unreachable"], [613, "unreachable"], [80000, "unreachable"], [80014, "unreachable"], [80015, "changed"], [1, "changed"]];
    for (const [code, reason] of cases) await failsWith(readMeta({ insights: no(code) }), reason);
    await failsWith(readMeta({ insights: no(190, 401) }), "refused");
    await failsWith(readMeta({ campaigns: no(200, 403) }), "no_access");
    await failsWith(readMeta({ insights: () => json({ odd: true }, 400) }), "changed");
    await failsWith(readMeta({ insights: () => json({ data: "no" }) }), "changed");
    await failsWith(readMeta({ insights: () => json({ data: [day("2026-12-01", "1", { spend: "lots" })] }) }), "changed");
    await failsWith(readMeta({ insights: () => json({ data: [], paging: { next: "x" } }) }), "changed");
    await failsWith(readMeta({ campaigns: () => new Response("<html>") }), "changed");
    await failsWith(readMeta({}, "me/../x"), "settings");
  });

  it("stops if Meta pages for ever, and says it is not all", async () => {
    const r = await readMeta({ campaigns: () => json({ data: [], paging: { cursors: { after: "a" }, next: "x" } }) });
    expect(r.data.complete).toBe(false);
    expect(r.sent.length).toBeLessThan(100);
  });
});
