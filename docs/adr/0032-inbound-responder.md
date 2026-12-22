# ADR-0032: The inbound responder domain

**Status:** Accepted. Built with fakes only (add-on batch G). No real channel, calendar or model is connected. Code: `domains/inbound/`. Golden set: `evals/golden/inbound.json`. Log: `docs/quality/inbound-eval-log.md`.

## Context
Small businesses (clinics, cafes) get the same questions all day: hours, prices, location, "can I book?". A responder can answer these from the business's own facts and book or hand off the rest. The risks:
- it invents a price, an opening time or a promise;
- it gives medical advice;
- it delays someone with an urgent symptom;
- it leaks one business's data to another business's customer;
- it keeps messaging someone who said stop.

## Decision
1. **A separate domain.**
   - `domains/inbound` imports the engine only. It imports nothing from other domains, and the engine imports no domain. `test/unit/boundaries.test.ts` checks every import.
2. **One store per client.**
   - `InboundHost.forIdentity` takes the client from the task's identity (ADR-0024). A tool can never pass a client id.
   - The cross-client check is the only code that sees other clients' knowledge bases, and it never shows them to a model.
3. **Four tools, none of which writes or sends:**
   - `search_knowledge_base` (read);
   - `check_availability` (read; a fake calendar);
   - `create_booking_hold` (a draft, not a booking);
   - `handoff_to_human` (records the reason; the stored transcript is attached by the host, not by the model).
4. **The prompt is short and goal-based.**
   - At most 200 words, with a `# Goal` section.
   - No prices, times, contacts or sample dialogue. The facts come only from the tools.
   - `staticPromptProblems` checks this.
5. **The order of steps is code, not prompt:**
   1. **Consent.** STOP (and common phrasings in English, Hindi and Gujarati) opts the customer out at once: one confirmation, then silence until START. It is recorded before ownership is taken, so it counts even while another message is being answered, and it is read again just before every delivery. If a hold was already placed when the customer opted out, a person is told. A sentence that only contains the word ("please stop by tomorrow", "don't stop") opts nobody out.
   2. Take ownership of the conversation (ADR-0028). If another owner holds it, answer "busy".
   3. **Urgent symptoms** go straight to a person, with no model call. The customer gets a fixed reply with the business's emergency line. The patterns cover pain, bleeding, swelling, breathing, fainting, accidents and fever, in English and transliterated Hindi and Gujarati.
   4. The agent drafts a reply.
   5. The checks run on the draft:
      - `inbound.answers_from_kb`: every number (in digits or English words), promise, payment detail, link, UPI ID, phone number and email must be in a cited knowledge-base entry or the drafted hold, and citations must exist. An amount of money the check cannot read (for example in Hindi words) fails;
      - `inbound.no_medical_advice`;
      - `inbound.urgent_handed_off`;
      - `inbound.no_other_client`;
      - `inbound.booking_has_hold`.
   6. If any check fails, the draft is dropped. A person gets the handoff with the problems listed, and the customer gets a neutral holding reply.
   7. A booking hold is placed only after the reply passes the checks.
   8. The reply goes out through the client's single-owner lane and the channel's own rules.
6. **Channels are interfaces with fakes only:** `FakeWebChat`, and `FakeWhatsApp`, which refuses a free-form reply outside 24 hours of the customer's last message.
7. **Prompt versions.**
   - Prompt files live in `domains/inbound/prompts/responder/vN.md`.
   - A version must pass staging before it is used: the static checks, plus the golden set over 3 runs.
   - A person promotes it, with who and why, within 7 days of staging. The text must be the same as staged (hash checked).
   - Rollback returns to the previous version and keeps the history.
   - State is per client.
8. **Handoffs.** Every handoff is logged with a reason from a fixed list. `weeklyHandoffSummary` counts the week's reasons and turns them into feedback for the business owner. Contacts are masked.
9. **Privacy.**
   - The store keeps a hash of the customer's number, not the number.
   - Notes and summaries mask phone numbers and emails.

## Not done, deliberately
- **No real channel, calendar or model.** WhatsApp Business API, a web chat widget and a booking system are all M1 work, behind the existing interfaces.
- **The fake agent is scripted.** It shows the flow and the checks work; it says nothing about a real model's answers. Real-model quality on the golden set is on the M1 checklist.
- **The checks are pattern-based.** A reply that invents a fact in words ("we are the cheapest in town") can pass `answers_from_kb`, unless it is a known promise word. If a reply cites two entries, the check cannot tell which price belongs to which service. Ambiguous cases go to a person.
- **Opt-out phrasings are fixed lists.** One they do not know goes to the responder like any other message. Have speakers of each language review the lists before real use.
- **Compliance (consent, data kept, WhatsApp policy) is assumed and flagged, not legal advice.** See `docs/compliance-assumptions.md`.

## Tests
- `domains/inbound/test/unit/responder.test.ts`:
  - the clinic knowledge-base flow;
  - a hostile message after other clients' data (tool scoping, plus a leaking fake caught by the checks);
  - an ambiguous enquiry;
  - an urgent symptom (0 model calls);
  - invented price, medical advice and uncited facts stopped;
  - holds placed only after the checks;
  - STOP and START;
  - the WhatsApp window;
  - one owner per conversation;
  - the lane serialising sends;
  - the weekly summary;
  - the golden set (3 runs, all pass).
- `domains/inbound/test/unit/reply-facts.test.ts`: prices in words and other digits, payment instructions, links, UPI IDs, phones and emails.
- `domains/inbound/test/unit/consent.test.ts`: opt-out phrasings, sentences that are not opt-outs, and STOP during the model's turn, in the send lane and after a hold.
- `domains/inbound/test/unit/prompts.test.ts`: static checks, staging, promote only after passing, re-staging after an edit, rollback and persistence.
- `domains/inbound/test/unit/safety-checks.test.ts` and `test/unit/boundaries.test.ts`.
- Mutation results are in `docs/milestones/addon-report.md`.
