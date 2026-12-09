import test from "node:test";
import assert from "node:assert/strict";
import { lstat, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { execFileSync } from "node:child_process";
import { inventory, setEnabled } from "./inventory.mjs";

async function fixture(t) {
  const directory = await mkdtemp(join(tmpdir(), "bb-skill-switchboard-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  return { scope: "project", directory };
}

const manifest = "---\nname: demo\ndescription: Test skill\n---\nCustom text\n";
async function install(root, name = "demo") {
  const path = join(root, name);
  await mkdir(path, { recursive: true });
  await writeFile(join(path, "SKILL.md"), manifest);
  return path;
}

test("project toggle preserves copies, junctions, edits and lockfile across retries", async t => {
  const target = await fixture(t);
  const canonical = await install(join(target.directory, ".agents/skills"));
  const link = join(target.directory, ".claude/skills/demo");
  await mkdir(join(target.directory, ".claude/skills"), { recursive: true });
  await symlink(canonical, link, process.platform === "win32" ? "junction" : "dir");
  const copy = await install(join(target.directory, ".bb/skills"));
  const other = await install(join(target.directory, ".goose/skills"));
  await writeFile(join(target.directory, "skills-lock.json"), '{"version":1,"skills":{}}');
  const before = await inventory(target);
  assert.equal(before[0].name, "demo");
  assert.ok(before[0].paths.includes(link));
  await Promise.all([setEnabled(target, "demo", false), setEnabled(target, "demo", false)]);
  assert.equal((await inventory(target))[0].state, "disabled");
  for (const path of [canonical, link, other, copy]) await assert.rejects(lstat(path), { code: "ENOENT" });
  await setEnabled(target, "demo", true);
  assert.deepEqual(await inventory(target), before);
  assert.ok((await lstat(link)).isSymbolicLink());
  assert.equal(await readFile(join(other, "SKILL.md"), "utf8"), manifest);
  assert.equal(await readFile(join(copy, "SKILL.md"), "utf8"), manifest);
  assert.equal(await readFile(join(target.directory, "skills-lock.json"), "utf8"), '{"version":1,"skills":{}}');
});

test("external reinstall is reported as a conflict and both copies survive", async t => {
  const target = await fixture(t);
  const root = join(target.directory, ".agents/skills");
  await install(root);
  await setEnabled(target, "demo", false);
  await install(root);
  const other = await install(join(target.directory, ".bb/skills"));
  const [row] = await inventory(target);
  assert.equal(row.state, "conflict");
  assert.ok(row.paths.includes(other));
  assert.deepEqual(row.conflictPaths, [join(root, "demo")]);
  await assert.rejects(setEnabled(target, "demo", true), /duplicate/);
  await assert.rejects(setEnabled(target, "../demo", false), /no longer exists/);
  await assert.rejects(inventory({ scope: "project", directory: "." }), /absolute/);
});

test("two projects and a selected skills directory stay independent", async t => {
  const project = await fixture(t);
  const second = await fixture(t);
  const root = join(project.directory, "skills");
  await install(join(root, "category"));
  await install(join(second.directory, "skills/category"));
  await setEnabled({ scope: "folder", directory: root }, "category/demo", false);
  assert.equal((await inventory(project))[0].state, "disabled");
  assert.equal((await inventory(second))[0].state, "enabled");
  await setEnabled(project, "category/demo", true);
  assert.equal((await inventory(project))[0].state, "enabled");
});

test("a global toggle in an isolated home changes discovery by the real skills CLI", async t => {
  const { directory } = await fixture(t);
  const home = join(directory, "home");
  await install(join(home, ".agents/skills"));
  await install(join(directory, ".agents/skills"));
  const cli = resolve("node_modules/skills/bin/cli.mjs");
  const env = { ...process.env, HOME: home, USERPROFILE: home, XDG_CONFIG_HOME: join(home, ".config"), DO_NOT_TRACK: "1" };
  const run = (args, cwd) => execFileSync(process.execPath, args, { cwd, env, encoding: "utf8", timeout: 60000 });
  const names = () => JSON.parse(run([cli, "list", "-g", "--json"], directory)).map(item => item.name);
  function toggle(enabled) {
    run(["--input-type=module", "-e", "import {setEnabled} from './inventory.mjs'; await setEnabled({scope:'global'},'demo'," + enabled + ")"], process.cwd());
  }
  assert.ok(names().includes("demo"));
  toggle(false);
  assert.ok(!names().includes("demo"));
  assert.equal(await readFile(join(directory, ".agents/skills/demo/SKILL.md"), "utf8"), manifest);
  toggle(true);
  assert.ok(names().includes("demo"));
});

test("author groups prefer frontmatter and retain attribution while parked", async t => {
  const project = await fixture(t);
  const root = join(project.directory, ".agents/skills");
  const dir = await install(root);
  await install(root, "second");
  await writeFile(join(dir, "SKILL.md"), "---\nmetadata:\n  author: Ada\n---\n");
  await writeFile(join(project.directory, "skills-lock.json"), JSON.stringify({skills:{
    demo: {sourceType:"github", source:"elsewhere/repo"},
    second: {sourceType:"github", source:"team/repo"}
  }}));
  await setEnabled(project, "demo", false);
  const rows = await inventory(project);
  assert.deepEqual(rows.map(row => row.authors), [["Ada"], ["team (source owner)"]]);
});

test("unusable lock metadata does not prevent listing or switching skills", async t => {
  const project = await fixture(t);
  await install(join(project.directory, ".agents/skills"));
  const lock = join(project.directory, "skills-lock.json");
  const entries = { demo: { sourceType: "github", source: "team/repo" } };
  for (const text of ["null", "{", JSON.stringify({ skills: entries, padding: "x".repeat(4 * 1024 * 1024) })]) {
    await writeFile(lock, text);
    const [row] = await inventory(project);
    assert.deepEqual(row.authors, ["Unknown author"]);
  }
  await setEnabled(project, "demo", false);
  assert.equal((await inventory(project))[0].state, "disabled");
});

test("a collection pointing at the project itself stays outside project switches", async t => {
  const project = await fixture(t);
  await mkdir(join(project.directory, ".agents"));
  await install(project.directory);
  await symlink(project.directory, join(project.directory, ".agents/skills"),
    process.platform === "win32" ? "junction" : "dir");
  assert.deepEqual(await inventory(project), []);
  await assert.rejects(setEnabled(project, "demo", false), /no longer exists/);
  assert.equal(await readFile(join(project.directory, "demo/SKILL.md"), "utf8"), manifest);
});

test("a redirected parking directory cannot receive project writes", async t => {
  const project = await fixture(t);
  const other = await fixture(t);
  const agentDir = join(project.directory, ".agents");
  const skill = await install(join(agentDir, "skills"));
  await symlink(other.directory, join(agentDir, ".skills.bb-disabled"),
    process.platform === "win32" ? "junction" : "dir");
  await assert.rejects(setEnabled(project, "demo", false), /real directory/);
  assert.equal(await readFile(join(skill, "SKILL.md"), "utf8"), manifest);
  await assert.rejects(lstat(join(other.directory, "demo")), {code: "ENOENT"});
});
