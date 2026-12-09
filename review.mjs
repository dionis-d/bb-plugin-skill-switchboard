import * as fs from "node:fs/promises";
import {
  basename,
  dirname,
  isAbsolute,
  join,
  relative,
  resolve,
  sep,
} from "node:path";
import { tmpdir } from "node:os";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import {
  digest,
  exists,
  info,
  selected,
  storage,
  swapDirectory,
} from "./manager.mjs";

const run = promisify(execFile);
async function files(root) {
  const map = new Map();
  async function walk(dir) {
    for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
      if (entry.name === ".git" || entry.name.startsWith(".bb-manager"))
        continue;
      const file = join(dir, entry.name);
      if (entry.isDirectory()) await walk(file);
      else if (entry.isFile())
        map.set(
          relative(root, file).split(sep).join("/"),
          digest(await fs.readFile(file)),
        );
      else throw Error("Review requires regular files. Linked file: " + file);
    }
  }
  await walk(root);
  return map;
}
async function locate(root, key, pathHint) {
  if (pathHint) {
    const hint = resolve(root, pathHint.replace(/[/\\]SKILL\.md$/i, ""));
    if (
      !relative(root, hint).split(sep).includes("..") &&
      !isAbsolute(relative(root, hint)) &&
      (await exists(join(hint, "SKILL.md")))
    ) {
      const actualHint = relative(root, await fs.realpath(hint));
      if (actualHint.split(sep).includes("..") || isAbsolute(actualHint))
        throw Error("Source escapes its repository.");
      return hint;
    }
  }
  if (await exists(join(root, "SKILL.md"))) return root;
  const matches = [];
  async function walk(dir) {
    if (await exists(join(dir, "SKILL.md"))) {
      if (basename(dir) === key) matches.push(dir);
      return;
    }
    for (const e of await fs.readdir(dir, { withFileTypes: true }))
      if (
        e.isDirectory() &&
        !e.name.startsWith(".") &&
        e.name !== "node_modules"
      )
        await walk(join(dir, e.name));
  }
  await walk(root);
  if (matches.length !== 1)
    throw Error(
      "Connect the exact local skill folder or a repository with a unique matching skill.",
    );
  return matches[0];
}
export async function review(target, path, requestedSource, apply) {
  const item = await selected(target, path);
  const current = await info(target, path);
  const record = await storage(
    item.root,
    "sources",
    digest(item.name) + ".json",
  );
  const saved = (await exists(record))
    ? JSON.parse(await fs.readFile(record, "utf8"))
    : {};
  const lock = current.lock ?? {};
  const source =
    requestedSource || saved.source || lock.sourceUrl || lock.source;
  if (!source) throw Error("Connect a source to review this installation.");
  const temp = await fs.mkdtemp(join(tmpdir(), "bb-skill-review-"));
  try {
    let root,
      baseline = source === saved.source ? saved.hashes : null;
    const git = async (args) =>
      run(
        "git",
        [
          "-c",
          "core.hooksPath=" + join(temp, "no-hooks"),
          "-c",
          "protocol.allow=never",
          "-c",
          "protocol.https.allow=always",
          ...args,
        ],
        {
          cwd: temp,
          timeout: 120000,
          env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
        },
      );
    if (isAbsolute(source)) root = await fs.realpath(source);
    else {
      const url = /^[\w.-]+\/[\w./-]+$/.test(source)
        ? (lock.sourceType === "gitlab"
            ? "https://gitlab.com/"
            : "https://github.com/") + source
        : source;
      if (!/^https:\/\//i.test(url))
        throw Error(
          "Review accepts an HTTPS Git repository or an absolute local skill folder.",
        );
      root = join(temp, "repo");
      await git(["clone", "--quiet", "--no-tags", "--", url, root]);
      const ref = lock.gitRef ?? lock.ref;
      if (!requestedSource && ref && /^[\w][\w./-]*$/.test(ref))
        await git(["-C", root, "checkout", "--detach", ref]);
      if (
        !baseline &&
        !requestedSource &&
        /^[0-9a-f]{40}$/i.test(lock.commit ?? "")
      ) {
        const old = join(temp, "baseline");
        try {
          await git([
            "-C",
            root,
            "worktree",
            "add",
            "--detach",
            old,
            lock.commit,
          ]);
          baseline = Object.fromEntries(
            await files(
              await locate(
                old,
                lock.skillName ?? basename(path),
                lock.skillPath,
              ),
            ),
          );
        } catch {
          /* Unknown history requires an explicit decision for each difference. */
        }
      }
    }
    const folder = await locate(
      root,
      lock.skillName ?? basename(path),
      lock.skillPath,
    );
    const local = await files(current.actual),
      incoming = await files(folder);
    if (!incoming.has("SKILL.md")) throw Error("Source is missing SKILL.md.");
    const changes = [];
    for (const file of [
      ...new Set([...local.keys(), ...incoming.keys()]),
    ].sort()) {
      const before = local.get(file),
        after = incoming.get(file);
      if (before === after) continue;
      const base =
        baseline && Object.hasOwn(baseline, file) ? baseline[file] : undefined;
      if (baseline && after === base) continue;
      changes.push({
        file,
        kind: !after ? "delete" : !before ? "add" : "modify",
        conflict: !baseline || before !== base,
      });
    }
    const version = digest(
      JSON.stringify([
        source,
        current.actual,
        [...local].sort(),
        [...incoming].sort(),
        changes,
      ]),
    );
    if (apply) {
      if (version !== apply.version)
        throw Error("Files changed since review. Review again.");
      const chosen = changes.filter(
        (c) => !c.conflict || apply.choices[c.file] === "source",
      );
      for (const c of changes)
        if (c.conflict && !["source", "local"].includes(apply.choices[c.file]))
          throw Error("Resolve each conflicting file.");
      if (chosen.length) {
        const destination =
          current.linked && !apply.independent ? current.actual : item.physical;
        await swapDirectory(destination, async (next) => {
          await fs.cp(current.actual, next, {
            recursive: true,
            verbatimSymlinks: true,
          });
          for (const c of chosen.filter((c) => c.kind === "delete"))
            await fs.unlink(join(next, c.file));
          for (const c of chosen.filter((c) => c.kind !== "delete")) {
            const to = join(next, c.file);
            await fs.mkdir(dirname(to), { recursive: true });
            await fs.copyFile(join(folder, c.file), to);
            if (digest(await fs.readFile(to)) !== incoming.get(c.file))
              throw Error("Source changed during update. Review again.");
          }
          if (
            JSON.stringify([...(await files(current.actual))].sort()) !==
            JSON.stringify([...local].sort())
          )
            throw Error("Installation changed during update.");
        });
      }
      const staged = record + "." + digest(version).slice(0, 16) + ".tmp";
      await fs.writeFile(
        staged,
        JSON.stringify({ source, hashes: Object.fromEntries(incoming) }),
        { flag: "wx" },
      );
      await fs.rename(staged, record);
    }
    return { source, version, changes };
  } finally {
    await fs.rm(temp, { recursive: true, force: true });
  }
}
