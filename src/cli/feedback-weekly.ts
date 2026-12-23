import { createPool } from "../db/pool.ts";
import { makeReview } from "../feedback/owner.ts";

/**
 * The weekly final review (ADR-0049): `pnpm feedback:weekly`, run by hand or by
 * the machine's scheduler, with the console's database login. It does nothing
 * if a review was made in the last 7 days or there is nothing new.
 */
const pool = createPool();
try {
  console.log(`made review ${await makeReview(pool, "weekly schedule", "weekly")}; see it in the console under Feedback review`);
} catch (err) {
  if ((err as { code?: string }).code !== "WF192") throw err;
  console.log(`no review made: ${(err as Error).message}`);
} finally {
  await pool.end();
}
