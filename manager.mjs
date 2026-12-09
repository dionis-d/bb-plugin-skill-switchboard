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
import { createHash, randomUUID } from "node:crypto";
import { parseDocument, stringify } from "yaml";
import {
  ensureParent,
  scanScope,
  skillRoots,
  serialized,
} from "./inventory.mjs";
import { lockEntries } from "./authors.mjs";

export const digest = (data) => createHash("sha256").update(data).digest("hex");
export async function exists(path) {
  return fs.lstat(path).catch((error) => {
    if (error.code !== "ENOENT") throw error;
    return null;
  });
}
export function validName(name) {
  if (
    !/^[a-z0-9][a-z0-9._-]{0,99}$/i.test(name) ||
    /\.$|^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(name)
  )
    throw Error("Choose a valid skill folder name.");
  return name;
}
export async function selected(target, path) {
  const entries = (await scanScope(target)).filter(
    (item) => item.path === path,
  );
  if (entries.length !== 1)
    throw Error(
      "Installation missing or in conflict. Refresh and check its paths.",
    );
  const item = entries[0];
  return { ...item, physical: item.parked ? item.backup : item.path };
}
export async function storage(root, ...parts) {
  const path = join(root, ".bb-manager", ...parts);
  await ensureParent(root, path);
  const entry = await exists(path);
  if (entry?.isSymbolicLink()) throw Error("Manager storage is redirected.");
  return path;
}
export async function info(target, path) {
  const item = await selected(target, path);
  let actual;
  try {
    actual = await fs.realpath(item.physical);
  } catch (error) {
    if (!item.parked || !(await fs.lstat(item.physical)).isSymbolicLink())
      throw error;
    const original = resolve(
      dirname(item.path),
      await fs.readlink(item.physical),
    );
    const parked = (await scanScope(target)).find(
      (i) => i.parked && i.path === original,
    );
    actual = await fs.realpath(parked?.backup ?? original);
  }
  const file = join(actual, "SKILL.md");
  if (!(await fs.lstat(file)).isFile())
    throw Error("The manifest must be a regular file.");
  const raw = await fs.readFile(file, "utf8");
  const match = /^\uFEFF?---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)([\s\S]*)$/.exec(
    raw,
  );
  if (!match) throw Error("Expected YAML front matter in SKILL.md.");
  const doc = parseDocument(match[1]);
  if (doc.errors.length) throw doc.errors[0];
  const records = await lockEntries(target);
  const lock = Object.hasOwn(records, item.name)
    ? records[item.name]
    : Object.hasOwn(records, basename(path))
      ? records[basename(path)]
      : null;
  return {
    actual,
    linked: (await fs.lstat(item.physical)).isSymbolicLink(),
    parked: item.parked,
    revision: digest(raw),
    description: String(doc.get("description") ?? ""),
    body: match[2],
    doc,
    tracked: !!lock,
    lock,
  };
}
export async function createSkill(target, name, description, body, root) {
  validName(name);
  if (!(await skillRoots(target)).includes(root))
    throw Error("Choose an installation directory from this scope.");
  const path = join(root, name);
  await ensureParent(root, path);
  if ((await scanScope(target)).some((item) => item.path === path))
    throw Error("An installation already exists here.");
  await fs.mkdir(path);
  try {
    await fs.writeFile(
      join(path, "SKILL.md"),
      "---\n" + stringify({ name, description }) + "---\n" + body,
      { flag: "wx" },
    );
  } catch (err) {
    await fs.rmdir(path).catch(() => {});
    throw err;
  }
}
export async function swapDirectory(path, prepare) {
  const temp = await fs.mkdtemp(join(dirname(path), ".bb-manager-stage-"));
  const next = join(temp, "next"),
    old = join(temp, "old");
  try {
    await prepare(next);
    await fs.rename(path, old);
    try {
      await fs.rename(next, path);
    } catch (err) {
      await fs.rename(old, path);
      throw err;
    }
    await fs.rm(old, { recursive: true, force: true });
  } finally {
    if (!(await exists(old)))
      await fs.rm(temp, { recursive: true, force: true });
  }
}
export async function editSkill(
  target,
  path,
  revision,
  description,
  body,
  independent,
) {
  const current = await info(target, path);
  if (current.revision !== revision)
    throw Error("The skill changed. Reopen it before saving.");
  current.doc.set("description", description);
  const content = "---\n" + current.doc.toString() + "---\n" + body;
  if (current.linked && independent) {
    const { physical } = await selected(target, path);
    await swapDirectory(physical, async (next) => {
      await fs.cp(current.actual, next, {
        recursive: true,
        verbatimSymlinks: true,
      });
      await fs.writeFile(join(next, "SKILL.md"), content);
    });
  } else {
    const tmp = join(current.actual, ".bb-manager-" + randomUUID());
    try {
      const file = join(current.actual, "SKILL.md");
      await fs.writeFile(tmp, content, {
        flag: "wx",
        mode: (await fs.stat(file)).mode,
      });
      await fs.rename(tmp, file);
    } finally {
      await fs.rm(tmp, { force: true });
    }
  }
}

export async function removeSkill(target, path) {
  const item = await selected(target, path);
  const id = randomUUID();
  const record = await storage(item.root, "trash", id, "entry.json");
  await fs.writeFile(
    record,
    JSON.stringify({ name: item.name, parked: item.parked }),
    { flag: "wx" },
  );
  const sourceRecord = await storage(
    item.root,
    "sources",
    digest(item.name) + ".json",
  );
  const parkedSource = join(dirname(record), "source.json");
  try {
    if (await exists(sourceRecord)) await fs.rename(sourceRecord, parkedSource);
    await fs.rename(item.physical, join(dirname(record), "skill"));
  } catch (err) {
    if (await exists(parkedSource)) await fs.rename(parkedSource, sourceRecord);
    await fs.rm(dirname(record), { recursive: true });
    throw err;
  }
  return id;
}
export async function trashEntries(target) {
  const entries = [];
  for (const root of await skillRoots(target)) {
    const dir = join(root, ".bb-manager", "trash");
    if (!(await exists(dir))) continue;
    if (relative(dir, await fs.realpath(dir)))
      throw Error("Trash directory is redirected.");
    for (const id of await fs.readdir(dir)) {
      if (!/^[0-9a-f-]{36}$/.test(id)) continue;
      const record = await storage(root, "trash", id, "entry.json");
      if (!(await exists(join(dirname(record), "skill")))) continue;
      const { name, parked } = JSON.parse(await fs.readFile(record, "utf8"));
      if (
        typeof name !== "string" ||
        name
          .split("/")
          .some((p) => !p || p.startsWith(".") || /[\\:\x00-\x1f]/.test(p))
      )
        throw Error("Invalid trash record.");
      entries.push({
        id,
        root,
        name,
        parked: parked === true,
        path: join(root, name),
      });
    }
  }
  return entries;
}
export async function finishTrash(target, id, replacement, purge) {
  const item = (await trashEntries(target)).find((entry) => entry.id === id);
  if (!item) throw Error("Trash entry no longer exists.");
  const record = await storage(item.root, "trash", id, "entry.json");
  if (!purge) {
    const key = replacement
      ? join(dirname(item.name), validName(replacement))
      : item.name;
    const normal = join(item.root, key);
    const parkedRoot = join(
      dirname(item.root),
      "." + basename(item.root) + ".bb-disabled",
    );
    if ((await exists(normal)) || (await exists(join(parkedRoot, key))))
      throw Error("Path occupied. Choose another folder name to restore.");
    const base = item.parked ? parkedRoot : item.root;
    await ensureParent(base, join(base, key));
    const parkedSource = join(dirname(record), "source.json");
    const sourceRecord = await storage(
      item.root,
      "sources",
      digest(key.split(sep).join("/")) + ".json",
    );
    if ((await exists(parkedSource)) && (await exists(sourceRecord)))
      throw Error(
        "Source association already exists. Restore under another name.",
      );
    await fs.rename(join(dirname(record), "skill"), join(base, key));
    try {
      if (await exists(parkedSource))
        await fs.rename(parkedSource, sourceRecord);
    } catch (error) {
      await fs.rename(join(base, key), join(dirname(record), "skill"));
      throw error;
    }
  }
  await fs.rm(dirname(record), { recursive: true });
}
export { serialized, skillRoots };
