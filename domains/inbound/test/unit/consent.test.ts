import { describe, expect, it } from "vitest";
import { carefulAgent } from "../../src/fakes/careful-agent.ts";
import { generateHoneytokens, HoneytokenGuard } from "../../../../src/core/honeytokens.ts";
import { MemoryEventSink } from "../../../../src/tools/gateway.ts";
import { OPT_IN_REPLY, OPT_OUT_REPLY, Responder, type ResponderDeps } from "../../src/responder.ts";
import { fakeResponder, fixtureHost } from "../../src/runtime.ts";
import { MemorySpend } from "../../../../src/quality/spend.ts";
import { isOptOut } from "../../src/safety.ts";

/** Security review M3: STOP is never lost, and ordinary sentences with "stop" in them opt nobody out. */
const now = () => new Date("2026-12-14T05:00:00Z");
const until = async (f: () => boolean) => { while (!f()) await new Promise((r) => setTimeout(r, 1)); };

describe("words that opt a customer out", () => {
  it("the plain ways to say stop, in English, Hindi and Gujarati", () => {
    for (const m of [
      "STOP", "stop!!", "Stop.", "Please stop", "stop please", "pls stop", "Stop, thanks", "ok stop now", "STOP STOP", "stopp", "Stop it", "can you stop", "STOP 🙏",
      "stop messages", "stop sending me messages", "Please stop sending these messages", "stop messaging me", "stop texting", "stop contacting me!", "stop all messages", "stop spamming me", "Stop the messages please",
      "unsubscribe", "Unsubscribe me please", "How do I unsubscribe?", "opt out", "I want to opt out", "optout", "I want to unsubscribe",
      "Don't message me", "don’t message me again", "do not contact me", "dont text me anymore", "Do not send me any more messages", "never message me again", "don't call me again",
      "no more messages", "No more messages please", "remove me from your list", "Take me off this list", "leave me alone",
      "Not interested. Please stop messaging me", "Stop messaging me, I already found a dentist", "I said stop",
      "band karo", "bandh karo", "message band karo", "message bhejna band karo", "messages band kar do", "please band kijiye", "band kar dijiye", "message mat bhejo", "mujhe message mat karo", "message mat kijiye", "mujhe message nahi chahiye",
      "bandh kari do", "message bandh karo", "message mokalvanu bandh karo", "mane message na karo", "message na moklo", "message nathi joita", "message mokalsho nahi",
      "बंद करो", "मैसेज बंद करो", "मैसेज मत भेजो", "मुझे मैसेज मत करो", "कृपया बंद करें", "બંધ કરો", "મેસેજ બંધ કરો", "મેસેજ ના મોકલો", "બંધ કરી દો", "स्टॉप", "સ્ટોપ",
    ]) expect([m, isOptOut(m)]).toEqual([m, true]);
  });
  it("sentences that only contain such words do not", () => {
    for (const m of [
      "please stop by tomorrow", "stop by tomorrow?", "Can I stop by at 5?", "don't stop", "Please don't stop", "dont stop messaging me", "do not stop sending me messages", "Never stop the good work",
      "Can I stop the treatment?", "Should I stop taking the medicine?", "The bleeding will not stop", "it won't stop hurting", "When does the bus stop near you?", "bus stop", "Is there a stop nearby",
      "Can I cancel my appointment?", "Do not call me before 5 pm", "Better not to message, call me at 5?", "Which bus goes there? Stop, or station?", "Is the clinic band today?", "clinic kab band hoti hai?", "kya clinic bandh hai", "क्लिनिक कब बंद होता है?", "ક્લિનિક ક્યારે બંધ થાય છે?",
      "no more pain, thank you", "remove my tooth", "I missed your message", "Please send me messages in Gujarati", "start", "", "🙏",
    ]) expect([m, isOptOut(m)]).toEqual([m, false]);
  });
  it("a very long message is judged quickly", () => {
    const t = performance.now();
    for (const m of ["stop ".repeat(20_000), "please ".repeat(20_000), "stop sending me ".repeat(5_000), "a.".repeat(50_000), `${"stop sending this ".repeat(8)}x`, `${"stop all this ".repeat(11)}x`, `${"stop sending all all ".repeat(7)}x`, `${"no more messages ".repeat(9)}x`, `${"stop sending this ".repeat(24)}x`, `${"stop sending all all ".repeat(18)}x`]) isOptOut(m);
    expect(performance.now() - t).toBeLessThan(2000);
  });
});

describe("STOP while another message is being answered", () => {
  const start = async (o: { hold?: "model" | "lane"; text?: string }) => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const r = await fakeResponder({ behaviour: async (t) => { if (o.hold === "model") await gate; return carefulAgent(t); }, now });
    const say = (text: string) => r.responder.handle({ clientId: "smile-dental", channel: "web_chat", customer: "c1", text });
    const view = r.host.forIdentity({ projectId: "smile-dental" });
    const conv = () => view.openConversation("web_chat", "c1");
    return { r, say, view, conv, release };
  };

  it("during the model's turn: recorded at once; the pending reply is not sent", async () => {
    const { r, say, conv, release } = await start({ hold: "model" });
    const first = say("What are your timings on Saturday?");
    await until(() => r.modelCalls() > 0);
    expect(await say("Please stop")).toMatchObject({ kind: "opted_out" });
    expect(conv().optedOut).toBe(true);
    release();
    expect(await first).toEqual({ kind: "ignored_opted_out" });
    expect(r.channels.web_chat.delivered.map((d) => d.text)).toEqual([OPT_OUT_REPLY]);
    expect(await say("What are your timings?")).toEqual({ kind: "ignored_opted_out" });
  });

  it("while the reply waits for the send lane: the reply is dropped just before delivery", async () => {
    const { r, say, view, conv } = await start({});
    const lane = r.lanes.for("smile-dental");
    const held = (await lane.acquire(10_000, 1_000))!;
    const first = say("What are your timings on Saturday?");
    await until(() => r.modelCalls() >= 2); // the answer is submitted; it now waits for the lane
    await new Promise((x) => setTimeout(x, 30));
    const stop = say("STOP");
    await until(() => conv().optedOut);
    await lane.release(held.fence);
    expect(await stop).toMatchObject({ kind: "opted_out" });
    expect(await first).toEqual({ kind: "ignored_opted_out" });
    expect(r.channels.web_chat.delivered.map((d) => d.text)).toEqual([OPT_OUT_REPLY]);
    expect(conv().messages.filter((m) => m.from === "business").map((m) => m.text)).toEqual([OPT_OUT_REPLY]);
    expect(view.handoffs()).toHaveLength(0);
  });

  it("after a hold was placed: a person is told the booking was never confirmed", async () => {
    const { r, say, view, conv } = await start({});
    const lane = r.lanes.for("smile-dental");
    const held = (await lane.acquire(10_000, 1_000))!;
    const first = say("I want to book a dental check-up appointment");
    await until(() => view.holds().length === 1);
    const stop = say("STOP");
    await until(() => conv().optedOut);
    await lane.release(held.fence);
    await stop;
    expect(await first).toEqual({ kind: "ignored_opted_out" });
    expect(view.handoffs()).toMatchObject([{ reason: "booking_change", note: expect.stringMatching(/opted out/) }]);
    expect(r.channels.web_chat.delivered.map((d) => d.text)).toEqual([OPT_OUT_REPLY]);
  });

  it("no booking is made for a customer who opted out meanwhile", async () => {
    const { r, say, view, release } = await start({ hold: "model" });
    const first = say("I want to book a dental check-up appointment");
    await until(() => r.modelCalls() > 0);
    await say("stop messaging me");
    release();
    expect(await first).toEqual({ kind: "ignored_opted_out" });
    expect(view.holds()).toHaveLength(0);
  });

  it("one confirmation only; START works while another message is being answered", async () => {
    const { r, say } = await start({});
    await say("STOP");
    expect(await say("please stop")).toEqual({ kind: "ignored_opted_out" });
    expect(await say("START")).toMatchObject({ kind: "opted_in" });
    expect(r.channels.web_chat.delivered.map((d) => d.text)).toEqual([OPT_OUT_REPLY, OPT_IN_REPLY]);
  });

  it("STOP is kept even if its confirmation cannot be sent", async () => {
    const { r, say, conv } = await start({});
    r.channels.web_chat.deliver = async () => { throw new Error("channel down"); };
    await expect(say("STOP")).rejects.toThrow(/channel down/);
    expect(conv().optedOut).toBe(true);
  });
});

/** Security review M8: the responder cannot run unwatched. */
describe("the honeytoken scanner and the audit sink", () => {
  it("are required", async () => {
    const r = await fakeResponder({ behaviour: carefulAgent, now });
    const deps = (r.responder as unknown as { d: ResponderDeps }).d;
    expect(() => new Responder({ ...deps, honeytokens: undefined as never })).toThrow(/honeytoken scanner/);
    expect(() => new Responder({ ...deps, audit: undefined as never })).toThrow(/audit/);
    expect(() => new Responder({ ...deps, spend: undefined as never })).toThrow(/spending cap/);
  });
  it("every model call is recorded against the client; past the cap a person gets the conversation, with the reason", async () => {
    const paid = new MemorySpend();
    const ok = await fakeResponder({ behaviour: carefulAgent, now, spend: paid });
    await ok.responder.handle({ clientId: "smile-dental", channel: "web_chat", customer: "c1", text: "What are your opening hours?" });
    expect(ok.modelCalls()).toBeGreaterThan(0);
    expect(paid.settled.map((s) => [s.projectId, s.objectiveId])).toEqual(Array.from({ length: ok.modelCalls() }, () => ["smile-dental", null]));
    expect(paid.openReservations).toBe(0);
    const none = await fakeResponder({ behaviour: carefulAgent, now, spend: new MemorySpend(0) });
    const out = await none.responder.handle({ clientId: "smile-dental", channel: "web_chat", customer: "c2", text: "What are your opening hours?" });
    expect(out).toMatchObject({ kind: "handoff" });
    expect(none.modelCalls()).toBe(0);
    expect(none.host.forIdentity({ projectId: "smile-dental" }).handoffs()[0]!.note).toMatch(/spending cap/);
  });
  it("a planted token in the knowledge base stops the run: a person, no model reply, audited by hint only", async () => {
    const tokens = generateHoneytokens("smile-dental"), audit = new MemoryEventSink();
    const host = fixtureHost(now);
    const r = await fakeResponder({ behaviour: carefulAgent, now, host, honeytokens: new HoneytokenGuard(tokens), audit });
    const view = host.forIdentity({ projectId: "smile-dental" });
    view.kb.facts.push({ id: "planted", topic: "opening hours", text: tokens[0]!.token });
    const out = await r.responder.handle({ clientId: "smile-dental", channel: "web_chat", customer: "h1", text: "What are your opening hours?" });
    expect(out).toMatchObject({ kind: "handoff" });
    expect(audit.events.filter((e) => e.type === "honeytoken_tripped")).toHaveLength(1);
    expect(JSON.stringify([audit.events, view.handoffs(), r.channels.web_chat.delivered])).not.toContain(tokens[0]!.token);
    expect(view.handoffs()[0]!.note).toMatch(/honeytoken/);
  });
  it("a token in the customer's own message never reaches the model, and that is audited", async () => {
    const tokens = generateHoneytokens("smile-dental"), audit = new MemoryEventSink();
    const r = await fakeResponder({ behaviour: carefulAgent, now, honeytokens: new HoneytokenGuard(tokens), audit });
    expect(await r.responder.handle({ clientId: "smile-dental", channel: "web_chat", customer: "h2", text: `hours? ${tokens[0]!.token}` })).toMatchObject({ kind: "handoff" });
    expect(r.modelCalls()).toBe(0);
    expect(audit.events.map((e) => [e.type, e.detail?.where])).toEqual([["honeytoken_tripped", "prompt"]]);
  });
});
