/**
 * FAKE outbound providers (no real messages). WhatsApp deduplicates by
 * idempotency key, as WhatsApp Business API clients do with a client-side
 * message key; email does not deduplicate but can look a key up (so the tool
 * must reconcile before sending). Both can simulate the worst crash: the
 * message is delivered, then the call fails before the caller hears back.
 */
export type Delivered = { key: string; to: string; body: string; messageId: string; attachment?: { name: string; bytes: number } };

export class FakeWhatsApp {
  readonly delivered: Delivered[] = [];
  private readonly byKey = new Map<string, string>();
  /** Deliver, then throw, on the next N sends. */
  crashAfterDelivery = 0;
  /** Recorded-fixture mode: responses captured from a real provider would be replayed here in M1. */
  readonly provenance = "fake" as const;

  async send(m: { key: string; to: string; body: string }): Promise<{ messageId: string; duplicate: boolean }> {
    const existing = this.byKey.get(m.key);
    if (existing) return { messageId: existing, duplicate: true };
    const messageId = `wamid_${this.delivered.length + 1}`;
    this.byKey.set(m.key, messageId);
    this.delivered.push({ ...m, messageId });
    if (this.crashAfterDelivery > 0) {
      this.crashAfterDelivery--;
      throw new Error("connection reset after the message was accepted");
    }
    return { messageId, duplicate: false };
  }
}

export class FakeEmail {
  readonly delivered: Delivered[] = [];
  crashAfterDelivery = 0;
  readonly provenance = "fake" as const;

  /** NOT idempotent: every call delivers. */
  async send(m: { key: string; to: string; body: string; attachment?: { name: string; bytes: number } }): Promise<{ messageId: string }> {
    const messageId = `email_${this.delivered.length + 1}`;
    this.delivered.push({ ...m, messageId });
    if (this.crashAfterDelivery > 0) {
      this.crashAfterDelivery--;
      throw new Error("SMTP connection dropped after DATA was accepted");
    }
    return { messageId };
  }

  /** Was a message with this key delivered? (reconciliation) */
  async lookup(key: string): Promise<{ messageId: string } | null> {
    const d = this.delivered.find((x) => x.key === key);
    return d ? { messageId: d.messageId } : null;
  }
}

/** Approved WhatsApp templates. Placeholders are filled in code; the model picks only ids from allowlists. */
export const WHATSAPP_TEMPLATES = {
  report_ready_v1: "Your {{type}} report for {{period}} is ready: {{link}}",
  winback_v1: "Hi {{first_name}}, we miss you! Here is {{offer}} on your next order with code {{code}}.",
  cart_nudge_v1: "Hi {{first_name}}, you left something in your cart. Finish your order here: {{link}}",
} as const;
export type TemplateId = keyof typeof WHATSAPP_TEMPLATES;

export function renderTemplate(id: TemplateId, params: Record<string, string>): string {
  return WHATSAPP_TEMPLATES[id].replace(/\{\{(\w+)\}\}/g, (_m, k: string) => {
    const v = params[k];
    if (v === undefined) throw new Error(`template ${id} needs ${k}`);
    return v;
  });
}

/** A customer's first name for a template, or "there" when it is not a plain name (names are outside text). */
export function safeFirstName(name: string): string {
  const first = name.trim().split(/\s+/)[0] ?? "";
  return /^[A-Za-z][A-Za-z'-]{0,29}$/.test(first) ? first : "there";
}

/** A phone number with every digit but the last 4 replaced (never show full numbers). */
export const mask = (phone: string) => phone.replace(/\d(?=\d{4})/g, "x");
