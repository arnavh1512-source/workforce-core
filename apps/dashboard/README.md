# Workforce dashboard

Run `pnpm dashboard` with the repository's locked dependencies and open http://127.0.0.1:4810. Node 24 is recommended. No database, sign-in, provider configuration or API key is needed locally. The local listener accepts loopback hosts only.

Choose a saved scenario for Shopify BI, Sales or Inbound and run it. Run all executes the selected scenarios in order. An audit can complete with individual failed checks. Select a history row to see its values and evidence. History and JSON exports contain fixture results only. The last 50 runs are kept in browser storage.

The dashboard calls the existing domain implementations with a seeded store, saved web pages and scripted replies. The HTTP handler only accepts the scenarios declared in `services.ts`. Duplicate concurrent runs are rejected within one server process. It does not manage the database, run migrations, start worker daemons, send messages or expose the authenticated operator console.

## Hosting

Use a private Vercel project with Node 24 and deployment protection for all URLs. Deploy from the repository root using `vercel.json`. The static dashboard is under `public` and the fixture endpoint is `api/run.mjs`. A same-origin request header prevents accidental cross-site form posts. It provides no user authentication. Keep deployment protection enabled and verify anonymous requests cannot load the dashboard before sharing a URL.

## Checks

Run `pnpm typecheck` and `pnpm test:unit test/unit/dashboard.test.ts test/unit/boundaries.test.ts`. Verify each scenario, history filters, export, reload, and clear confirmation in a browser. Browser-only data is per origin, so hosted and local history are independent.
