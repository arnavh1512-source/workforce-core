import { maskPhones } from "../console/html.ts";
import { foldText, maskSensitive } from "../ingest/sensitive.ts";

/**
 * What of a person's feedback text may leave their company (ADR-0049): email
 * addresses and payment ids removed; account, card, ID, phone and any other long number masked
 * to its last 4. Names cannot be found for certain and are not removed: the
 * page says so and shows the person the exact result before it is sent.
 */
export const MAX_FEEDBACK = 2000;

/** Anything written with an @: an email address or a payment id, whose handle is often a name. */
const EMAIL = /[^\s@<>()[\]"',;:]+@[^\s@<>()[\]"',;:]*[^\s@<>()[\]"',;:.!?]/g;
/** Control characters, and characters that reverse or hide the reading order. */
const HIDDEN = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g;

const once = (text: string): string =>
  maskPhones(maskSensitive(foldText(text).replace(EMAIL, "[email removed]")))
    // Whatever the rules above left that is still seven digits or more in a row.
    .replace(/\d{7,}/g, (d) => `XXXX${d.slice(-4)}`);

export function shareText(input: string): string {
  let text = input.replace(/\r\n?/g, "\n").replaceAll("\t", " ").replace(HIDDEN, "").trim();
  // Until nothing changes, so what was shown to the person is exactly what is stored.
  for (let i = 0; i < 4; i++) {
    const next = once(text).trim();
    if (next === text) break;
    text = next;
  }
  return text;
}
