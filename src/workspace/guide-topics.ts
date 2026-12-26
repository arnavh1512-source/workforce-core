import { foldText } from "../ingest/sensitive.ts";

/**
 * Everything the Guide knows how to say (ADR-0048). Rules only, no model. Each
 * link is checked by a test against the real site; {department} stands for each
 * of the person's departments.
 */
export type Topic = { id: string; title: string; words: string[]; answer: string; links: Array<[href: string, label: string]>; admin?: boolean };

export const TOPICS: Topic[] = [
  { id: "add", title: "How do I add a file?", words: ["add", "upload", "drop", "put", "new file", "sort"],
    answer: "Drop it on the Home page and the File Sorter suggests where it belongs. Or drop it on a department's page and it goes straight into that department.",
    links: [["/drop", "Drop files here"], ["/d/{department}", "A department's page"]] },
  { id: "find", title: "Where is a file?", words: ["find", "search", "where", "file", "lost", "missing"],
    answer: "Type a word of its name in the box here. I look only in what you may see. Each department's page also has a search.",
    links: [["/d/{department}", "A department's page"]] },
  { id: "send", title: "How do I send something to another department?", words: ["send", "courier", "parcel", "request", "share", "another department"],
    answer: "Use the Courier of your department: send a file or a written request. They get only what you send, and you can withdraw it until they accept.",
    links: [["/d/{department}/courier/send", "Send with the Courier"], ["/d/{department}/courier", "Your Courier"]] },
  { id: "wanted", title: "How do I get a file from another department?", words: ["ask", "fetch", "need", "another department", "marketing file", "dash", "get a file"],
    answer: "On your department's page, press Ask Dash to fetch a file and say what you need. The other department decides which file to send, or says no. You are told when it arrives. You can also just ask for work: the agent asks for a file it lacks.",
    links: [["/d/{department}", "A department's page"]] },
  { id: "outcome", title: "Where is the finished work?", words: ["result", "results", "outcome", "finished", "done", "download", "report"],
    answer: "It arrives in Outcome, carried by Dash. Open a result to accept it, change it, or take it with you. To have something done, use Ask for work on a department's page.",
    links: [["/outcome", "Outcome"], ["/d/{department}/ask", "Ask for work"]] },
  { id: "goals", title: "How do I give out work?", words: ["give out work", "give out", "delegate", "goal", "goals", "assign", "task"], admin: true,
    answer: "Open Goals and write what you want. An agent proposes a task for each department; change it, then press Give out the work. The goal's page shows who is done, working or stuck.",
    links: [["/goals", "Goals"]] },
  { id: "how-we-do-it", title: "How do I teach the agents how we work?", words: ["how we do it", "playbook", "our way", "teach", "remember", "told", "kept answers", "instructions", "ask again"],
    answer: "On a department's page press How we do it. An admin writes the note, or has it drafted from the department's files, and nothing is used before Use this. Below it is what you told the agents when they asked something back: change or delete it there.",
    links: [["/d/{department}/how", "How we do it"]] },
  { id: "report", title: "How do I get a regular report?", words: ["regular report", "regular", "every day", "every week", "every month", "daily", "weekly", "monthly", "master report"], admin: true,
    answer: "Under Ambrose's box on your first page, or on Regular reports, choose every day, week or month and press Send me this regularly. It arrives in Outcome, for admins only, and each one uses your company's AI money. Press Stop to end it.",
    links: [["/reports", "Regular reports"]] },
  { id: "bin", title: "How do I get a removed file back?", words: ["removed", "deleted", "bin", "restore", "back", "trash"],
    answer: "Nothing is destroyed. Open the department's Bin and press Put back.", links: [["/d/{department}/bin", "Bin"]] },
  { id: "undo", title: "How do I undo a change?", words: ["undo", "mistake", "wrong", "reverse"],
    answer: "Open the file and History and undo. For something the File Sorter did, use Suggestions.", links: [["/suggestions", "Suggestions"]] },
  { id: "suggestions", title: "What are suggestions and questions?", words: ["suggestion", "question", "sorter", "accept", "decline", "agent", "waiting"],
    answer: "An agent changes nothing by itself. It suggests, and you accept or decline. When it is unsure it asks a question with likely answers.",
    links: [["/suggestions", "Suggestions"], ["/questions", "Questions"]] },
  { id: "access", title: "How do I get into another department?", words: ["access", "permission", "department", "cannot see", "not found", "join"],
    answer: "You see only your own departments. Ask a company admin to add you to the one you need. They do it under People.", links: [["/account", "My account"]] },
  { id: "tour", title: "What can the departments do?", words: ["tour", "meet", "departments do", "helpers", "getting started", "practice", "new here"],
    answer: "Meet your departments says what each one you may open can do now, what it needs, and what is only planned. You can practise there on a made-up file.",
    links: [["/meet", "Meet your departments"]] },
  { id: "data", title: "Can we take all our data, or have it erased?", words: ["export", "download everything", "all our data", "copy of our data", "erase", "delete everything", "leave", "stop using"], admin: true,
    answer: "Open Your company's data, under your name. There you download everything in one file. To leave, ask there for everything to be erased. The page says how it goes, and any admin can take it back.", links: [["/your-data", "Your company's data"]] },
  { id: "key", title: "Where do I add the AI key?", words: ["ai key", "api key", "anthropic"], admin: true,
    answer: "Open AI key. The key is stored encrypted and is never shown again.", links: [["/ai-key", "AI key"]] },
  { id: "password", title: "How do I change or reset my password?", words: ["password", "sign", "login", "log in", "forgot"],
    answer: "Change it under My account. If you forgot it, ask a company admin for a reset link.", links: [["/account", "My account"]] },
  { id: "people", title: "How do I invite or remove a person?", words: ["invite", "person", "people", "user", "staff", "remove person", "disable"], admin: true,
    answer: "Open People to invite, change departments or disable someone. What you change is listed under Changes, with undo.",
    links: [["/people", "People"], ["/changes", "Changes"]] },
  { id: "filing", title: "How do I let the File Sorter file without asking?", words: ["without asking", "automatic", "standing", "allow"], admin: true,
    answer: "Open the department's page. At the end, open Standing permissions and press Allow filing without asking. You can withdraw it at any time.",
    links: [["/d/{department}", "A department's page"]] },
];

const STOP = new Set(["where", "is", "are", "how", "do", "does", "can", "i", "my", "the", "a", "an", "to", "of", "in", "on", "for", "find", "me", "it", "and", "please"]);

/** The words of a question worth looking for. */
export const searchWords = (q: string): string[] => [...new Set(q.toLowerCase().split(/[^\p{L}\p{M}\p{N}._-]+/u).map((w) => w.replace(/^[._-]+|[._-]+$/g, "")).filter((w) => w.length >= 2 && !STOP.has(w)))].slice(0, 8);

/** Lower case, look-alike letters folded, one kind of apostrophe: what the rules match against. */
export const plain = (text: string) => foldText(text).toLowerCase().replace(/[’‘]/g, "'");
const escape = (w: string) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** The one matcher, for the Guide and the Help Agent: a topic's words as whole words ("address" is not "add"), best first. */
export function scoreTopics(text: string, admin: boolean): Array<{ topic: Topic; score: number }> {
  const t = plain(text);
  return TOPICS.filter((x) => admin || !x.admin)
    .map((topic) => ({ topic, score: topic.words.filter((w) => new RegExp(`\\b${escape(w)}s?\\b`).test(t)).length }))
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score);
}

/** The topics the Guide shows for a question. */
export const topicsFor = (q: string, admin: boolean): Topic[] => scoreTopics(q, admin).slice(0, 3).map((x) => x.topic);
