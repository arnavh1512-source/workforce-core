/**
 * The actions that need a fresh check: "confirm it is you", at most 5 minutes old and
 * for that one action (ADR-0054). Gate fresh_check starts in observe mode; to enforce:
 *   SELECT wf.set_gate_mode('fresh_check', 'enforce', 'what you tried first');
 * Company actions are refused by the database (migration 0046). Owner actions are
 * refused by the console, which asks the database (wf.ws_owner_fresh_take).
 * Adding and removing a passkey and making backup codes are always enforced.
 */
export const COMPANY_FRESH: Readonly<Record<string, string>> = {
  stop: "stop your company's agents",
  user_disable: "remove this person's access",
  make_admin: "make this person a company admin",
  quote_accept: "accept this quote",
  signin_rules: "change how people sign in",
  device_add: "add a device",
  device_remove: "remove a device",
  codes: "make new backup codes",
  ai_key: "add, replace or remove your company's AI key",
  tool_key: "connect a tool, or allow changes in it",
  reset_link: "make a new sign-in link for this person",
};

export type OwnerFresh = { action: string; path: RegExp; /** only when this is true of the form */ when?: (form: Map<string, string[]>) => boolean };
export const OWNER_FRESH: readonly OwnerFresh[] = [
  { action: "waive", path: /^\/maker\/quotes\/[0-9a-f-]{36}\/waive$/ },
  { action: "agent_approve", path: /^\/maker\/agents\/[0-9a-f-]{36}\/approve$/ },
  { action: "resume_all", path: /^\/stop\/start$/, when: (f) => !f.get("project")?.[0] },
  { action: "price_list", path: /^\/maker\/prices(\/\d{1,15}\/undo)?$/ },
  // Not the "suggest" button of the same form: it changes nothing.
  { action: "company_create", path: /^\/companies$/, when: (f) => !f.has("suggest") },
  { action: "department_off", path: /^\/companies\/[a-z][a-z0-9-]{1,40}\/departments$/, when: (f) => f.get("on")?.[0] !== "yes" },
  { action: "company_disable", path: /^\/companies\/[a-z][a-z0-9-]{1,40}\/disable$/ },
  // Either link lets whoever holds it choose an admin's password.
  { action: "reset_link", path: /^\/companies\/[a-z][a-z0-9-]{1,40}\/reset-link$/ },
  { action: "invite_admin", path: /^\/companies\/[a-z][a-z0-9-]{1,40}\/invite-admin$/ },
];
export const OWNER_WORDS: Readonly<Record<string, string>> = {
  waive: "give an agent free", agent_approve: "approve this agent", resume_all: "start all agents again", price_list: "change the price list",
  company_create: "create a company", department_off: "switch a department off", company_disable: "disable a company", device_add: "add a device", device_remove: "remove a device", codes: "make new backup codes",
  reset_link: "make a password reset link for a company's admin", invite_admin: "make an invite link for a company's admin",
};
