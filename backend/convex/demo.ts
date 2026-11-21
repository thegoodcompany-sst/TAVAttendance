import { mutation } from "./_generated/server";
import { actor, demoEnabled, fail, iso, minute } from "./lib/common";
import { plansFor } from "./lib/planner";
import { createDemoLesson, quickDemoTag, removeDemoRows } from "./seed";

export const start_quick_demo = mutation({
  args: {},
  handler: async (ctx) => {
    const caller = await actor(ctx);
    if (!(await demoEnabled(ctx))) fail("TP_DISABLED");
    const tag = quickDemoTag(caller.uuid);
    const prior = await ctx.db
      .query("lessons")
      .withIndex("demo", (q) => q.eq("demo", tag))
      .unique();
    const now = Date.now();
    if (prior) {
      if (now - Math.floor(prior._creationTime) < 20_000) fail("TP_TOO_EARLY");
      await removeDemoRows(ctx, tag);
    }
    const id = await createDemoLesson(
      ctx,
      tag,
      caller._id,
      now,
      now + 2 * minute,
      true,
    );
    const plans = await plansFor(ctx, id);
    return {
      lesson_id: (await ctx.db.get(id))!.uuid,
      heads_up_at: iso(plans.find((p) => p.kind === "heads_up")!.due),
      attendance_at: iso(plans.find((p) => p.kind === "attendance")!.due),
    };
  },
});
