# Personal data and the law: what we assume

**This is not legal advice.** These are the assumptions the code is built on, so that the owner and a lawyer can check them before real companies use it. Nothing here has been reviewed by a lawyer. Laws meant: the Digital Personal Data Protection Act 2023 (DPDP) and its rules, TRAI's rules on commercial messages (TCCCPR 2018), and WhatsApp's business policies.

## A company's own files
The files hold personal data of customers and staff, and confidential business data.

- **Code:** originals are stored encrypted, with a key per company. Before an agent reads a file, account, card, Aadhaar, PAN, GSTIN, UPI and phone numbers are masked to the last characters. A company's data never reaches another company, and a person's request reads only the files that person may see.
- **To check:**
  - **Masking is by pattern.** An unusual way of writing a number can slip through. Names are kept.
  - **The AI provider reads what an agent reads,** under the company's own account. The company must agree to that in writing, and for hard questions to 30 days of storage at the provider (Opus 5.6).
  - **Card numbers** should not be in such files at all (PCI DSS). If they are, that is for the company to fix.
  - **Health data and data of children** are more sensitive. Whether more is needed is a question for a lawyer.

## Deleting
- **Code:** files go to a bin and can be put back. The older Sales and Finance records can be deleted for good, by a person only, after seeing what goes (ADR-0040, ADR-0041).
- **Code (2026-12-27):** a company takes a copy of everything, and has everything erased after fourteen days, by hand, with a written confirmation (ADR-0099).
- **To check:** which log lines the law orders kept and for how long: lines with ids only stay for ever today. Backups keep deleted data for up to a year ([when-it-breaks](when-it-breaks.md)). Requests to see, correct or erase personal data need a process; there is none yet.

## What the advice is
An answer is analysis of the company's own files. It is not accounting, audit, tax, legal or medical advice, and it judges no person. The agents are told to say when a professional is needed.

## Messages to people
**Nothing is sent to anyone.** Agents write drafts; a person sends them. For that person:
- A message or call to a business may count as commercial communication even when written one at a time. Check the Do Not Disturb register, and do not send in bulk.
- WhatsApp generally wants the other person to have written first or agreed.
- Say who is writing and how the contact was found, and offer a plain way to say no. Keep a "no" for good.
- Never pretend a visit, a recommendation or a deadline.

If a channel to customers is ever connected, the rules in [before-launch.md](before-launch.md) come first.
