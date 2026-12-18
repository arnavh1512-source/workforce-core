# Compliance assumptions

**This is not legal advice.** These are the assumptions the code is built on, so that the owner and a lawyer can check them before anything real is connected. Each one is **assumed and flagged**: the code follows a conservative reading, and nothing here has been reviewed by a lawyer. Where the law is unclear, the code takes the stricter option.

Laws referred to (India, where the first clients are):
- the Digital Personal Data Protection Act 2023 (DPDP) and its rules;
- TRAI's rules on unsolicited commercial communication (TCCCPR 2018);
- the WhatsApp Business messaging and commerce policies.

All channels in this repository are fakes. Nothing is sent to a real person.

## Inbound responder (`domains/inbound`)

### Consent
- **Assumed:** a customer who messages a business first has started the conversation, and replying to that message, about that message, is expected.
- **Flagged:**
  - The responder never starts a conversation.
  - It sends nothing to a customer who has not written in.
  - It sends no marketing.
- **Code:** the responder only replies to an inbound message. On WhatsApp, `FakeWhatsApp` refuses a free-form reply outside 24 hours of the customer's last message, which is WhatsApp's customer-service window. Template messages outside the window are not built.

### Opt-out
- **Assumed:** a customer may stop messages at any time, in their own words, and this must take effect at once.
- **Code:**
  - STOP, UNSUBSCRIBE, OPT OUT, "don't message me", and the Hindi or Gujarati "band karo" / "message band" opt the customer out in code, before any model call.
  - One confirmation is sent, then nothing until the customer writes START.
  - The opt-out is kept per business.
- **Flagged:** the owner must confirm which opt-out words their customers actually use, and whether an opt-out on one channel should apply to all channels. Today it is per conversation and channel.

### Data kept
- **Kept:**
  - the conversation's messages, for the business only;
  - handoff records (the reason, a masked note, and the transcript for the person who takes over);
  - booking holds (service, slot and date).
- **Not kept:** the customer's raw phone number or email in the store. The conversation key is a hash of business and customer.
- **Masked:** phone numbers and emails in notes, summaries and logs.
- **Separate:** each business's data is separate (ADR-0024 and ADR-0032). No business, and no model working for one, can read another's.
- **Flagged:**
  - **Retention period.** It is not set; the fakes keep data in memory only. Before real use, the owner must choose one (for example 90 days for conversations, longer for bookings if the clinic's records rules require it) and a deletion job must be built.
  - **Customer data requests.** Access, correction and erasure under DPDP need a process. There is none yet.
  - **Notice.** The business must tell customers that replies may come from an automated assistant and how their data is used. The wording is the business's decision.
  - **Health data.** A clinic's customers may mention symptoms. These are treated as sensitive: urgent ones go straight to a person, and no medical advice is given. Whether more is needed (consent for health data, how long it is kept) is a question for a lawyer.

### No medical advice
- **Code:**
  - The responder never gives medical advice. It never suggests medicines, doses, diagnoses, home remedies or reassurance ("nothing serious").
  - The check `inbound.no_medical_advice` blocks such replies, and a medical question goes to a person.
  - Urgent symptoms go to a person with no model call, and the customer is given the business's emergency line.
- **Flagged:** the urgent-symptom patterns are a fixed list. They will miss some phrasings. They must be reviewed with the clinic, and the clinic must make sure a person watches handoffs during opening hours.

### Prices, hours and promises
- **Code:** the responder may state only facts in the business's own knowledge base, and must cite them (`inbound.answers_from_kb`). It makes no promises (discounts, "free", guarantees) that are not in the knowledge base.
- **Flagged:** the business is responsible for keeping its knowledge base correct. A wrong price in the knowledge base will be quoted.

## Sales outreach (`domains/sales`, to be built)
This section will be filled in when the Sales domain is built. The rules it must follow:
- cold outreach is draft-only;
- a person sends it manually;
- the send gate is off by default;
- TRAI, DPDP and the WhatsApp Business policy are assumed and flagged, not legal advice.
