import assert from "node:assert/strict";
import test from "node:test";
import { countLoads } from "./usage.mjs";

test("counts recorded loads and excludes requests and failed reads", () => {
  const tool = { type: "toolCall", tool: "Skill", arguments: { skill: "review" }, status: "completed" };
  const completed = item => ({ type: "item/completed", data: { item } });
  const events = [
    completed(tool),
    completed({ type: "fileRead", path: "/skills/review/SKILL.md", status: "completed" }),
    completed({ ...tool, status: "failed" }),
    { type: "client/turn/requested", data: { input: [{ mentions: [{ resource: { kind: "skill", name: "review" } }] }] } },
  ];
  assert.deepEqual(countLoads(events), [{ name: "review", loads: 2 }]);
});

test("a failed shell read with partial frontmatter does not count as a load", () => {
  const item = { type: "commandExecution", status: "failed",
    command: "cat /skills/review/SKILL.md", aggregatedOutput: "---\nname: review\n" };
  assert.deepEqual(countLoads([{ type: "item/completed", data: { item } }]), []);
});
