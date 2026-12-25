# ADR-0066: The old fixed-job engines are gone

Date: 2026-12-24. Status: done. The owner: "delete the old code or make a pr just for old codes only which we will not merge". Both were done.

## What went
- The Sales pipeline (ADR-0034), the Front Desk responder (ADR-0032), the five-role Finance team (ADR-0036), the Reports adapter, their console pages, evals and test bench (ADR-0062).
- They wrote the same thing every time. Every department now has one agent that knows its role ([ADR-0065](0065-ai-employees.md)).
- All of it is kept, whole, in a draft pull request that is never merged.

## What stays, and why
- `domains/diagnosis`: the new agents live here, with the file reading, masking and arithmetic they use.
- `domains/shopify-bi`: the owner's console (sign-in, companies, Stop) is built in it, together with the shop reports.
- The database tables and their rules (who may delete, do-not-contact, append-only), with their tests. A table is not dropped without the owner's word.
- Protected files: the Sales draft check with the two files it is written against, and the made-up sample data. Only the owner may say these go.

## Lost with it
The Front Desk's fixed safety rules (an urgent symptom goes to a person before any model is called, STOP is honoured by code). Nothing is sent to customers today. If a channel to customers is ever connected, those rules come back first.
