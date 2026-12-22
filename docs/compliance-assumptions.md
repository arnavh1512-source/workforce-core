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
  - **Retention.** Nothing is stored yet: conversations, handoffs and holds live in memory and a restart clears them. So there is nothing to delete, and no deletion job was built. **Before a real store is added,** all of this must exist with it:
    - a period per client, chosen by a person, with no default: one for conversations, one for bookings (a clinic's records rules may require longer);
    - deletion of a conversation's messages **and** its copies: every handoff holds the full transcript and a note, and a hold names its conversation;
    - a preview, then a run by a person only, with a log of who, why, when and how many (the Sales pattern, ADR-0040);
    - deletion of one customer's data on request, found by the customer hash;
    - the opt-out kept after deletion, as the hash and channel only. Today the opt-out is a field of the conversation, so deleting the conversation would lose it;
    - a rule for open handoffs and future bookings: they must not be deleted while someone still needs them;
    - a check of agent task records, the channel provider's copy and backups, which this would not reach.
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

## Sales outreach (`domains/sales`)
The owner contacts local businesses (clinics, cafes, restaurants, hotels) about their websites. **Everything below is assumed and flagged, not legal advice.** The code is draft-only: the system never sends anything. The owner sends each approved message personally and records it.

### TRAI (unsolicited commercial communication, TCCCPR 2018)
- **Assumed:** a one-to-one message or call that the owner makes personally to a business's published number may still count as commercial communication. Numbers registered on the National Customer Preference Register (DND) may not be contacted for commercial purposes, and bulk or automated telemarketing needs registration.
- **Code:**
  - No bulk or automated sending exists.
  - The send gate is off by default.
  - There is a daily cap (default 10 per client).
  - Quiet hours (default 21:00 to 09:00 India time) are recorded when breached (observe mode; a person can enforce them).
- **Flagged:**
  - The system does **not** check the DND register. The owner must check a number before calling or texting it, or use email.
  - Whether the owner's volume needs registration as a telemarketer is a question for a lawyer.

### DPDP Act 2023 (personal data)
- **Assumed:** a business's published phone number and email can be the personal data of its owner (for a small clinic or cafe they often are).
- **Kept:**
  - business name, category, city and website domain;
  - phone and email only as keyed one-way hashes (the key is kept outside the database), plus the last 4 digits or the email domain;
  - facts from public pages, each with its page and fetch time;
  - the pipeline history;
  - the do-not-contact list, as hashes or domains;
  - uploaded lead lists, as uploaded, **with full phone numbers and emails**, until deleted (ADR-0040);
  - after a deletion: a log (who, why, when, how many) and one record per send (when, how, by whom, not to whom).
- **Not kept:** full phone numbers or emails in lead records. Facts are masked before they are stored, and the console never shows a full number.
- **Opt-out:**
  - A business that says no is put on the do-not-contact list at once, by phone, email or domain.
  - That blocks new drafts, approval and recording a send.
  - The list is append-only, so a "no" cannot be undone by mistake.
- **Flagged:**
  - **Retention:** the periods are the owner's choice, per client, on the console's Retention page. There is no default: until one is chosen, nothing is ever deleted. Then a person must look and run it; nothing runs by itself. How long is right is a question for a lawyer.
  - **Erasure requests:** a person can delete one lead's data on request. Hashes of its phone, email and identity stay on the do-not-contact list, so that it is not contacted again. Keeping them after an erasure request is an assumption to check with a lawyer. A person must check who is asking; the code cannot.
  - **Not reached by a deletion:** database backups, exports, engine task records if the pipeline runs as engine tasks, and free text typed in do-not-contact reasons and settings notes (ADR-0040). Do not write names there, and set a lifetime for backups.
  - **Access and correction requests** still need a process.
  - **Notice:** a first message should say who is writing and how the contact was found (the public website). The drafts' opt-out line covers the way to say no.

### WhatsApp Business policy
- **Assumed:** WhatsApp Business messaging generally needs the person's opt-in before a business starts a conversation, and cold outreach over WhatsApp can get a number restricted.
- **Code:** a WhatsApp draft is possible, but nothing sends it.
- **Flagged:** the owner should use WhatsApp only with businesses that have written first or agreed to it, and use email or a call otherwise. This is not enforced in code; it is the owner's decision per lead.

### Honesty in messages
- **Code:**
  - Every statement about the business must rest on its audit or a stored fact.
  - Prices, discounts and "free" must come from the owner's offer file.
  - No pretended visits, referrals or meetings; no names not found in the facts.
  - No urgency or pressure; a plain opt-out line.
  These are the `sales.*` checks, in observe mode.
- **Flagged:** the checks are patterns, not understanding. The owner reads every draft before approving it.

## Business diagnosis (`domains/diagnosis`)
The client hands over its own files (bank, sales, invoices, appointments, reviews) and gets advice. **Assumed and flagged, not legal advice.**

### Financial and personal data
- **Assumed:** these files hold personal data of customers and staff (DPDP Act 2023) as well as confidential business data.
- **Code:** account, card, Aadhaar, PAN, GSTIN, UPI and phone numbers are masked to the last 4 characters when the file is read. The raw file is never stored. Customers are kept as hashes. Each client's data is separate.
- **Flagged:**
  - **Masking is by pattern.** An unusual format can slip through. Look at the preview before storing a file.
  - **Hashes are not anonymous.** A phone number can be tested against its hash by someone who holds the database.
  - **Names** of customers, staff and suppliers in descriptions are kept.
  - **Card data:** card numbers should not be in these files at all. If they are, that is a finding for the client to fix (PCI DSS).

### The owner's consent
- **Assumed:** the business owner agrees in writing to what is uploaded, why, and that an AI model may read masked records once a real model is connected.
- **Code** (ADR-0041): the console records who agreed, how it is evidenced, and what is covered: storing, an AI model reading masked records, how long an AI provider may keep what it is sent, and how long to keep records and reports. It keeps the history and can record a withdrawal.
- **Code:** importing a file, or using a live model, without that consent is audited and shown as a warning. It is **not refused** until a person enforces the gate `diagnosis_consent_recorded`.
- **Flagged:**
  - **Enforce that gate before the first real file.** Until then the system only warns.
  - **The system records what the operator typed.** It cannot tell whether the consent is genuine or legally enough. The wording of the letter needs a lawyer.
  - **Opus 5.6 needs 30 days of retention at the provider.** The owner must have agreed to that, or use Sonnet 5.6 or Haiku 5.5. The diagnosis challenger, verifier and synthesiser are on Opus 5.6 since 2026-12-22, so consent for a diagnosis must allow 30 days, and the account that pays (the company's own, see [costs.md](costs.md)) must have 30-day retention.

### Retention
- **Code** (ADR-0041): each client has its own two periods, for records and for reports. There is no default. A person opens the deletion page, sees what is due, and deletes it with a reason. A person can also erase everything Diagnosis holds for one client. Each deletion is logged without client content.
- **Flagged:**
  - **Nothing is deleted by itself, and nothing reminds you.** Look at the deletion page regularly.
  - **Which periods are right** is not decided here. Tax and accounting rules may set a minimum.
  - **Withdrawing consent deletes nothing.** Delete as a second step if that is what was asked.
  - **Deletion does not reach** backups, database logs, the audit log (it keeps each file's fingerprint), or what an AI provider kept. Backups need their own expiry.
  - **An erasure also removes the consent history** in the system. Keep the signed letter elsewhere if you must be able to prove consent.
  - **Erasure covers Diagnosis only,** not the same client's data in other domains.

### What the advice is
- The report is analysis of the client's own records. It is not accounting, audit, tax, legal or medical advice. Code adds that line to every stored report; keep it in anything passed on.

