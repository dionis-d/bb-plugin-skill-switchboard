import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import { countLoads, createUsageScanner } from "./usage.mjs";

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

function load(seq, name = "review") {
  return { seq, type: "item/completed", data: { item: { type: "toolCall", tool: "Skill", arguments: { skill: name }, status: "completed" } } };
}

function scanner(db, threads) {
  return createUsageScanner({
    sdk: { threads },
    storage: {
      database: () => db,
      migrate: (db, [sql]) => {
        if (!db.prepare("SELECT name FROM sqlite_schema WHERE name = 'skill_usage'").get()) db.exec(sql);
      },
    },
    onDispose() {},
  });
}

test("manual refresh counts paginated loads and persists the completed scan across reopen", async t => {
  const directory = await mkdtemp(join(tmpdir(), "bb-skill-usage-"));
  const path = join(directory, "usage.db");
  let db = new DatabaseSync(path);
  t.after(async () => {
    if (db.isOpen) db.close();
    await rm(directory, { recursive: true, force: true });
  });
  const requests = [];
  const threads = {
    async list({ limit }) {
      assert.equal(limit, 200);
      return [{ id: "one" }, { id: "two" }];
    },
    events: {
      async list({ threadId, afterSeq, limit }) {
        requests.push([threadId, afterSeq, limit]);
        if (threadId === "two") return [load(1)];
        if (afterSeq === "0") return Array.from({ length: 64 }, (_, i) => load(i + 1));
        return [load(65, "docs"), load(66)];
      },
    },
  };
  const usage = scanner(db, threads);
  assert.deepEqual(usage.status(), { snapshot: null, refreshing: false, error: null });
  assert.deepEqual(requests, []);
  assert.equal(usage.refresh(), true);
  assert.deepEqual(usage.status(), { snapshot: null, refreshing: true, error: null });
  assert.equal(usage.refresh(), false);
  await setImmediate();
  const { snapshot, refreshing, error } = usage.status();
  assert.equal(refreshing, false);
  assert.equal(error, null);
  assert.equal(new Date(snapshot.completedAt).toISOString(), snapshot.completedAt);
  assert.equal(snapshot.threadsChecked, 2);
  assert.deepEqual(snapshot.rows, [
    { name: "review", threads: 2, loads: 66 },
    { name: "docs", threads: 1, loads: 1 },
  ]);

  db.close();
  db = new DatabaseSync(path);
  const reopened = scanner(db, threads);
  assert.deepEqual(reopened.status(), { snapshot, refreshing: false, error: null });
  assert.deepEqual(requests, [["one", "0", "64"], ["one", "64", "64"], ["two", "0", "64"]]);
});

test("failed history and failed writes leave the last completed scan intact and allow retry", async t => {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  let events = [load(1)];
  let denied = true;
  const usage = scanner(db, {
    list: async () => [{ id: "one" }, { id: "two" }],
    events: { list: async ({ threadId }) => {
      if (denied && threadId === "two") throw new Error("unavailable");
      return events;
    } },
  });
  usage.refresh();
  await setImmediate();
  assert.match(usage.status().error, /Could not read/);
  assert.equal(usage.status().snapshot, null);

  denied = false;
  usage.refresh();
  await setImmediate();
  const snapshot = usage.status().snapshot;
  assert.equal(usage.status().error, null);
  assert.deepEqual(snapshot.rows, [{ name: "review", threads: 2, loads: 2 }]);

  denied = true;
  events = [load(1, "docs")];
  usage.refresh();
  assert.deepEqual(usage.status(), { snapshot, refreshing: true, error: null });
  await setImmediate();
  assert.match(usage.status().error, /Could not read/);
  assert.deepEqual(usage.status().snapshot, snapshot);

  denied = false;
  db.exec("PRAGMA query_only = ON");
  usage.refresh();
  await setImmediate();
  assert.match(usage.status().error, /readonly/);
  assert.deepEqual(usage.status().snapshot, snapshot);

  events = [];
  db.exec("PRAGMA query_only = OFF");
  usage.refresh();
  await setImmediate();
  assert.equal(usage.status().error, null);
  assert.deepEqual(usage.status().snapshot.rows, []);
});
