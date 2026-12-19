import { deepStrictEqual as assertEquals } from "node:assert/strict";
import { deliveryAccepted } from "./delivery.ts";

Deno.test("accepted deliveries release the unused receipt", async () => {
  const response = Response.json({ name: "fixture" });
  assertEquals(await deliveryAccepted(response), true);
  const reader = response.body!.getReader();
  try {
    assertEquals((await reader.read()).done, true);
  } finally {
    reader.releaseLock();
  }
});

Deno.test("empty or interrupted receipts still count as accepted", async () => {
  const empty = new Response(null, { status: 204 });
  const interrupted = new Response(
    new ReadableStream({
      cancel() {
        throw new Error("connection closed");
      },
    }),
  );
  assertEquals(await deliveryAccepted(empty), true);
  assertEquals(await deliveryAccepted(interrupted), true);
});

Deno.test("failed delivery keeps the provider reason readable", async () => {
  const response = new Response("BadDeviceToken", { status: 400 });
  assertEquals(await deliveryAccepted(response), false);
  assertEquals(await response.text(), "BadDeviceToken");
});
