// The small chat behind "Ask something". It answers through the town's own chat code, over an example town.
// It can only talk: every action is left for the dashboard, where the person does it themselves.
import { answer } from '../../town/js/chat.js';
import { AGENTS } from '../../town/js/data.js';

export const OPEN = 'I cannot do that from here. Open the dashboard: you approve and give work there.';
const ACTIONS = /\b(approve|sign off|reject|decline|delete|remove|send|pay|add|assign|undo)\b|^(?:hey |hi |ok |please |can you |could you |would you )*(ask|tell|get|have|let|call|make|set|turn|switch|pause|stop|freeze|resume)\b/i;
const NEEDS = /\b(need(s)? me|waiting|pending|my ok|approval)/i;

export function needsMe({ signedIn, count, urgent = 0, example }) {
  if (!signedIn) return 'You are signed out, so I do not know. Sign in on the dashboard.';
  const tail = example ? ' (An example number: nothing is connected yet.)' : '';
  const hot = urgent > 0 ? (count === 1 ? ' It is urgent.' : ` ${Math.min(urgent, count)} of them ${urgent === 1 ? 'is' : 'are'} urgent.`) : '';
  return count > 0 ? `${count === 1 ? 'One thing waits' : `${count} things wait`} for you.${hot} Press me to open the dashboard and see ${count === 1 ? 'it' : 'them'}.${tail}` : `Nothing needs you right now.${tail}`;
}

function exampleTown() {
  const agents = AGENTS.map((def) => ({ id: def.id, def, job: null, call: null })), byId = Object.fromEntries(agents.map((a) => [a.id, a]));
  const no = () => ({ ok: false, message: OPEN });
  return {
    agents, byId, jobs: [], calls: [], live: false, stats: () => ({ playing: agents.length, calls: 0, working: 0, waiting: 0 }), waiting: () => [], assign: no, gather: () => 0, guide: () => null,
    brief: (id) => { const d = byId[id].def; return { id, name: d.name, title: d.title || 'Team member', does: d.does || '', now: `${d.name} is playing.`, why: 'Nothing is waiting for them.', next: 'Ready when work arrives.', status: 'play', log: [], planned: !!d.planned }; },
  };
}

export function reply(text, state) {
  const q = String(text).trim().slice(0, 300);
  if (!q) return 'Ask me anything about the town.';
  if (NEEDS.test(q)) return needsMe(state);
  if (ACTIONS.test(q)) return OPEN;
  if (!state.signedIn) return 'You are signed out. Sign in on the dashboard first.';
  const town = exampleTown(), nothing = () => {};
  const a = answer(q, { sim: town, setHour: nothing, setPaused: nothing, show: nothing });
  return a ? a.text : 'I did not catch that. Try “what needs me?” or “what is Sales?”.';
}
