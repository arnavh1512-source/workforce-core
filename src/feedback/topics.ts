/** The fixed lists (also checked by migration 0040). No department is a topic: it would tell the maker which one a person is in. */
export const TOPICS = {
  home: "Home page",
  files: "Files",
  courier: "Courier",
  account: "Sign-in and my account",
  file_sorter: "File Sorter (agent)",
  guide: "Guide (agent)",
  competitor_analyst: "Competitor Analyst (agent)",
  marketing: "Marketing (agent)",
  other: "Something else",
} as const;
export type Topic = keyof typeof TOPICS;
export const AGENT_TOPICS: ReadonlySet<string> = new Set(["file_sorter", "guide", "competitor_analyst", "marketing"]);
export const isTopic = (t: string): t is Topic => Object.hasOwn(TOPICS, t);

export const KINDS = {
  wrong_result: "Gives a wrong result",
  not_working: "Does not work",
  too_slow: "Too slow",
  hard_to_understand: "Hard to understand or use",
  missing: "Something is missing",
  praise: "Praise",
  other: "Other",
} as const;
export type Kind = keyof typeof KINDS;
