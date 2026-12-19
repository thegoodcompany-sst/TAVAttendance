import { deepStrictEqual as assertEquals } from "node:assert/strict";
import {
  NOTIFIABLE_STATUSES,
  parsePayload,
  readPayloadText,
} from "./payload.ts";

const student = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";
const session = "11111111-2222-3333-4444-555555555555";

function post(body: BodyInit, length?: string) {
  return new Request("https://fixture.invalid", {
    method: "POST",
    headers: length ? { "content-length": length } : undefined,
    body,
  });
}

Deno.test("readPayloadText preserves split UTF-8 up to the 4 KiB boundary", async () => {
  const data = { student_id: student, status: "late", label: "例" };
  const json = JSON.stringify(data);
  const encoder = new TextEncoder();
  const text = json + " ".repeat(4096 - encoder.encode(json).length);
  const bytes = encoder.encode(text);
  const split = bytes.findIndex((byte) => byte >= 0x80) + 1;
  const body = new ReadableStream({
    start(controller) {
      controller.enqueue(bytes.subarray(0, split));
      controller.enqueue(bytes.subarray(split));
      controller.close();
    },
  });
  const result = await readPayloadText(post(body));
  assertEquals(result, text);
  assertEquals(parsePayload(result), data);
});

Deno.test("readPayloadText stops at the first excess byte even if the length is missing or short", async () => {
  for (const length of [undefined, "1"]) {
    const chunks = [new Uint8Array(4096), new Uint8Array(1)];
    const body = new ReadableStream({
      pull(controller) {
        const chunk = chunks.shift();
        if (!chunk) throw new Error("read past the size limit");
        controller.enqueue(chunk);
      },
    }, { highWaterMark: 0 });
    assertEquals(await readPayloadText(post(body, length)), null);
    assertEquals(body.locked, false);
  }
});

Deno.test("readPayloadText rejects declared oversize before reading and keeps the decoded size check", async () => {
  const request = post("{}", "4097");
  assertEquals(await readPayloadText(request), null);
  assertEquals(request.bodyUsed, false);
  const invalid = post(new Uint8Array(1500).fill(0xff));
  assertEquals(await readPayloadText(invalid), null);
});

Deno.test("parsePayload accepts late/absent/dismissed with valid student UUID", () => {
  for (const status of NOTIFIABLE_STATUSES) {
    const got = parsePayload(
      JSON.stringify({ student_id: student, status, session_id: session }),
    );
    assertEquals(got?.student_id, student);
    assertEquals(got?.status, status);
    assertEquals(got?.session_id, session);
  }
});

Deno.test("parsePayload rejects present and unknown statuses", () => {
  assertEquals(
    parsePayload(JSON.stringify({ student_id: student, status: "present" })),
    null,
  );
  assertEquals(
    parsePayload(JSON.stringify({ student_id: student, status: "excused" })),
    null,
  );
});

Deno.test("parsePayload rejects non-UUID student_id and malformed JSON", () => {
  assertEquals(
    parsePayload(JSON.stringify({ student_id: "not-a-uuid", status: "late" })),
    null,
  );
  assertEquals(parsePayload("{"), null);
  assertEquals(parsePayload("[]"), null);
  assertEquals(parsePayload("null"), null);
});

Deno.test("parsePayload rejects invalid optional session_id or dismissal_id", () => {
  assertEquals(
    parsePayload(
      JSON.stringify({
        student_id: student,
        status: "late",
        session_id: "bad",
      }),
    ),
    null,
  );
  assertEquals(
    parsePayload(
      JSON.stringify({
        student_id: student,
        status: "dismissed",
        dismissal_id: "nope",
      }),
    ),
    null,
  );
});
