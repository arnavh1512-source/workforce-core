/** Reads what a company's own Meta ad account spent and got, per campaign and day (ADR-0069).
 * It changes only whether a campaign is on or paused, each time approved by a person (ADR-0070). */
import { z } from "zod";
import { csv, day, type Cell } from "./csv.ts";
import { ChangeError, ToolError, type Action, type Changing, type Http, type Tool } from "./types.ts";

const API = "https://graph.facebook.com/v27.0";
const DAYS = 90, WINDOW = 30, MAX_PAGES = 40;
const ACCOUNT = /^(?:act_)?(\d{5,30})$/;
// Meta counts one sale under several names. The first one present is used, never a sum.
const PURCHASE = ["omni_purchase", "purchase", "offsite_conversion.fb_pixel_purchase"];
const BUDGET = "(as Meta gives it, may be in paise)";

// The shape says the same as wf._tc_ok. Budgets are not changed: Meta does not say clearly in which unit they are.
const ACTIONS: readonly Action[] = [
  { id: "set_campaign", does: "Pause a campaign or switch it on", file: "Meta Ads campaigns.csv", target: [{ name: "campaign", column: "Campaign" }], value: "Status", shape: /^(active|paused)$/, as: "active or paused" },
];
/** A name as csv.ts writes it: one that starts like a formula has a quote in front. */
const written = (s: string) => (/^[=+\-@\t\r]/.test(s) && !/^-?\d+(\.\d+)?$/.test(s) ? `'${s}` : s);

const number = z.string().regex(/^\d+(\.\d+)?$/);
const actions = z.array(z.object({ action_type: z.string(), value: number.optional() })).optional();
const Day = z.object({
  campaign_id: z.string(), campaign_name: z.string().optional(), date_start: z.iso.date(), account_currency: z.string().optional(),
  spend: number.optional(), impressions: number.optional(), clicks: number.optional(), inline_link_clicks: number.optional(),
  actions, action_values: actions,
});
const Campaign = z.object({
  id: z.string(), name: z.string().optional(), status: z.string().optional(), effective_status: z.string().optional(),
  daily_budget: number.optional(), lifetime_budget: number.optional(),
});
const Page = z.object({ data: z.array(z.unknown()), paging: z.object({ cursors: z.object({ after: z.string() }).optional(), next: z.string().optional() }).optional() });
const Failure = z.object({ error: z.object({ code: z.number().int() }) });

function fit<T>(shape: z.ZodType<T>, value: unknown): T {
  const r = shape.safeParse(value);
  if (!r.success) throw new ToolError("changed");
  return r.data;
}

function reasonOf(code: number): ToolError {
  if (code === 190) return new ToolError("refused");
  if ([200, 10, 3].includes(code)) return new ToolError("no_access");
  if (code === 100) return new ToolError("not_found");
  if ([4, 17, 32, 613].includes(code) || code >= 80000 && code <= 80014) return new ToolError("unreachable");
  return new ToolError("changed");
}

/** All pages of one list. False when we stopped before the end. */
async function list<T>(http: Http, url: string, query: Record<string, string>, item: z.ZodType<T>, into: T[]): Promise<boolean> {
  let after: string | undefined;
  // What the pages could hold if each were as asked; a server can send more on one page.
  let room = MAX_PAGES * Number(query.limit);
  for (let n = 0; n < MAX_PAGES; n++) {
    // GET, with the token in the address: Meta documents it only as a parameter, and a POST here would
    // start a background report (or make a campaign). Our http never logs addresses.
    const a = await http(url, { query: { ...query, ...(after ? { after } : {}) }, see: [400, 401, 403] });
    if (a.status >= 300) throw reasonOf(fit(Failure, a.json()).error.code);
    const page = fit(Page, a.json());
    for (const x of page.data) {
      if (room-- <= 0) return false;
      into.push(fit(item, x));
    }
    // `next` is only a sign that there is more: it holds the token and could point anywhere.
    if (!page.paging?.next) return true;
    after = page.paging.cursors?.after;
    if (!after) throw new ToolError("changed");
  }
  return false;
}

const before = (today: string, days: number) => new Date(Date.parse(`${today}T00:00:00Z`) - days * 86_400_000).toISOString().slice(0, 10);
const CAMPAIGN_FIELDS = "id,name,status,effective_status,daily_budget,lifetime_budget";
const campaignList = (http: Http, account: string, token: string, into: z.infer<typeof Campaign>[]) =>
  list(http, `${API}/act_${account}/campaigns`, { access_token: token, limit: "200", fields: CAMPAIGN_FIELDS }, Campaign, into);

async function change({ settings, secret, http, change: { action, target, from, to } }: Changing): Promise<void> {
  const account = ACCOUNT.exec(settings["account"] ?? "")?.[1];
  const token = secret["token"];
  if (!account || !token || !ACTIONS.find((a) => a.id === action)?.shape.test(to)) throw new ToolError("settings");
  const campaigns: z.infer<typeof Campaign>[] = [];
  const all = await campaignList(http, account, token, campaigns);
  const [campaign, second] = campaigns.filter((c) => written(c.name ?? c.id) === target["campaign"]);
  if (!all || !campaign || second) throw new ChangeError("not_one");
  const now = campaign.status?.toLowerCase();
  if (now === to) return;
  if (now !== from) throw new ChangeError("moved");
  // The id becomes a part of the address.
  if (!/^\d+$/.test(campaign.id)) throw new ToolError("changed");
  const a = await http(`${API}/${campaign.id}`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ access_token: token, status: to.toUpperCase() }).toString(),
    see: [400, 401, 403],
  });
  if (a.status >= 300) {
    const { code } = fit(Failure, a.json()).error;
    // 100 is "invalid parameter": here the campaign was just found, so it is the change that Meta does not take.
    throw code === 100 ? new ChangeError("rejected") : reasonOf(code);
  }
  fit(z.object({ success: z.literal(true) }), a.json());
}

const order = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

export const metaAds: Tool = {
  id: "meta_ads",
  name: "Meta Ads (Facebook and Instagram)",
  homes: ["marketing"],
  gives: "What your Facebook and Instagram ads cost and brought in, day by day, for the last 90 days.",
  steps: [
    "Ask the person who looks after your company's Meta business account to help. You need to be an admin there.",
    "In your Meta business settings, make a system user. It is a robot user that belongs to your company.",
    "Give the system user your ad account, only to view its results. If you want to allow changes, let it manage campaigns too.",
    "Your company also needs an app at developers.facebook.com. Make one if you do not have it.",
    "Make a token for the system user with only the ads_read permission, or with ads_management if you want to allow changes. Copy it and paste it here.",
    "Find your ad account number in Meta Ads Manager and type it here.",
  ],
  warn: "Give the token only the ads_read permission, unless you want to allow changes. A token with more can change your ads.",
  fields: [
    { name: "account", label: "Ad account number", secret: false, shape: ACCOUNT, help: "Only numbers, with or without act_ in front." },
    { name: "token", label: "Access token", secret: true, shape: /^[A-Za-z0-9_\-.|]{20,2000}$/, help: "The system user's token." },
  ],
  hosts: () => ["graph.facebook.com"],
  async read({ settings, secret, http, now }) {
    const account = ACCOUNT.exec(settings["account"] ?? "")?.[1];
    const token = secret["token"];
    if (!account || !token) throw new ToolError("settings");
    const today = day(now), since = before(today, DAYS - 1);
    let complete = true;

    const days: z.infer<typeof Day>[] = [];
    for (let start = DAYS - 1; start >= 0; start -= WINDOW) {
      complete = await list(http, `${API}/act_${account}/insights`, {
        access_token: token, level: "campaign", time_increment: "1", limit: "500",
        time_range: JSON.stringify({ since: before(today, start), until: before(today, Math.max(0, start - WINDOW + 1)) }),
        fields: "campaign_name,campaign_id,spend,impressions,clicks,inline_link_clicks,actions,action_values,account_currency,date_start,date_stop",
      }, Day, days) && complete;
    }
    const campaigns: z.infer<typeof Campaign>[] = [];
    complete = await campaignList(http, account, token, campaigns) && complete;

    // Always in the same order, so that unchanged data makes an unchanged file.
    days.sort((a, b) => order(a.date_start, b.date_start) || order(a.campaign_id, b.campaign_id));
    campaigns.sort((a, b) => order(a.id, b.id));
    const rows = days.map((d): Cell[] => {
      const type = PURCHASE.find((t) => [...(d.actions ?? []), ...(d.action_values ?? [])].some((x) => x.action_type === t));
      const of = (l: typeof d.actions) => l?.find((x) => x.action_type === type)?.value;
      return [d.date_start, d.campaign_name ?? d.campaign_id, d.spend ?? "0", d.impressions ?? "0", d.clicks ?? "0", d.inline_link_clicks ?? "0",
        of(d.actions), of(d.action_values), d.account_currency];
    });

    return {
      files: [
        { name: "Meta Ads by day.csv", data: csv(["Date", "Campaign", "Spend", "Shown", "Clicks", "Link clicks", "Purchases Meta counts", "Sales Meta counts", "Currency"], rows) },
        {
          name: "Meta Ads campaigns.csv",
          data: csv(["Campaign", "Status", "Effective status", `Daily budget ${BUDGET}`, `Lifetime budget ${BUDGET}`],
            campaigns.map((c) => [c.name ?? c.id, c.status?.toLowerCase(), c.effective_status, c.daily_budget, c.lifetime_budget])),
        },
      ],
      about: [
        `Ads on Facebook and Instagram from ${since} to ${today}, one line for each campaign and day. Today is not finished yet.`,
        `"Purchases Meta counts" and "Sales Meta counts" are Meta's own count, not orders in the shop. An empty box means Meta gave no number.`,
        "Meta may still change the numbers of the last few days.",
        "Budgets are written exactly as Meta gives them. They may be in paise (100 paise is 1 rupee), so check in Ads Manager before you use them.",
      ],
      complete,
    };
  },
  actions: ACTIONS,
  changeNote: "To allow changes, the token needs the ads_management permission instead of ads_read. Pausing a campaign stops its ads; switching it on spends money. A person says yes to each change before it is made.",
  change,
};
