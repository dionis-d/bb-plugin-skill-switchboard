import { z } from 'zod';

/* Event classifier adapted from bb-plugin-thread-skills.
MIT License

Copyright (c) 2026 dionis-d

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
*/
const validName = /^[a-z0-9][a-z0-9_.:-]{0,127}$/i;
const skillPath = /(?:^|[\\/])([^\\/\s'"]+)[\\/]+SKILL\.md$/i;

function fileSkill(path) {
  return typeof path === 'string' && path.match(skillPath)?.[1];
}

function shellReads(item, record) {
  const command = item.command ?? '';
  const output = item.aggregatedOutput ?? '';
  // Match read commands at command boundaries. Echoed paths, inventories and
  // citations in tool output are common in threads discussing skills.
  const script = command.replace(/^.*?\s(?:-Command|-lc|-c)\s+(['"])([\s\S]*)\1$/i, '$2');
  // Multiline scripts and quoted compound commands can embed examples or
  // here-documents. Their output cannot confirm which command produced it.
  if (/[\r\n]/.test(script) || (script.includes(';') && /['"`\\]/.test(script))) return;
  // A line comment can contain paths and even semicolons that look like commands.
  // Preserve quoted operands (including '#' in a path) while removing comments.
  const uncommented = script.replace(/"[^"\r\n]*"|'[^'\r\n]*'|(?<!\S)#[^\r\n]*/g,
    token => token.startsWith('#') ? '' : token);
  const lines = uncommented.split(/[\r\n;]+/).map(s => s.trim()).filter(Boolean);
  for (const line of lines) {
    const read = /^(?:Get-Content|cat|type|head|less)\s+([^|&<>]+)/i.exec(line);
    if (!read) continue;
    const paths = read[1].match(/"[^"]*[/\\]SKILL\.md"|'[^']*[/\\]SKILL\.md'|[^\s'"]+[/\\]SKILL\.md(?=\s|$)/gi) ?? [];
    for (const raw of paths) {
      const name = fileSkill(raw.replace(/^['"]|['"]$/g, ''));
      if (!name || !validName.test(name)) continue;
      const names = [...output.matchAll(/^---\r?\nname:\s*['"]?([\w.:-]+)['"]?\s*$/gmi)];
      let operand = read[1].trim();
      if (/^Get-Content\s/i.test(line)) {
        operand = operand.replace(/^(?:-(?:Raw|LiteralPath|Path)\s+)+/i, '').replace(/\s+-Raw$/i, '');
      }
      const direct = lines.length === 1 && operand === raw && !/[|&<>]/.test(line);
      if (names.some(match => match[1] === name) || (direct && item.status === 'completed' && output.trim() && !/Cannot find path|Access .*denied/i.test(output))) {
        record(name, 'loaded');
      } else if (/^Failed to create .*process/i.test(output) || (direct && item.status === 'failed')) {
        record(name, 'failed');
      }
    }
  }
}

function classify({seq, type, data}) {
  const rows = new Map();
  function record(name, state) {
    if (typeof name === 'string' && validName.test(name)) {
      rows.set(state + '/' + name, {name, state, seq});
    }
  }
  function input(part) {
    for (const {resource} of part?.mentions ?? []) {
      if (resource?.source === 'skill' || resource?.kind === 'skill') record(resource.name, 'requested');
    }
    const text = typeof part === 'string' ? part : part?.text;
    if (typeof text !== 'string' || !text.trimEnd().endsWith('</skill>')) return;
    const blocks = text.trim().split('</skill>').slice(0, -1).map(part =>
      part.trim().match(/^<skill>\s*<name>([^<]+)<\/name>\s*<path>([^<]+)<\/path>\s*([\s\S]+)$/));
    if (blocks.every(block => block && fileSkill(block[2]) && block[3].trim())) {
      for (const block of blocks) record(block[1], 'loaded');
    }
  }
  if (type === 'client/turn/requested') {
    for (const part of data.input ?? []) input(part);
  }
  const item = data.item;
  if (type !== 'item/completed' || !item) return [...rows.values()];
  if (item.type === 'userMessage') {
    for (const part of item.content ?? []) input(part);
  }
  const status = {completed: 'loaded', failed: 'failed'}[item.status];
  if (status && item.type === 'fileRead') record(fileSkill(item.path), status);
  if (status && item.type === 'toolCall') {
    if (/^skill$/i.test(item.tool)) record(item.arguments?.skill ?? item.arguments?.name, status);
    if (/^(read|read_file)$/i.test(item.tool)) record(fileSkill(item.arguments?.file_path ?? item.arguments?.path), status);
  }
  if (item.type === 'commandExecution' && item.status === 'completed') shellReads(item, record);
  return [...rows.values()];
}

export function countLoads(events) {
  const counts = new Map();
  for (const event of events) {
    for (const {name, state} of classify(event)) {
      if (state === 'loaded') counts.set(name, (counts.get(name) ?? 0) + 1);
    }
  }
  return Array.from(counts, ([name, loads]) => ({name, loads}));
}

export const usageThreadLimit = 200;
const pageSize = 64;
const usageRow = z.object({
  name: z.string().regex(validName),
  threads: z.number().int().positive(),
  loads: z.number().int().positive(),
});
const usageSnapshot = z.object({
  completedAt: z.iso.datetime(),
  threadsChecked: z.number().int().min(0).max(usageThreadLimit),
  rows: z.array(usageRow),
});
export const usageStatus = z.object({
  snapshot: usageSnapshot.nullable(),
  refreshing: z.boolean(),
  error: z.string().nullable(),
});

/** @param {import('@get-bb/plugin-sdk').BbPluginApi} bb */
export function createUsageScanner(bb) {
  const lifetime = new AbortController();
  bb.onDispose(() => lifetime.abort());
  let refreshing = false;
  let error = null;
  let database;

  function openDatabase() {
    if (database) return database;
    const db = bb.storage.database();
    bb.storage.migrate(db, [
      'CREATE TABLE skill_usage (id INTEGER PRIMARY KEY CHECK (id = 1), snapshot TEXT NOT NULL)',
    ]);
    database = db;
    return db;
  }

  async function scan() {
    try {
      const db = openDatabase();
      const threads = await bb.sdk.threads.list({ limit: usageThreadLimit });
      /** @type {Map<string, z.infer<typeof usageRow>>} */
      const totals = new Map();
      for (const thread of threads) {
        const counts = new Map();
        let after = 0;
        for (;;) {
          lifetime.signal.throwIfAborted();
          const events = await bb.sdk.threads.events.list({
            threadId: thread.id, afterSeq: String(after), order: 'asc', limit: String(pageSize),
            types: ['client/turn/requested', 'item/completed'],
          }).catch(cause => { throw new Error('Could not read a thread’s history.', { cause }); });
          for (const { name, loads } of countLoads(events)) {
            counts.set(name, (counts.get(name) ?? 0) + loads);
          }
          if (events.length < pageSize) break;
          const next = events[events.length - 1].seq;
          if (next <= after) throw new Error('A thread history cursor did not advance.');
          after = next;
        }
        for (const [name, loads] of counts) {
          const prior = totals.get(name);
          totals.set(name, { name, threads: (prior?.threads ?? 0) + 1, loads: (prior?.loads ?? 0) + loads });
        }
      }
      lifetime.signal.throwIfAborted();
      const snapshot = usageSnapshot.parse({
        completedAt: new Date().toISOString(),
        threadsChecked: threads.length,
        rows: [...totals.values()].sort((a, b) => b.threads - a.threads || b.loads - a.loads || a.name.localeCompare(b.name)),
      });
      db.prepare('INSERT OR REPLACE INTO skill_usage (id, snapshot) VALUES (1, ?)').run(JSON.stringify(snapshot));
    } catch (cause) {
      if (!lifetime.signal.aborted) error = cause instanceof Error ? cause.message : String(cause);
    } finally {
      refreshing = false;
    }
  }

  return {
    status() {
      const row = openDatabase().prepare('SELECT snapshot FROM skill_usage WHERE id = 1').get();
      const snapshot = row ? usageSnapshot.parse(JSON.parse(row.snapshot)) : null;
      return { snapshot, refreshing, error };
    },
    refresh() {
      if (refreshing || lifetime.signal.aborted) return false;
      refreshing = true;
      error = null;
      void scan();
      return true;
    },
  };
}
