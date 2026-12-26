# Before the first company

What must be true before real files, a pilot, or a paying company. Tick a line only when it has been done and checked. The owner decides.

## Before any real company file
- [ ] **A server of its own,** with encrypted connections, set up so that agents cannot reach the server's files or secrets (`WF_SANDBOX`, then enforce the gate `sandbox_required`; since 2026-12-25 the agents' program asks for it before real AI: it warns now, and refuses once enforced).
- [ ] **The money limit stops calls,** not only warns: enforce the gate `spend_caps`.
- [ ] **The company agrees in writing** that an AI model may read its files. For hard questions Opus 5.6 needs 30 days of data retention on the company's Anthropic account. A lawyer checks the wording.
- [ ] **Backups:** the keys envelope, a second disk, and one practised restore ([when-it-breaks](when-it-breaks.md)).
- [ ] **The web address is final.** Passkeys belong to it.

- [ ] **The server is set up as [hosting](hosting.md) says,** and checked line by line.

## Before the pilot
- [x] A first security review, and its findings fixed (2026-12-24, [review](security/review-2026-12-24.md)).
- [ ] The full audit with Cloudflare's tool (about 149 agents), and its findings fixed.
- [x] **Real AI on the company site:** one full request from asking to Outcome (2026-12-24, [first-runs](first-runs.md)).
- [ ] **Each connected tool tried once with a real account,** its numbers compared by hand with the tool's own page.
- [ ] **Each kind of change made and undone once in a real test shop and a real ad account.**
- [ ] A hard question on Opus, and asking further, on the site.
- [ ] **The other 28 exam questions,** and the whole exam with the model chosen by the work (`pnpm agent:exam --model fit`).
- [ ] **Three business owners watched on their first day** ([ADR-0094](adr/0094-easy-start.md)), without help, for half an hour each. Where they stop is mended first.
- [ ] **A real company's messy files,** with a person checking every answer.
- [ ] **A person reads the know-how notes** in `playbooks/`, above all the law and tax ones.
- [ ] A company can take its data with it, and have everything deleted.
- [ ] A written plan for a data leak: who does what in the first hour.
- [ ] Two-step sign-in is decided: passkeys are built, and not yet required.

## Before the first paying company
- [ ] **An outside security test.**
- [ ] Contract, privacy terms and consent wording checked by a lawyer.
- [ ] A second trusted person who can run and restore it.
- [ ] A load test with 100 made-up companies.
- [ ] Someone is told when the site is down.

## Before anything is sent to a customer
Nothing is sent today, and no channel is connected. If WhatsApp, a website chat or email is ever connected, these come **first**. They existed in the old Front Desk and are kept in the pull request of old code.
- [ ] An urgent medical message goes to a person before any model is called.
- [ ] "Stop" is honoured by code, in the customers' languages, and survives a deletion.
- [ ] No price, promise, link or payment detail that the company has not written down itself.
- [ ] Bulk sending and money need a second person's approval (gate `risk_review`).
- [ ] A lawyer checks the rules for messages (TRAI), personal data (DPDP) and WhatsApp.

## The owner's settings on GitHub
- [ ] Branch protection on `main` with "require review from code owners".
- [ ] The core verifier is still on Haiku; its file is protected, so only the owner can change it.
- [ ] The old Sales check and sample data (`domains/sales`, `domains/inbound`) are protected files nothing uses. Say the word and they go.

## What the real AI must still show about the machinery
- [ ] How often answers go back for correction, and whether three rounds are enough.
- [ ] Real cost against the worst case that is held back before each call.
- [ ] Whether real rate limits and errors look the way the code expects.
