import { lstat, mkdir, readdir, realpath, rename, stat } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { homedir } from "node:os";
import { addAuthors } from "./authors.mjs";
import { getSupportedAgents } from "skills";

async function optional(operation) {
  try {
    return await operation;
  } catch (error) {
    if (error.code === "ENOENT" || error.code === "ENOTDIR") return undefined;
    throw error;
  }
}

function within(base, path) {
  const rel = relative(base, path);
  return rel !== ".." && !rel.startsWith(".." + sep) && !isAbsolute(rel);
}

export async function skillRoots({ scope, directory }) {
  const agents = getSupportedAgents();
  const globals = new Set(agents.flatMap(agent => agent.globalSkillsDir ? [resolve(agent.globalSkillsDir)] : []));
  globals.add(join(homedir(), ".agents", "skills"));
  const globalRoots = [...new Set(await Promise.all([...globals].map(async root => await optional(realpath(root)) ?? root)))];
  if (scope === "global") return globalRoots;
  if (!isAbsolute(directory)) throw new Error("Enter an absolute directory path.");
  const base = await realpath(directory);
  if (!(await stat(base)).isDirectory()) throw new Error("Choose a directory.");
  if (base.split(sep).some(part => part.startsWith(".") && (part.endsWith(".bb-disabled") || part.startsWith(".bb-manager")))) {
    throw new Error("Open the original skills folder to restore its disabled skills.");
  }
  const paths = scope === "folder" ? [base] : [
    join(base, ".bb", "skills"),
    ...agents.map(agent => resolve(base, agent.projectSkillsDir)),
  ];
  const roots = await Promise.all([...new Set(paths)].map(async path => await optional(realpath(path)) ?? path));
  return [...new Set(roots)].filter(root => {
    if (globalRoots.some(global => within(global, root) || within(root, global))) {
      if (scope === "folder") throw new Error("Choose Global to manage global installations.");
      return false;
    }
    return within(base, root) && (scope === "folder" || relative(base, root) !== "");
  });
}

function parkedRoot(root) {
  return join(dirname(root), "." + basename(root) + ".bb-disabled");
}

// Read one level of category folders as well as ordinary skill folders.
// A parked link may point to a canonical copy which is parked too.
async function placements(root, parked) {
  const base = parked ? parkedRoot(root) : root;
  const meta = await optional(lstat(base));
  if (!meta) return [];
  if (!meta.isDirectory() && !meta.isSymbolicLink()) return [];
  if (relative(base, await realpath(base)) !== "") {
    if (parked) throw new Error("Disabled storage must be a real directory: " + base);
    // A shared or redirected root needs to be managed at its real location.
    return [];
  }
  async function scan(parent, depth) {
    const entries = await readdir(parent, { withFileTypes: true });
    const groups = await Promise.all(entries.map(async entry => {
      if (entry.name.startsWith(".") || !(entry.isDirectory() || entry.isSymbolicLink())) return [];
      const path = join(parent, entry.name);
      const manifest = await optional(stat(join(path, "SKILL.md")));
      if (manifest?.isFile() || (parked && entry.isSymbolicLink())) {
        const key = relative(base, path);
        return [{ name: key.split(sep).join("/"), root, path: join(root, key), backup: join(parkedRoot(root), key), parked }];
      }
      if (depth === 0 && entry.isDirectory() && !entry.isSymbolicLink()) return scan(path, 1);
      return [];
    }));
    return groups.flat();
  }
  return scan(base, 0);
}

export async function scanScope(selection) {
  const roots = await skillRoots(selection);
  const groups = await Promise.all(roots.flatMap(root => [placements(root, false), placements(root, true)]));
  return groups.flat();
}

function summarize(entries) {
  const groups = new Map();
  for (const item of entries) {
    const group = groups.get(item.name) ?? [];
    group.push(item);
    groups.set(item.name, group);
  }
  return [...groups].map(([name, items]) => {
    const enabled = items.filter(item => !item.parked).length;
    const paths = [...new Set(items.map(item => item.path))].sort();
    const conflict = paths.length !== items.length;
    const state = conflict ? "conflict" : enabled === 0 ? "disabled" : enabled === items.length ? "enabled" : "mixed";
    const conflictPaths = conflict ? paths.filter(path => items.filter(item => item.path === path).length > 1) : [];
    return { name, paths, state, conflictPaths };
  }).sort((a, b) => a.name.localeCompare(b.name));
}

export async function inventory(selection) {
  const entries = await scanScope(selection);
  return addAuthors(summarize(entries), entries, selection);
}

export async function ensureParent(base, path) {
  // Check each component before creating a category directory or writing through it.
  const parent = dirname(path);
  if (!within(base, parent)) throw new Error("Invalid skill path.");
  let current = dirname(base);
  while (!(await optional(lstat(current)))) {
    const parent = dirname(current);
    if (parent === current) throw Error("Installation volume is unavailable.");
    current = parent;
  }
  if (relative(current, await realpath(current)) !== "") throw new Error("Skill parent is redirected: " + current);
  for (const part of relative(current, parent).split(sep).filter(Boolean)) {
    current = join(current, part);
    try { await mkdir(current); }
    catch (error) { if (error.code !== "EEXIST") throw error; }
    if (!(await lstat(current)).isDirectory() || relative(current, await realpath(current)) !== "") {
      throw new Error("Skill parent is redirected: " + current);
    }
  }
}

async function move(from, to, base) {
  const sourceParent = dirname(from);
  if (relative(sourceParent, await realpath(sourceParent)) !== "") {
    throw new Error("Skill source parent is redirected: " + sourceParent);
  }
  await ensureParent(base, to);
  if (await optional(lstat(to))) throw new Error("Destination already exists: " + to);
  await rename(from, to);
}

let pending = Promise.resolve();
/** @template T @param {() => Promise<T>} work @returns {Promise<T>} */
export function serialized(work) {
  const change = pending.then(work);
  pending = change.then(() => {}, () => {});
  return change;
}

export function setEnabled(selection, name, enabled) {
  return serialized(async () => {
    const entries = (await scanScope(selection)).filter(item => item.name === name);
    if (!entries.length) throw new Error("Skill no longer exists. Refresh the list.");
    if (summarize(entries)[0].state === "conflict") {
      throw new Error("Both the original and disabled copy exist. Resolve the duplicate before switching.");
    }
    const finished = [];
    try {
      for (const item of entries.filter(item => item.parked === enabled)) {
        const from = enabled ? item.backup : item.path;
        const to = enabled ? item.path : item.backup;
        await move(from, to, enabled ? item.root : parkedRoot(item.root));
        finished.push(item);
      }
    } catch (error) {
      for (const item of finished.reverse()) {
        await move(enabled ? item.path : item.backup, enabled ? item.backup : item.path,
          enabled ? parkedRoot(item.root) : item.root);
      }
      throw error;
    }
  });
}
