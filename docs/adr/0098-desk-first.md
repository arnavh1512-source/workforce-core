# ADR-0098: After signing in, the simple desk

**Status:** Built, tested with made-up data only (2026-12-27). It changes where [ADR-0083](0083-town-is-the-dashboard.md) lets people arrive. Code: `startOf` in `src/workspace/town-routes.ts`.

## Context
The owner: "i want things simple for the companies so anyone can use this even though they dont know anything about ai", "i need it to be so simple that my mother can use it easily". Until now people on a computer arrived in the 3D town. Asked whether they should arrive at the simple desk instead, the owner said: "Simple desk first".

## Decisions
1. **Everybody arrives at the desk,** an admin too: one box to ask in, questions to press, their own answers, and what waits for them.
2. **The town stays,** one press away in the menu, unchanged.
3. **Whoever likes the town better can start there:** My account, Where I start. It is kept in that browser, for that person only. Those who had already chosen the town keep it.

## Limits
- Somebody who never chose, and was used to the town, now finds the desk first.
