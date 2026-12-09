import test from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createSkill,
  editSkill,
  info,
  removeSkill,
  finishTrash,
  trashEntries,
} from "./manager.mjs";
import { setEnabled } from "./inventory.mjs";
import { review } from "./review.mjs";

async function setup(t) {
  const directory = await fs.mkdtemp(join(tmpdir(), "bb-manager-test-"));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const root = join(directory, ".agents", "skills"),
    path = join(root, "demo");
  const target = { scope: "project", directory };
  await createSkill(target, "demo", "Test", "Instructions", root);
  return { target, path, root };
}
test("editing, detaching and trash restore preserve shared content", async (t) => {
  const { target, path } = await setup(t);
  const text =
    "---\nname: demo\ndescription: Initial\nmetadata:\n  author: Mina\n---\nText";
  await fs.writeFile(join(path, "SKILL.md"), text);
  const linkRoot = join(target.directory, ".claude", "skills"),
    link = join(linkRoot, "demo");
  await fs.mkdir(linkRoot, { recursive: true });
  await fs.symlink(
    path,
    link,
    process.platform === "win32" ? "junction" : "dir",
  );
  let item = await info(target, link);
  await editSkill(target, link, item.revision, "Shared", "New", false);
  assert.match(
    await fs.readFile(join(path, "SKILL.md"), "utf8"),
    /author: Mina/,
  );
  await assert.rejects(
    editSkill(target, link, item.revision, "Stale", "New", false),
    /changed/,
  );
  item = await info(target, link);
  await editSkill(target, link, item.revision, "Detached", "New", true);
  assert.equal((await info(target, path)).description, "Shared");
  assert.equal((await info(target, link)).linked, false);
  await setEnabled(target, "demo", false);
  const id = await removeSkill(target, link);
  assert.equal((await trashEntries(target))[0].parked, true);
  await fs.symlink(
    path,
    link,
    process.platform === "win32" ? "junction" : "dir",
  );
  await assert.rejects(finishTrash(target, id, "", false), /occupied/);
  await finishTrash(target, id, "other", false);
  assert.equal((await info(target, join(linkRoot, "other"))).parked, true);
});
test("review detects conflicting upstream deletion and keeps disabled skill parked", async (t) => {
  const { target, path } = await setup(t);
  const source = join(target.directory, "source");
  await fs.cp(path, source, { recursive: true });
  await fs.writeFile(join(source, "helper.txt"), "Initial");
  let result = await review(target, path, source, null);
  await review(target, path, source, {
    version: result.version,
    choices: { "helper.txt": "source" },
  });
  await fs.writeFile(join(path, "helper.txt"), "Locally edited");
  await fs.unlink(join(source, "helper.txt"));
  await fs.writeFile(join(source, "new.txt"), "Added");
  await setEnabled(target, "demo", false);
  result = await review(target, path, "", null);
  assert.deepEqual(result.changes, [
    { file: "helper.txt", kind: "delete", conflict: true },
    { file: "new.txt", kind: "add", conflict: false },
  ]);
  await assert.rejects(
    review(target, path, "", { version: result.version, choices: {} }),
    /Resolve/,
  );
  await review(target, path, "", {
    version: result.version,
    choices: { "helper.txt": "local" },
  });
  const item = await info(target, path);
  assert.equal(item.parked, true);
  assert.equal(
    await fs.readFile(join(item.actual, "helper.txt"), "utf8"),
    "Locally edited",
  );
  assert.equal(
    await fs.readFile(join(item.actual, "new.txt"), "utf8"),
    "Added",
  );
  const id = await removeSkill(target, path);
  await finishTrash(target, id, "", true);
  assert.deepEqual(await trashEntries(target), []);
});
