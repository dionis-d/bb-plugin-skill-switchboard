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

test("counts each skill in a message containing consecutive instruction blocks", () => {
  const text = ["review", "build"].map(name =>
    `<skill><name>${name}</name><path>/skills/${name}/SKILL.md</path>Run checks</skill>`).join("\n");
  assert.deepEqual(countLoads([{ type: "client/turn/requested", data: { input: [{ text }] } }]),
    [{ name: "review", loads: 1 }, { name: "build", loads: 1 }]);
});

test("quoted examples with matching frontmatter are not executed reads", () => {
  for (const separator of [";", "\n"]) {
    const item = { type: "commandExecution", status: "completed",
      command: `echo 'example${separator}cat /skills/review/SKILL.md${separator}---'`,
      aggregatedOutput: "---\nname: review\n" };
    assert.deepEqual(countLoads([{ type: "item/completed", data: { item } }]), []);
  }
});
