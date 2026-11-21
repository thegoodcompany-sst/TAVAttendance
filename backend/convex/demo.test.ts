import { afterEach, expect, it, vi } from "vitest";
import { api, internal } from "./_generated/api";
import { iso, minute } from "./lib/common";
import { fixture, now } from "../tests/fixture";

const start = api.demo.start_quick_demo;
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

it("requires a session, an active staff profile, the workflow and runtime demo mode", async () => {
  const { t, lead } = await fixture();
  await expect(t.mutation(start, {})).rejects.toThrow("sessionExpired");
  await t.mutation(internal.settings.setDemoEnabled, { enabled: false });
  expect((await lead.client.query(api.teacher.my_profile)).demo_enabled).toBe(
    false,
  );
  await expect(lead.client.mutation(start)).rejects.toThrow("TP_DISABLED");
  await t.mutation(internal.settings.setDemoEnabled, { enabled: true });
  await t.mutation(internal.settings.setFlag, {
    key: "teacher_prompts",
    enabled: false,
  });
  await expect(lead.client.mutation(start)).rejects.toThrow("TP_DISABLED");
  await t.mutation(internal.settings.setFlag, {
    key: "teacher_prompts",
    enabled: true,
  });
  await t.run((ctx) => ctx.db.patch(lead.id, { active: false }));
  await expect(lead.client.mutation(start)).rejects.toThrow("TP_NOT_AVAILABLE");
  expect(await t.run((ctx) => ctx.db.query("lessons").collect())).toHaveLength(
    1,
  );
});

it("serves an admin's new roster and both exact instants over HTTP", async () => {
  const { admin, t } = await fixture();
  const response = await admin.client.fetch("/v2/start_quick_demo", {
    method: "POST",
    body: "{}",
  });
  expect(response.status).toBe(200);
  const receipt = await response.json();
  const detail = await admin.client.query(api.teacher.lesson_for_prompt, {
    p_lesson_id: receipt.lesson_id,
  });
  const started = Date.parse(detail.lesson.scheduled_start_at);
  expect(receipt).toEqual({
    lesson_id: expect.any(String),
    heads_up_at: iso(started + minute),
    attendance_at: iso(started + 2 * minute),
  });
  expect(detail.lesson).toMatchObject({
    accountable_teacher_id: admin.uuid,
    roster_count: 3,
    scheduled_end_at: receipt.attendance_at,
  });
  const scheduled = await t.run((ctx) =>
    ctx.db.system.query("_scheduled_functions").collect(),
  );
  expect(
    scheduled
      .filter((job) => job.name.endsWith("dispatchPlan"))
      .map((job) => job.scheduledTime)
      .sort(),
  ).toEqual([started + minute, started + 2 * minute]);
});

it.each([true, false])(
  "dispatches both quiet-hour stages once (cron first=%s)",
  async (cronFirst) => {
    const { t, lead, other, register } = await fixture();
    const night = Date.parse("2027-01-07T23:30:15.450+08:00");
    vi.setSystemTime(night);
    const seed = await t.mutation(internal.seed.demo, {
      email: other.email,
      minutes: 2,
    });
    const seeded = await t.run((ctx) =>
      ctx.db
        .query("notification_plans")
        .withIndex("demo", (q) => q.eq("demo", seed.tag))
        .collect(),
    );
    expect(Math.min(...seeded.map((p) => p.due))).toBe(
      Date.parse("2027-01-08T09:00:00+08:00"),
    );
    await register();
    const result = await lead.client.mutation(start);
    const { lesson } = await lead.client.query(api.teacher.lesson_for_prompt, {
      p_lesson_id: result.lesson_id,
    });
    const started = Date.parse(lesson.scheduled_start_at);
    expect([result.heads_up_at, result.attendance_at]).toEqual([
      iso(started + minute),
      iso(started + 2 * minute),
    ]);
    const plans = (
      await t.run((ctx) => ctx.db.query("notification_plans").collect())
    )
      .filter((p) => p.demo === "quick:" + lead.uuid)
      .sort((a, b) => a.due - b.due);
    expect(plans.map((p) => p.kind)).toEqual(["heads_up", "attendance"]);
    for (const plan of plans) {
      vi.setSystemTime(plan.due);
      if (cronFirst) await t.mutation(internal.queue.tick);
      await t.mutation(internal.queue.dispatchPlan, { plan: plan._id });
      await t.mutation(internal.queue.tick);
      // Run the leased send actions at this instant (without advancing to the next stage).
      await vi.advanceTimersByTimeAsync(0);
      await t.finishInProgressScheduledFunctions();
      const boxes = await t.run((ctx) =>
        ctx.db
          .query("outbox")
          .withIndex("plan_device", (q) => q.eq("plan", plan._id))
          .collect(),
      );
      expect(boxes).toMatchObject([{ status: "sent", attempts: 1 }]);
      const deliveries = await t.run((ctx) =>
        ctx.db
          .query("deliveries")
          .withIndex("outbox_attempt", (q) => q.eq("outbox", boxes[0]._id))
          .collect(),
      );
      expect(deliveries).toMatchObject([
        { outcome: "accepted", transport: "dry_run" },
      ]);
    }
  },
);

it("rate limits repeat taps and replaces only the caller's prior quick demo", async () => {
  const { t, lead, other, base, register } = await fixture();
  const first = await lead.client.mutation(start);
  const foreign = await other.client.mutation(start);
  vi.setSystemTime(now + 19_999);
  await expect(lead.client.mutation(start)).rejects.toThrow("TP_TOO_EARLY");
  await register();
  vi.setSystemTime(Date.parse(first.heads_up_at));
  await t.mutation(internal.queue.tick);
  const old = (await t.run((ctx) => ctx.db.query("outbox").collect())).find(
    (b) => b.demo === "quick:" + lead.uuid,
  )!;
  const second = await lead.client.mutation(start);
  expect(second.lesson_id).not.toBe(first.lesson_id);
  await expect(
    lead.client.query(api.teacher.lesson_for_prompt, {
      p_lesson_id: first.lesson_id,
    }),
  ).rejects.toThrow("TP_NOT_AVAILABLE");
  expect(
    await t.mutation(internal.queue.prepare, {
      id: old._id,
      lease: old.lease!,
    }),
  ).toBeNull();
  await t.mutation(internal.queue.dispatchPlan, { plan: old.plan });
  const list = await lead.client.query(api.teacher.my_lessons_today, {});
  expect(list.lessons.map((l) => l.lesson_id)).toEqual([
    base.p_lesson_id,
    second.lesson_id,
  ]);
  await t.mutation(internal.seed.wipeDemo, { tag: lead.uuid });
  for (const table of [
    "lessons",
    "classes",
    "lesson_roster",
    "lesson_staff",
    "students",
    "enrollments",
    "notification_plans",
    "outbox",
    "deliveries",
  ] as const) {
    const rows = await t.run((ctx) => ctx.db.query(table).collect());
    expect(rows.every((r) => r.demo === "quick:" + other.uuid)).toBe(true);
  }
  expect(
    (
      await other.client.query(api.teacher.lesson_for_prompt, {
        p_lesson_id: foreign.lesson_id,
      })
    ).roster,
  ).toHaveLength(3);
  expect(
    await t.run((ctx) => ctx.db.query("teacher_devices").collect()),
  ).toHaveLength(1);
});

it("runs scheduled sends without a cron tick, and can wipe just the quick tag", async () => {
  const { t, lead, register, detail } = await fixture();
  await register();
  const receipt = await lead.client.mutation(start);
  for (const at of [receipt.heads_up_at, receipt.attendance_at]) {
    await vi.advanceTimersByTimeAsync(Date.parse(at) - Date.now());
    await t.finishInProgressScheduledFunctions();
    await vi.advanceTimersByTimeAsync(1); // Drain the zero-delay send scheduled by the claim.
    await t.finishInProgressScheduledFunctions();
  }
  const deliveries = await t.run((ctx) => ctx.db.query("deliveries").collect());
  expect(deliveries.map((d) => [d.outcome, d.transport])).toEqual([
    ["accepted", "dry_run"],
    ["accepted", "dry_run"],
  ]);
  const tag = deliveries[0].demo!;
  await t.mutation(internal.seed.wipeDemo, { tag });
  expect(
    await t.run((ctx) => ctx.db.query("deliveries").collect()),
  ).toHaveLength(0);
  expect((await detail()).roster).toHaveLength(3);
});
