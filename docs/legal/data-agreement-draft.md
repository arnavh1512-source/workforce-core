# Agreement on handling data: DRAFT

> **Draft for a lawyer, not a contract.** Written on 2026-12-25 from what the software does. Nobody may sign it before an Indian lawyer has read, corrected and completed it. Everything in [brackets] is open. The law named here (Digital Personal Data Protection Act, 2023, and its rules; the Information Technology Act, 2000) is named for the lawyer to check, not as advice.

**Between** [company, address, CIN] ("the Company") **and** [owner's legal name or firm, address, GSTIN] ("the Provider").

## 1. What this covers
The Provider runs Workforce for the Company. The Company decides which data goes in and why; the Provider handles it only to run Workforce for the Company, as the Company instructs by using it, and for nothing else.

## 2. Which data
| Kind | Examples |
|---|---|
| Files the Company adds | Sales, purchase, stock, staff and payment records; they may name employees, customers and suppliers |
| What people type | Questions, notes, answers, feedback, help messages |
| Accounts | Name, work email, departments, sign-ins, what somebody changed |
| Connected tools, if the Company connects them | What the tool gives to the Company's own key |

Not to be added: [health records, card numbers, passwords, children's data, Aadhaar numbers; lawyer to complete].

## 3. What the Provider promises
1. Uses the data only as in 1, never to train an AI model, never to sell, never for another company.
2. Keeps the Company's data apart from every other company's, and files encrypted with a key of the Company's own.
3. Sees counts and states of work, and what the Company's people send on purpose as help, feedback or a request. Does not open the Company's files, questions or answers, except [when the Company asks in writing for help with a named item].
4. Lets nobody else in, except those in 5, and binds anybody who works for the Provider to secrecy.
5. Sends, pays and publishes nothing for the Company. A change in a connected tool happens only after the Company's own admin has said yes to that change.
6. Tells the Company without delay, at the latest within [24 to 72] hours of knowing, if its data was seen, changed or lost by somebody who had no right, with what is known and what is being done, and helps with what the law asks of the Company.
7. Answers the Company's reasonable questions about security and shows the results of tests [once a year].

## 4. What the Company promises
1. Has the right to add what it adds, and has told its own people and customers what the law asks.
2. Chooses its admins with care, removes people who leave, and keeps its AI key and tool keys to itself.
3. Reads an answer before acting on it. Answers are advice made by a computer and can be wrong.

## 5. Who else receives data
| Who | What | Under whose account |
|---|---|---|
| The AI provider (today Anthropic) | What a job reads and writes | The Company's own account and terms |
| The hosting company [name, place of the server: India] | All data, stored; files encrypted | The Provider's |
| The database service, if used [name, region] | All data, stored; files encrypted | The Provider's |
| The payment company [Razorpay] | The Company's name, admin contact and payments; no files | The Provider's |

A new receiver only after telling the Company [30] days before; the Company may then end the agreement.
Data going to the AI provider may leave India [lawyer: transfer rules].

## 6. How long, and what happens at the end
1. Data stays while the agreement runs. A removed file waits in a bin [until erased].
2. At the end, or when the Company asks: a copy of its files and answers in usual formats, then everything of the Company is erased within [30] days, with a written confirmation. Copies in backups go when those backups expire, at the latest after [one year], and are not used for anything until then.
3. Kept longer only what the law orders, such as invoices, and a record without content that the erasing took place.

*State of the software on 2026-12-27: the copy and the erasing are built and tested with made-up data ([ADR-0099](../adr/0099-taking-the-data-and-leaving.md)). The software waits fourteen days between the request and the erasing, so [30] days above can be kept. Practise it once with your test company before promising it. [Lawyer: log lines that hold ids only are kept without an end; is that right?]*

## 7. Being available, and faults
[Hours of help, time to an answer, planned pauses, target of availability. Nothing is promised in the software today.] Backups are made daily and restoring is practised [monthly].

## 8. Money, responsibility, end
[Fee per department and month, GST, price changes with 30 days' notice; limit of responsibility, for example the fees of the last 12 months; notice of 30 days; law of India, courts at Ahmedabad.]

## 9. What we say openly
The product is new. It has been attacked by our own reviews and tools, not yet by an outside company. There is no certificate such as ISO 27001 or SOC 2.

---
**For the lawyer:** roles under the DPDP Act (is the Company the data fiduciary and the Provider the processor for all of it?), consent and notice towards employees, time limits for telling about a breach (also towards CERT-In), transfers abroad, erasure against duties to keep, limits of responsibility, stamp duty and signing online.
