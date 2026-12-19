import { deepStrictEqual as assertEquals } from "node:assert/strict";

Deno.test({
  name: "no-recipient notifications leave no background auth work",
  sanitizeOps: true,
  sanitizeResources: true,
  async fn() {
    const serve = Deno.serve;
    const get = Deno.env.get;
    const fetch = globalThis.fetch;
    const fixture = "fixture".repeat(6);
    const env: Record<string, string> = {
      SUPABASE_URL: "https://fixture.invalid",
      SUPABASE_SERVICE_ROLE_KEY: "fixture",
      NOTIFY_PARENT_INVOKE_SECRET: fixture,
    };
    type Handler = (request: Request) => Promise<Response>;
    let handle: Handler | undefined;
    try {
      // Exercise the real client without starting a listener or accessing a project.
      Object.defineProperty(Deno, "serve", {
        value: (handler: Handler) => {
          handle = handler;
        },
      });
      Deno.env.get = (name) => env[name];
      globalThis.fetch = (input) => {
        const url = new URL(input instanceof Request ? input.url : input);
        if (url.pathname === "/rest/v1/rpc/is_feature_enabled") {
          return Promise.resolve(Response.json(true));
        }
        if (url.pathname === "/rest/v1/parent_student_links") {
          return Promise.resolve(Response.json([]));
        }
        throw new Error("Unexpected notification request");
      };
      await import("./index.ts");
      if (!handle) throw new Error("Missing notification handler");
      const result = await handle(
        new Request("https://fixture.invalid", {
          method: "POST",
          headers: { "x-notify-secret": fixture },
          body: JSON.stringify({
            student_id: "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
            status: "late",
          }),
        }),
      );
      assertEquals(result.status, 200);
      assertEquals(await result.json(), { sent: 0 });
    } finally {
      Object.defineProperty(Deno, "serve", { value: serve });
      Deno.env.get = get;
      globalThis.fetch = fetch;
    }
  },
});
