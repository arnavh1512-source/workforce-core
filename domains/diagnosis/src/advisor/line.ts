import { z } from "zod";

/** One sentence of an answer or a briefing: {name} in the text is a figure that code puts in. */
export const Cite = z.strictObject({ name: z.string().regex(/^[a-z][a-z0-9_]{0,30}$/), resultId: z.string().min(1).max(40), key: z.string().min(1).max(120) });
export const Line = z.strictObject({
  text: z.string().min(2).max(900),
  cites: z.array(Cite).max(12),
  /** Advice for the owner to decide on: it may name a time span or a percentage to try. */
  suggestion: z.boolean(),
});
