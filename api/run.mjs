// Node 24 can load the same erasable TypeScript used by the local service runner.
export default async function run(req, res) {
  const { default: handler } = await import("../apps/dashboard/handler.ts");
  return handler(req, res);
}
