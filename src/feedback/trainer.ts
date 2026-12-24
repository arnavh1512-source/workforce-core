import { AGENT_TOPICS, KINDS, TOPICS, type Kind, type Topic } from "./topics.ts";

/**
 * The Trainer goes through each group of clear feedback with the Feedback Agent
 * (ADR-0049). Rules and templates for now. It only proposes: no agent is changed.
 */
export type Proposal = { needsAppChange: boolean; agent: string | null; teach: string | null; measure: string; summary: string };

const LESSONS: Partial<Record<Kind, string>> = {
  wrong_result: "Check the result against the source before giving it, and ask the person when unsure.",
  hard_to_understand: "Answer in plain, short words, and say what to do next.",
  other: "Review these examples with a person, then write the rule the agent should follow.",
};
const AGENT_NAMES: Partial<Record<Topic, string>> = { file_sorter: "File Sorter", guide: "Guide" };

export function propose(topic: string, kind: string): Proposal {
  const about = `${TOPICS[topic as Topic] ?? topic}: ${(KINDS[kind as Kind] ?? kind).toLowerCase()}`;
  const measure = `In the next four weekly reviews, fewer companies report "${about}" and its average rating goes up.`;
  const teach = LESSONS[kind as Kind];
  if (AGENT_TOPICS.has(topic) && teach) {
    const agent = AGENT_NAMES[topic as Topic]!;
    return { needsAppChange: false, agent: topic, teach, measure, summary: `Training for ${agent}: ${teach}` };
  }
  // "Answers" is about an agent, but not about one that can be named from here.
  if (topic === "answers" && teach) return { needsAppChange: true, agent: null, teach: null, measure, summary: "Feedback does not say which agent answered: read the examples, then change that agent or the app." };
  return { needsAppChange: true, agent: null, teach: null, measure, summary: "Not something training can fix: needs a change to the app." };
}
