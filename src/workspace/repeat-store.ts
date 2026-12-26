import type { Pool } from "pg";
import { callFn } from "../console/db.ts";
import { tokenHash } from "./store.ts";
import { toNote, type Card, type Known, type Seen } from "./repeat-words.ts";

/** Repeated work (decision 55, ADR-0087): the calls. The database decides whose things these are. */
export type Call = <T>(fn: string, ...args: unknown[]) => Promise<T>;

/**
 * Noticing: code only, no model. One person's own requests, when the database says it is time (at most once
 * in twenty hours). No other program reads anybody's words for it.
 */
export async function noticeRepeats(call: Call, hash: string, now: Date = new Date()): Promise<void> {
  const looked = await call<{ asks: Seen[]; known: Known[] } | null>("ws_repeat_look", hash);
  if (looked) await call("ws_repeat_note", hash, JSON.stringify(toNote(looked.asks, looked.known, now)));
}

export type Job = {
  id: string; department: string; departmentName: string; question: string; every: "day" | "week" | "month"; day: number; manual: boolean;
  mine: boolean; canStop: boolean; waiting: boolean; files: string[]; lastAsked: string | null; busy: boolean;
};
export type Repeats = {
  off: { mine: boolean; company: boolean };
  cards: Card[];
  jobs: Job[];
  stopped: Array<{ department: string; departmentName: string; question: string; why: "person" | "admin" | "not_right" | "not_opened" | "rights"; at: string }>;
  counts: Array<{ department: string; name: string; found: number; taken: number; stopped: number }> | null;
};

export function repeatStore(pool: Pool) {
  const call: Call = <T>(fn: string, ...args: unknown[]) => callFn<T>(pool, fn, args);
  const of = <T>(fn: string, session: string, ...args: unknown[]) => call<T>(fn, tokenHash(session), ...args);
  return {
    notice: (session: string) => noticeRepeats(call, tokenHash(session)),
    plan: (session: string) => of<Card | null>("ws_repeat_plan", session),
    card: (session: string, id: string) => of<Card>("ws_repeat_card", session, id),
    list: (session: string) => of<Repeats>("ws_repeats", session),
    answer: (session: string, id: string, needed: string | null, quick: string | null, cheap: string | null) => of<void>("ws_repeat_answer", session, id, needed, quick, cheap),
    dismiss: (session: string, id: string, how: "not_now" | "never") => of<void>("ws_repeat_dismiss", session, id, how),
    take: (session: string, id: string, every: string | null, day: number | null) => of<string>("ws_repeat_take", session, id, every, day),
    now: (session: string, id: string) => of<string>("ws_repeat_now", session, id),
    stop: (session: string, id: string) => of<void>("ws_repeat_stop", session, id),
    switchMine: (session: string, off: boolean) => of<void>("ws_repeat_switch", session, off),
    switchCompany: (session: string, off: boolean) => of<void>("ws_repeat_company", session, off),
  };
}
