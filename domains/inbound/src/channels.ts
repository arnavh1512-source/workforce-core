/**
 * Channels (add-on G): interfaces with fake adapters only. Nothing is ever
 * delivered to a real person. A real adapter (a web-chat widget, the
 * WhatsApp Business API) sits behind the same interface after M1.
 */
export type Delivery = { messageId: string; conversationId: string; text: string; at: string };

export interface ReplyChannel {
  readonly id: "web_chat" | "whatsapp";
  /** Send a reply in an open conversation; refuses when the channel's rules forbid it. */
  deliver(conversationId: string, text: string, ctx: { lastCustomerAt: string | null; now: Date }): Promise<Delivery>;
}

export class FakeWebChat implements ReplyChannel {
  readonly id = "web_chat" as const;
  readonly delivered: Delivery[] = [];
  async deliver(conversationId: string, text: string, ctx: { now: Date }): Promise<Delivery> {
    const d = { messageId: `web-${this.delivered.length + 1}`, conversationId, text, at: ctx.now.toISOString() };
    this.delivered.push(d);
    return d;
  }
}

/**
 * WhatsApp (assumed rules, see docs/compliance-assumptions.md): a business
 * may reply freely only within 24 hours of the customer's last message;
 * outside it, only a pre-approved template may be sent, which this responder
 * never does. So a reply outside the window is refused.
 */
export const WHATSAPP_WINDOW_MS = 24 * 3600_000;
export class FakeWhatsApp implements ReplyChannel {
  readonly id = "whatsapp" as const;
  readonly delivered: Delivery[] = [];
  async deliver(conversationId: string, text: string, ctx: { lastCustomerAt: string | null; now: Date }): Promise<Delivery> {
    if (!ctx.lastCustomerAt || ctx.now.getTime() - new Date(ctx.lastCustomerAt).getTime() > WHATSAPP_WINDOW_MS) {
      throw new Error("outside the 24-hour customer service window: a free-form reply is not allowed");
    }
    const d = { messageId: `wamid.fake-${this.delivered.length + 1}`, conversationId, text, at: ctx.now.toISOString() };
    this.delivered.push(d);
    return d;
  }
}
