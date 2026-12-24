import type { ServerResponse } from "node:http";
import type { Project } from "../agents/projects.ts";
import { BadRequest, first } from "../console/body.ts";
import type { Safe } from "../console/html.ts";
import type { Tool } from "../connectors/types.ts";
import { SLUG, UUID } from "./file-routes.ts";
import type { WorkspaceFiles } from "./files.ts";
import { freeToolsPage } from "./project-pages.ts";
import type { Me, WorkspaceStore } from "./store.ts";
import { toolForm, toolsPage } from "./tool-pages.ts";

/** The connected tools pages (ADR-0069). Sign-in, origin and the form token are checked before these run; the database decides who may. */
export type ToolCtx = { res: ServerResponse; params: string[]; me: Me; session: string; form: Map<string, string[]> };
export type ToolSite = {
  store: WorkspaceStore;
  files: WorkspaceFiles | null;
  tools: readonly Tool[];
  toolsOn: boolean;
  /** The checked list of free tools (ADR-0072). */
  projects: readonly Project[];
  on(method: "GET" | "POST", path: RegExp, handler: (c: ToolCtx) => Promise<void>): void;
  show(c: ToolCtx, title: string, body: Safe, status?: number): Promise<void>;
  redirect(res: ServerResponse, to: string): void;
};

/** What the database holds at most, a little under: settings, and the sealed key. */
const MAX_SETTINGS = 1800;
const MAX_SECRET = 16_000;

const fits = (t: Tool, department: string) => (t.homes === "any" ? department !== "outcome" : t.homes.includes(department));
const refused = (code: string) => Object.assign(new Error("refused"), { code });

export function toolRoutes(site: ToolSite): void {
  const { store } = site;
  const on = (method: "GET" | "POST", path: string, handler: (c: ToolCtx) => Promise<void>) => site.on(method, new RegExp(`^${path}$`), handler);
  const admin = (c: ToolCtx) => {
    // The database refuses anyone else too; this is so that nothing they sent is read or repeated back.
    if (!c.me.isAdmin) throw refused("WF152");
  };
  /** The department and the tool named in the address: both there, and belonging together. */
  const named = async (c: ToolCtx) => {
    const department = await store.department(c.session, c.params[0]!);
    const tool = site.tools.find((t) => t.id === c.params[1]);
    if (!tool) throw refused("WF151");
    if (!fits(tool, department.slug)) throw refused("WF300");
    return { department, tool };
  };

  on("GET", `/d/(${SLUG})/tools`, async (c) => {
    const department = await store.department(c.session, c.params[0]!);
    const links = await store.tools(c.session, department.slug);
    await site.show(c, `${department.name}: connected tools`, toolsPage(c.me, department, links, site.tools, site.tools.filter((t) => fits(t, department.slug)), site.toolsOn, await store.toolChanges(c.session, department.slug)));
  });

  on("GET", `/d/(${SLUG})/free-tools`, async (c) => {
    // The database says first whether this person may see the department.
    const department = await store.department(c.session, c.params[0]!);
    if (department.slug === "outcome") throw refused("WF151");
    await site.show(c, `Free tools for ${department.name}`, freeToolsPage(department, site.projects));
  });

  const T = `/d/(${SLUG})/tools/([a-z][a-z0-9_]{1,30})`;
  on("POST", `${T}/open`, async (c) => {
    admin(c);
    const { department, tool } = await named(c);
    // Asked before the form is shown: the database wants a fresh "it is you", and no key has been typed yet.
    await store.toolOpen(c.session, department.slug, tool.id);
    // The same account settings again keep the same files; anything else is a new connection.
    const now = (await store.tools(c.session, department.slug)).find((l) => l.tool === tool.id);
    await site.show(c, `Connect ${tool.name}`, toolForm(c.me, department, tool, now?.settings));
  });

  on("POST", `${T}/set`, async (c) => {
    admin(c);
    const { department, tool } = await named(c);
    if (!site.files) throw new BadRequest("no master key");
    // Only the tool's own fields are read.
    const read = (secret: boolean) => tool.fields.filter((f) => f.secret === secret)
      .map((f) => ({ f, sent: first(c.form, `${secret ? "secret" : "set"}_${f.name}`), value: (first(c.form, `${secret ? "secret" : "set"}_${f.name}`) ?? "").replaceAll("\r\n", "\n").trim() }));
    const plain = read(false);
    const secret = read(true);
    const filled = (list: typeof plain) => Object.fromEntries(list.filter((x) => x.value).map((x) => [x.f.name, x.value]));
    // Never echoed: what is no secret is put back into the form, a key is typed again.
    const again = async (problem: string, status = 200) => {
      await store.toolOpen(c.session, department.slug, tool.id);
      await site.show(c, `Connect ${tool.name}`, toolForm(c.me, department, tool, filled(plain), problem), status);
    };
    // "Confirm it is you" sends the form again without the secret fields.
    if (secret.length && secret.every((x) => x.sent === undefined)) return again("Type the key again.");
    for (const x of [...plain, ...secret]) {
      if (!x.value && !x.f.optional) return again(`${x.f.label} is needed. Nothing was saved.`, 400);
      if (x.value && !new RegExp(x.f.shape.source, x.f.shape.flags.replace("g", "")).test(x.value)) return again(`${x.f.label} does not look right. Check it and type it again. Nothing was saved.`, 400);
    }
    const settings = filled(plain);
    const key = JSON.stringify(filled(secret));
    if (Buffer.byteLength(JSON.stringify(settings)) > MAX_SETTINGS || Buffer.byteLength(key) > MAX_SECRET) return again("That is too long. Nothing was saved.", 400);
    // Only an admin who just confirmed gets as far as sealing: the database checks both again.
    await store.toolOpen(c.session, department.slug, tool.id);
    const sealed = await site.files.sealToolKey(c.session, tool.id, key);
    await store.toolSet(c.session, department.slug, tool.id, settings, sealed.version, sealed.nonce, sealed.content);
    site.redirect(c.res, `/d/${department.slug}/tools`);
  });

  on("POST", `/tools/(${UUID})/read`, async (c) => {
    site.redirect(c.res, `/d/${await store.toolRead(c.session, c.params[0]!)}/tools`);
  });
  // Allowing asks "it is you" (the database says so); forbidding never does.
  for (const [what, allow] of [["allow", true], ["forbid", false]] as const) {
    on("POST", `/tools/(${UUID})/${what}`, async (c) => {
      site.redirect(c.res, `/d/${await store.toolAllow(c.session, c.params[0]!, allow)}/tools`);
    });
  }
  on("POST", `/tools/changes/(${UUID})/undo`, async (c) => {
    await store.changeUndo(c.session, c.params[0]!);
    const department = first(c.form, "department") ?? "";
    site.redirect(c.res, new RegExp(`^${SLUG}$`).test(department) ? `/d/${department}/tools` : "/");
  });
  on("POST", `/tools/(${UUID})/remove`, async (c) => {
    site.redirect(c.res, `/d/${await store.toolRemove(c.session, c.params[0]!)}/tools`);
  });
}
