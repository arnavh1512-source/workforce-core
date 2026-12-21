import type { IncomingMessage, ServerResponse } from "node:http";
import { runService, type Service } from "./services.ts";

const pending = new Set<string>();

export default async function handler(req: IncomingMessage, res: ServerResponse) {
  const respond = (status: number, body: unknown) => {
    res.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store" });
    res.end(JSON.stringify(body));
  };
  if (req.method !== "POST") return respond(405, { error: "POST required" });
  if (req.headers["x-workforce"] !== "fixture" || (req.headers["sec-fetch-site"] && req.headers["sec-fetch-site"] !== "same-origin")) {
    return respond(403, { error: "Use the operator dashboard" });
  }
  const query = new URL(req.url ?? "/", "http://localhost").searchParams;
  const service = query.get("service") ?? "";
  const fixture = query.get("fixture") ?? "";
  if (pending.has(service)) return respond(409, { error: "Already running. Retry shortly." });
  pending.add(service);
  try {
    const result = await runService(service as Service, fixture);
    respond(200, result);
  } catch (e) {
    if (e instanceof RangeError) return respond(400, { error: "Unknown scenario" });
    respond(500, { error: "Fixture run failed. Review the service and retry." });
  } finally {
    pending.delete(service);
  }
}
