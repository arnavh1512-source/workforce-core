import { createHash, randomUUID } from "node:crypto";
import { KnowledgeBase } from "./kb.ts";
import { maskContact } from "./safety.ts";

/**
 * The inbound host (add-on G; ADR-0032): per-client stores, reached only
 * through the caller's identity (the task's project), never through a
 * client parameter (ADR-0024). Fakes only: availability is a fake calendar;
 * holds, conversations and handoffs live in memory.
 */
export type Slot = { slotId: string; serviceId: string; date: string; start: string; durationMin: number };
export type HoldDraft = { holdKey: string; conversationId: string; slot: Slot; draftedAt: string };
export type Hold = HoldDraft & { placedAt: string };
export type Message = { from: "customer" | "business" | "person"; text: string; at: string };
export type Conversation = { id: string; clientId: string; channel: "web_chat" | "whatsapp"; customerRef: string; messages: Message[]; optedOut: boolean; lastCustomerAt: string | null };
export const HANDOFF_REASONS = ["urgent_symptoms", "medical_question", "complaint", "booking_change", "not_in_knowledge_base", "asked_for_a_person", "unclear", "check_failed", "other"] as const;
export type HandoffReason = (typeof HANDOFF_REASONS)[number];
export type Handoff = { id: string; clientId: string; conversationId: string; reason: HandoffReason; note: string; at: string; transcript: Message[] };

class ClientStore {
  readonly kb: KnowledgeBase;
  readonly busy = new Set<string>(); // slotIds already held
  readonly drafts = new Map<string, HoldDraft>();
  readonly holds: Hold[] = [];
  readonly conversations = new Map<string, Conversation>();
  readonly handoffs: Handoff[] = [];
  constructor(kb: KnowledgeBase) {
    this.kb = kb;
  }
}

/** What a task of one client sees. */
export class ClientView {
  private readonly s: ClientStore;
  private readonly now: () => Date;
  constructor(s: ClientStore, now: () => Date) {
    this.s = s;
    this.now = now;
  }
  get kb(): KnowledgeBase {
    return this.s.kb;
  }
  /** Fake availability: slots every hour within opening hours, for the next 7 days, minus held ones. */
  availability(serviceId: string, date: string): Slot[] {
    const svc = this.s.kb.services.find((x) => x.id === serviceId && x.bookable);
    if (!svc) return [];
    const d = new Date(`${date}T00:00:00Z`);
    const day = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"][d.getUTCDay()]!;
    if (this.s.kb.closures.some((c) => c.date === date)) return [];
    const hours = this.s.kb.hours.find((h) => h.days.includes(day as never));
    if (!hours) return [];
    const out: Slot[] = [];
    for (let h = Number(hours.open.slice(0, 2)); h + (svc.durationMin ?? 60) / 60 <= Number(hours.close.slice(0, 2)); h++) {
      const start = `${String(h).padStart(2, "0")}:00`;
      const slotId = `${serviceId}@${date}T${start}`;
      if (!this.s.busy.has(slotId)) out.push({ slotId, serviceId, date, start, durationMin: svc.durationMin ?? 60 });
    }
    return out;
  }
  /** A drafted hold: nothing is booked until the code places it after the reply passes its checks. */
  draftHold(conversationId: string, serviceId: string, slotId: string): HoldDraft {
    const [, date] = /@(\d{4}-\d{2}-\d{2})T/.exec(slotId) ?? [];
    const slot = date ? this.availability(serviceId, date).find((x) => x.slotId === slotId) : undefined;
    if (!slot) throw new Error(`slot ${slotId} is not available for ${serviceId}`);
    if (!this.s.conversations.has(conversationId)) throw new Error("no such conversation");
    const holdKey = createHash("sha256").update(`${conversationId}|${slotId}`).digest("hex").slice(0, 16);
    const draft = { holdKey, conversationId, slot, draftedAt: this.now().toISOString() };
    this.s.drafts.set(holdKey, draft);
    return draft;
  }
  /** A drafted hold by its key (the responder checks the reply against it). */
  draft(holdKey: string): HoldDraft | undefined {
    return this.s.drafts.get(holdKey);
  }
  /** Code places a drafted hold of this conversation, if the slot is still free. */
  placeHold(conversationId: string, holdKey: string): Hold {
    const draft = this.s.drafts.get(holdKey);
    if (!draft || draft.conversationId !== conversationId) throw new Error("no drafted hold with that key for this conversation");
    if (this.s.busy.has(draft.slot.slotId)) throw new Error("the slot was taken meanwhile");
    this.s.busy.add(draft.slot.slotId);
    const hold = { ...draft, placedAt: this.now().toISOString() };
    this.s.holds.push(hold);
    this.s.drafts.delete(holdKey);
    return hold;
  }
  holds(): readonly Hold[] {
    return this.s.holds;
  }
  conversation(id: string): Conversation | undefined {
    return this.s.conversations.get(id);
  }
  openConversation(channel: Conversation["channel"], customer: string): Conversation {
    // The customer reference is a hash: the store never keeps the raw number or address.
    const customerRef = createHash("sha256").update(`${this.s.kb.clientId}|${customer}`).digest("hex").slice(0, 12);
    for (const c of this.s.conversations.values()) if (c.channel === channel && c.customerRef === customerRef) return c;
    const c: Conversation = { id: randomUUID(), clientId: this.s.kb.clientId, channel, customerRef, messages: [], optedOut: false, lastCustomerAt: null };
    this.s.conversations.set(c.id, c);
    return c;
  }
  addMessage(conversationId: string, m: Omit<Message, "at">): void {
    const c = this.s.conversations.get(conversationId);
    if (!c) throw new Error("no such conversation");
    const at = this.now().toISOString();
    c.messages.push({ ...m, text: m.text.slice(0, 4000), at });
    if (m.from === "customer") c.lastCustomerAt = at;
  }
  setOptOut(conversationId: string, optedOut: boolean): void {
    const c = this.s.conversations.get(conversationId);
    if (c) c.optedOut = optedOut;
  }
  /** A handoff carries the full conversation from the store, never text the model supplied. */
  handoff(conversationId: string, reason: HandoffReason, note: string): Handoff {
    const c = this.s.conversations.get(conversationId);
    if (!c) throw new Error("no such conversation");
    const h: Handoff = { id: randomUUID(), clientId: c.clientId, conversationId, reason, note: maskContact(note).slice(0, 300), at: this.now().toISOString(), transcript: structuredClone(c.messages) };
    this.s.handoffs.push(h);
    return h;
  }
  handoffs(): readonly Handoff[] {
    return this.s.handoffs;
  }
}

export class InboundHost {
  private readonly clients = new Map<string, ClientStore>();
  private readonly now: () => Date;
  constructor(now: () => Date = () => new Date()) {
    this.now = now;
  }
  register(raw: unknown): this {
    const kb = KnowledgeBase.parse(raw);
    if (this.clients.has(kb.clientId)) throw new Error(`client ${kb.clientId} is registered twice`);
    this.clients.set(kb.clientId, new ClientStore(kb));
    return this;
  }
  /** The only way in: by the task's identity. An unknown project sees nothing. */
  forIdentity(identity: { projectId: string }): ClientView {
    const s = this.clients.get(identity.projectId);
    if (!s) throw new Error("no inbound client for this task");
    return new ClientView(s, this.now);
  }
  /** Every client's knowledge base, for the cross-client check only (never shown to a model). */
  allKnowledgeBases(): KnowledgeBase[] {
    return [...this.clients.values()].map((s) => s.kb);
  }
}
