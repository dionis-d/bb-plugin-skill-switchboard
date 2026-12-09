import { constants } from "node:fs";
import { open, realpath } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { homedir } from "node:os";
import { parse } from "yaml";

const MAX_LOCK_BYTES = 4 * 1024 * 1024;

async function readMetadata(path, limit, allowPrefix = false) {
  const file = await open(path, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0));
  try {
    const info = await file.stat();
    if (!info.isFile() || (!allowPrefix && info.size > limit)) return null;
    const bytes = Buffer.alloc(Math.min(info.size, limit));
    let offset = 0;
    while (offset < bytes.length) {
      const { bytesRead } = await file.read(bytes, offset, bytes.length - offset, offset);
      if (!bytesRead) break;
      offset += bytesRead;
    }
    return bytes.toString("utf8", 0, offset);
  } finally {
    await file.close();
  }
}

async function readLock(path) {
  try {
    const text = await readMetadata(path, MAX_LOCK_BYTES);
    if (!text) return null;
    const skills = JSON.parse(text)?.skills;
    return skills && typeof skills === "object" && !Array.isArray(skills) ? skills : null;
  } catch (error) {
    if (["ENOENT", "ENOTDIR", "EACCES", "EPERM", "EISDIR"].includes(error.code) || error instanceof SyntaxError) return null;
    throw error;
  }
}

export async function lockEntries({ scope, directory }) {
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
  const prefix = await readMetadata(path, 32768, true);
  return prefix ? authorsFromText(prefix) : [];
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
  async function readRow(row) {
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
  }
  const result = [];
  // Limit simultaneous open manifests in large installations.
  for (let start = 0; start < rows.length; start += 32) {
    result.push(...await Promise.all(rows.slice(start, start + 32).map(readRow)));
  }
  return result;
}
