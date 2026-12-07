import { readFile, open, realpath } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { homedir } from "node:os";
import { parse } from "yaml";

async function readLock(path) {
  try {
    return JSON.parse(await readFile(path, "utf8")).skills ?? {};
  } catch (error) {
    if (error.code === "ENOENT" || error instanceof SyntaxError) return null;
    throw error;
  }
}

async function lockEntries({ scope, directory }) {
  if (scope === "global") {
    const root = process.env.XDG_STATE_HOME ? join(process.env.XDG_STATE_HOME, "skills") : join(homedir(), ".agents");
    return await readLock(join(root, ".skill-lock.json")) ?? {};
  }
  let base = resolve(directory);
  for (;;) {
    const entries = await readLock(join(base, "skills-lock.json"));
    if (entries) return entries;
    if (scope !== "folder" || dirname(base) === base) return {};
    base = dirname(base);
  }
}

export function authorsFromText(text) {
  const header = /^\uFEFF?---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(text);
  if (!header) return [];
  let data;
  try { data = parse(header[1], { maxAliasCount: 0 }); } catch { return []; }
  const names = [data?.metadata?.author, data?.metadata?.authors, data?.author, data?.authors].flat();
  return names.map(value => typeof value === "string" ? value : value?.name)
    .filter(value => typeof value === "string" && value.trim()).map(value => value.trim());
}

export async function declaredAuthors(path) {
  const file = await open(path, "r");
  try {
    const bytes = Buffer.alloc(32768);
    const { bytesRead } = await file.read(bytes, 0, bytes.length, 0);
    return authorsFromText(bytes.toString("utf8", 0, bytesRead));
  } finally { await file.close(); }
}

export async function addAuthors(rows, entries, selection) {
  const locked = await lockEntries(selection);
  const cache = new Map();
  const locations = new Map();
  for (const item of entries) {
    const list = locations.get(item.name) ?? [];
    list.push(join(item.parked ? item.backup : item.path, "SKILL.md"));
    locations.set(item.name, list);
  }
  return Promise.all(rows.map(async row => {
    const authors = new Set();
    for (const path of locations.get(row.name)) {
      try {
        const actual = await realpath(path);
        if (!cache.has(actual)) cache.set(actual, declaredAuthors(actual));
        for (const author of await cache.get(actual)) authors.add(author);
      } catch (error) {
        if (!(["ENOENT", "ENOTDIR", "EACCES", "EPERM"].includes(error.code) || error.name?.startsWith("YAML"))) throw error;
      }
    }
    if (!authors.size) {
      const record = locked[row.name] ?? locked[basename(row.name)];
      if (["github", "gitlab"].includes(record?.sourceType) && typeof record.source === "string") {
        const match = /^([A-Za-z0-9_.-]+)\/[A-Za-z0-9_./-]+$/.exec(record.source);
        if (match) authors.add(match[1] + " (source owner)");
      }
    }
    return { ...row, authors: authors.size ? [...authors].sort() : ["Unknown author"] };
  }));
}
