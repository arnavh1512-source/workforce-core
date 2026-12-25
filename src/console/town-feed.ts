import type { Pool } from "pg";
import { feed } from "../feedback/feed.ts";
import { dashboard } from "../feedback/owner.ts";
import { KINDS, TOPICS, type Kind, type Topic } from "../feedback/topics.ts";
import { helpBox } from "../help/owner.ts";
import { DEPARTMENT_NAMES, health, keyWords, type Overview } from "../workspace/owner-companies.ts";
import { humanLook } from "./db.ts";
import type { Waiting } from "./pages.ts";
import { readStops } from "./stop-pages.ts";

/**
 * The feed of the owner's town (ADR-0084). Read only, and only what the console's own pages show the owner:
 * each field is picked by name, so that nothing new in a database function slips into the town. Never a
 * question, an answer, a file name, a person, the words a company wrote, or an amount.
 */
export type TownSources = {
  /** The other pages' own "something waits for you" counts, as the simple page lists them. */
  needsMe: ReadonlyArray<() => Promise<Waiting[]>>;
  /** Approvals and problems the console itself lists on the simple page. */
  own?: () => Promise<number>;
};

const topic = (t: string) => TOPICS[t as Topic] ?? t;
const slug = new Map(DEPARTMENT_NAMES.map(([s, name]) => [name, s]));

/** The one word, and sentence, for a company: as the Companies page works it out. */
function sign(c: Overview) {
  const h = health(c);
  return { health: h.level === "needs" && c.admins === 0 ? "noadmin" : h.level, why: h.words };
}

export async function ownerTownFeed(pool: Pool, from: TownSources) {
  const [companies, dash, box, stops, waits, own] = await Promise.all([
    humanLook<Overview[]>(pool, "ws_owner_overview", []), dashboard(pool), helpBox(pool), readStops(pool),
    Promise.all(from.needsMe.map((f) => f())), from.own?.() ?? 0,
  ]);
  const money = feed(dash, "").payments;
  const fresh = dash.feedback.filter((f) => !f.check);
  const review = (dash.review?.improvements ?? []).filter((m) => !m.decision);
  const open = box.alerts.filter((a) => !a.closed);
  return {
    version: 1,
    // Oldest first: a company keeps its plot in the town when another arrives.
    companies: [...companies].sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt) || a.id.localeCompare(b.id)).map((c) => ({
      id: c.id, name: c.name, ...sign(c),
      departments: c.departments.map((name) => ({ slug: slug.get(name) ?? "", name })),
      work: { asked: c.work.asked, finished: c.work.finished, failed: c.work.failed, waiting: c.work.waiting },
      lastUsed: c.lastUsed ? new Date(c.lastUsed).toISOString().slice(0, 10) : null,
      aiKey: keyWords(c.aiKey), help: c.help, feedback: c.feedback, test: c.test,
    })),
    // Feedback not checked yet: who, how many stars, what about and when. The words are on the review page.
    letters: [...fresh].sort((a, b) => b.id - a.id).slice(0, 100).map((f) => ({ id: f.id, company: f.company, stars: f.rating, topic: topic(f.topic), date: f.date })),
    feedback: {
      new: fresh.length, checked: dash.feedback.filter((f) => f.check && f.check.result !== "unclear").length,
      unclear: dash.feedback.filter((f) => f.check?.result === "unclear").length, reviewDue: dash.reviewDue,
    },
    review: review.map((m) => ({ id: m.id, topic: topic(m.topic), kind: KINDS[m.kind as Kind] ?? m.kind, companies: m.counts.companies })),
    trainer: {
      queued: dash.lessons.filter((l) => l.status === "queued").length, cancelled: dash.lessons.filter((l) => l.status === "cancelled").length,
      lessons: dash.lessons.slice(0, 20).map((l) => ({ id: l.improvement, agent: topic(l.agent), date: new Date(l.at).toISOString().slice(0, 10), status: l.status })),
    },
    payments: {
      planned: dash.plans.length, unmatched: money.unmatched.length, failed: money.companies.reduce((n, c) => n + c.failed, 0),
      paid: money.companies.filter((c) => c.lastPaid).map((c) => ({ company: c.company, date: c.lastPaid! })),
    },
    help: {
      urgent: box.urgent, waiting: box.waiting, alerts: open.length,
      messages: box.threads.filter((t) => t.waiting).map((t) => ({ id: t.id, company: t.company, urgent: t.severity === "blocked" }))
        .sort((a, b) => Number(b.urgent) - Number(a.urgent)).slice(0, 30),
    },
    waiting: [
      ...waits.flat(),
      { label: "Improvements to decide", count: review.length, href: "/owner" },
      { label: "Approvals and problems", count: own, href: "/simple" },
    ]
      // failed backups are a notice of their own, over the town
      .filter((w) => w.count > 0 && w.href !== "/backups").map((w) => ({ label: w.label, count: w.count, href: w.href })),
    notices: { stopped: stops.length > 0, backups: open.some((a) => a.kind === "backup_failed") },
  };
}
export type OwnerTownFeed = Awaited<ReturnType<typeof ownerTownFeed>>;
