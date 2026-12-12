// deno-lint-ignore-file no-import-prefix -- Use the same client as the Edge Function.
import { deepStrictEqual as assertEquals } from "node:assert/strict";
import { createClient } from "jsr:@supabase/supabase-js@2.109.0";
import { runCleanup } from "./worker.ts";

const student = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";
const legacy = `{${student.toUpperCase()}}`;
const slip = `result-slips/${student}/2026/slip.pdf`;
const photo = `student-photos/${legacy}/photo.jpg`;

const completed = { processed: 1, failed: 0, status: 200 };
const failed = { processed: 0, failed: 1, status: 200 };

function fixture(keys: string[]) {
  const objects = new Set(keys);
  const intents: { path: string; finalized_result_id: string | null }[] = [];
  const jobs = [{
    id: "00000000-1111-2222-3333-444444444444",
    student_id: student,
    attempts: 0,
    completed_at: null as string | null,
    last_error: null as string | null,
  }];
  const storage = {
    removal: "normal" as "normal" | "error" | "no-op",
    scans: 0,
    lease: null as string | null,
    lookupFails: false,
    lostLease: false,
  };
  const events: string[] = [];

  const fetch: typeof globalThis.fetch = async (input, init) => {
    const request = new Request(input, init);
    const { pathname, searchParams } = new URL(request.url);
    if (pathname === "/rest/v1/result_slip_upload_intents") {
      if (request.method === "GET") return Response.json(intents);
      if (
        storage.lease !== null &&
        searchParams.get("cleanup_claimed_at") !== `eq.${storage.lease}`
      ) {
        return Response.json([]);
      }
      if (request.method === "DELETE") {
        return Response.json(storage.lostLease ? [] : intents.splice(0));
      }
      storage.lease = (await request.json()).cleanup_claimed_at;
      return Response.json(intents);
    }
    if (pathname === "/rest/v1/student_storage_cleanup_queue") {
      if (request.method === "GET") return Response.json(jobs);
      const [job] = jobs;
      const lease = job.completed_at ? `eq.${job.completed_at}` : "is.null";
      if (
        searchParams.get("id") !== `eq.${job.id}` ||
        searchParams.get("completed_at") !== lease
      ) return Response.json([]);

      if (request.method === "DELETE") {
        events.push("complete");
        return Response.json(jobs.splice(0, 1));
      }
      Object.assign(job, await request.json());
      events.push(job.completed_at ? "claim" : "release");
      return Response.json([job]);
    }

    if (
      request.method === "HEAD" && pathname.startsWith("/storage/v1/object/")
    ) {
      if (storage.lookupFails) return new Response(null, { status: 400 });
      const key = pathname.slice("/storage/v1/object/".length);
      return new Response(null, { status: objects.has(key) ? 200 : 404 });
    }
    const bucket = pathname.split("/").at(-1);
    const body = await request.json();
    if (pathname === `/storage/v1/object/list/${bucket}`) {
      if (!body.prefix) storage.scans++;
      const prefix = body.prefix ? `${bucket}/${body.prefix}/` : `${bucket}/`;
      const entries = new Map();
      for (const key of objects) {
        if (!key.startsWith(prefix)) continue;
        const [name, child] = key.slice(prefix.length).split("/");
        entries.set(name, { name, id: child ? null : "file" });
      }
      return Response.json(
        [...entries.values()].slice(
          body.offset ?? 0,
          (body.offset ?? 0) + body.limit,
        ),
      );
    }
    if (
      request.method === "DELETE" &&
      pathname === `/storage/v1/object/${bucket}`
    ) {
      events.push(`remove ${bucket}`);
      if (storage.removal === "error") {
        return Response.json({ message: "synthetic failure" }, {
          status: 400,
        });
      }
      if (storage.removal === "normal") {
        for (const path of body.prefixes) {
          objects.delete(`${bucket}/${path}`);
        }
      }
      return Response.json([]);
    }
    return new Response(null, { status: 400 });
  };

  const client = createClient("https://test.invalid", "unused", {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { fetch },
  });
  return { client, jobs, objects, storage, events, intents };
}

Deno.test("verifies expired uploads before forgetting them and keeps finalized files", async () => {
  const { client, jobs, objects, storage, intents } = fixture([
    slip,
    slip + "-final",
  ]);
  jobs.length = 0;
  const path = slip.slice("result-slips/".length);
  intents.push(
    { path, finalized_result_id: null },
    { path: path + "-final", finalized_result_id: "saved" },
    { path: path + "-never-uploaded", finalized_result_id: null },
  );
  storage.removal = "no-op";
  assertEquals((await runCleanup(client)).status, 500);
  assertEquals(storage.lease, null);
  assertEquals(intents.length, 3);
  storage.removal = "normal";
  assertEquals(await runCleanup(client), {
    processed: 3,
    failed: 0,
    status: 200,
  });
  assertEquals([...objects], [slip + "-final"]);
  assertEquals(intents, []);
});

Deno.test("an unchanged folder cannot consume the entire cleanup budget", async () => {
  const { client, events, storage } = fixture([slip]);
  storage.removal = "no-op";
  assertEquals(await runCleanup(client), failed);
  assertEquals(events.filter((event) => event.startsWith("remove")).length, 3);
});

Deno.test("an inconclusive lookup or a lost lease cannot acknowledge an expired intent", async () => {
  const { client, jobs, intents, storage } = fixture([]);
  jobs.length = 0;
  intents.push({
    path: slip.slice("result-slips/".length),
    finalized_result_id: null,
  });
  storage.lookupFails = true;
  assertEquals((await runCleanup(client)).status, 500);
  assertEquals(intents.length, 1);
  assertEquals(storage.lease, null);
  storage.lookupFails = false;
  storage.lostLease = true;
  assertEquals((await runCleanup(client)).status, 500);
  assertEquals(intents.length, 1);
  storage.lostLease = false;
  assertEquals(await runCleanup(client), completed);
  assertEquals(intents, []);
});

Deno.test("an empty job needs only one root scan per bucket", async () => {
  const { client, storage } = fixture([]);
  assertEquals(await runCleanup(client), completed);
  assertEquals(storage.scans, 2);
});

Deno.test("drains nested files across pages and legacy roots before completing a job", async () => {
  const other = [
    `student-photos/${student}-backup/photo.jpg`,
    `result-slips/${student.slice(0, -1)}f/slip.pdf`,
  ];
  const slips = Array.from({ length: 101 }, (_, i) => `${slip}.${i}`);
  const { client, jobs, objects, events } = fixture([
    ...other,
    ...slips,
    photo,
  ]);

  assertEquals(await runCleanup(client), completed);
  assertEquals([...objects], other);
  assertEquals(jobs, []);
  assertEquals(events, [
    "claim",
    "remove result-slips",
    "remove result-slips",
    "remove student-photos",
    "complete",
  ]);
});

Deno.test("a failed removal releases the job for a subsequent invocation", async () => {
  const { client, jobs, objects, storage, events } = fixture([slip]);
  storage.removal = "error";
  assertEquals(await runCleanup(client), failed);
  assertEquals(events, ["claim", "remove result-slips", "release"]);
  assertEquals(jobs[0].completed_at, null);
  assertEquals(jobs[0].attempts, 1);
  assertEquals(jobs[0].last_error, "storage_cleanup_failed");
  assertEquals([...objects], [slip]);

  storage.removal = "normal";
  assertEquals(await runCleanup(client), completed);
  assertEquals(objects.size, 0);
  assertEquals(jobs, []);
});

Deno.test("a successful removal response with a remaining root key keeps the job pending", async () => {
  const key = `student-photos/${legacy}`;
  const { client, jobs, objects, storage, events } = fixture([key]);
  storage.removal = "no-op";
  assertEquals(await runCleanup(client), failed);
  assertEquals([...objects], [key]);
  assertEquals(events, [
    "claim",
    "remove student-photos",
    "remove student-photos",
    "remove student-photos",
    "release",
  ]);
  assertEquals(jobs[0].attempts, 1);
  assertEquals(jobs[0].completed_at, null);
});
