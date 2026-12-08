import { defineRpcContract, type BbPluginApi } from "@get-bb/plugin-sdk";
import { realpath } from "node:fs/promises";
import { authorsFromText, declaredAuthors } from "./authors.mjs";
import { join } from "node:path";
import { z } from "zod";
import { inventory, setEnabled } from "./inventory.mjs";

import { countLoads } from "./usage.mjs";
const selection = z.object({
  scope: z.enum(["project", "folder", "global"]),
  directory: z.string().max(32767).default(""),
});
const threadId = z.string().min(1).max(128);
const target = z.union([selection, z.object({ scope: z.literal("thread"), threadId })]);
const row = z.object({
  name: z.string(), authors: z.array(z.string()), paths: z.array(z.string()),
  inheritedFrom: z.string().optional(),
  unavailableReason: z.string().optional(),
  state: z.enum(["enabled", "disabled", "mixed", "conflict"]),
});
export type SkillRow = z.infer<typeof row>;
export type Selection = z.output<typeof target>;
export const contract = defineRpcContract({
  projects: { input: z.null(), output: z.array(z.object({ id: z.string(), name: z.string() })) },
  projectSkills: { input: z.object({ projectId: z.string().min(1).max(128) }), output: z.array(row) },
  usagePage: {
    input: z.object({ threadId, after: z.number().int().nonnegative() }),
    output: z.object({
      counts: z.array(z.object({ name: z.string(), loads: z.number().int().positive() })),
      next: z.number().int().nullable(),
    }),
  },
  threads: { input: z.null(), output: z.array(z.object({ id: z.string(), title: z.string() })) },
  threadInfo: { input: z.object({ threadId }), output: z.object({ provider: z.string(), supported: z.boolean(), runtimeAvailable: z.boolean() }) },
  list: { input: target, output: z.array(row) },
  toggle: {
    input: z.intersection(target, z.object({ name: z.string().min(1).max(1024), enabled: z.boolean() })),
    output: z.boolean(),
  },
});

export default function register(bb: BbPluginApi) {
  const supportedProviders = (bb.server as typeof bb.server & { experimental_threadSkillProviders?: readonly string[] }).experimental_threadSkillProviders ?? [];
  async function catalogRows(workspace: { projectId: string; environmentId: string | null }, provider?: string) {
    const [catalog, global] = await Promise.all([
      bb.sdk.skills.list(workspace),
      provider ? inventory({ scope: "global", directory: "" }) : [],
    ]);
    const byPath = new Map<string, string[]>();
    for (const item of global) for (const path of item.paths) byPath.set(join(path, "SKILL.md"), item.authors);
    const groups = new Map<string, SkillRow>();
    for (const skill of catalog.skills) {
      if (provider ? skill.providers.length && !skill.providers.includes(provider) : !skill.scope.endsWith("-project")) continue;
      const group = groups.get(skill.name) ?? { name: skill.name, paths: [], authors: [], state: "enabled" } as SkillRow;
      group.paths.push(skill.filePath);
      if (provider === "claude-code" && skill.name.includes(":")) {
        group.unavailableReason = "Claude Code manages this skill through its provider plugin.";
      }
      let authors: string[] | undefined;
      if (skill.scope === "bb-user" || skill.scope === "bb-builtin") {
        authors = byPath.get(skill.filePath);
        if (!authors) {
          const actual = await realpath(skill.filePath).catch(() => null);
          if (actual) authors = byPath.get(actual) ?? await declaredAuthors(actual).catch(() => []);
        }
      } else if (skill.scope === "plugin" || skill.scope.endsWith("-project")) {
        // Provider installations can live on a different host.
        const content = await bb.sdk.skills.getContent({
          ...workspace,
          skillId: skill.id, path: "SKILL.md",
        }).catch(() => null);
        if (content) authors = authorsFromText(content.content.slice(0, 32768));
      }
      if (!authors?.length && skill.registrySkillId?.includes("/")) {
        authors = [skill.registrySkillId.split("/")[0] + " (source owner)"];
      }
      if (authors) group.authors = [...new Set([...group.authors, ...authors.filter(author => author !== "Unknown author")])];
      groups.set(skill.name, group);
    }
    return groups;
  }

  async function threadRows(id: string) {
    const thread = await bb.sdk.threads.get({ threadId: id });
    const lineage = await bb.sdk.threads.experimental_listAncestors({ threadIds: [id] });
    const ids = [id, ...(lineage.threads[0]?.ancestorIds ?? [])];
    const rules = new Map<string, string>();
    for (let start = 0; start < ids.length; start += 50) {
      const records = await bb.sdk.threads.experimental_listPluginMetadata({ threadIds: ids.slice(start, start + 50) });
      for (const parentId of ids.slice(start, start + 50)) {
        const data = records.threads.find(record => record.threadId === parentId)?.metadata ?? {};
        for (const [key, value] of Object.entries(data)) {
          if (key.startsWith("disable:") && value === true && !rules.has(key.slice(8))) rules.set(key.slice(8), parentId);
        }
      }
    }
    const groups = await catalogRows({ projectId: thread.projectId, environmentId: thread.environmentId }, thread.providerId);
    for (const [name, owner] of rules) {
      const row = groups.get(name) ?? { name, paths: [], authors: [], state: "disabled" } as SkillRow;
      row.state = "disabled";
      if (owner !== id) row.inheritedFrom = owner;
      groups.set(name, row);
    }
    return sortedRows(groups);
  }

  function sortedRows(groups: Map<string, SkillRow>) {
    return [...groups.values()].map(row => ({ ...row, authors: row.authors.length ? row.authors : ["Unknown author"] })).sort((a,b) => a.name.localeCompare(b.name));
  }

  async function toggle(target: Selection, name: string, enabled: boolean) {
    if (target.scope === "thread") {
      const thread = await bb.sdk.threads.get({ threadId: target.threadId });
      if (!enabled && !supportedProviders.includes(thread.providerId)) throw new Error("This BB build cannot enforce thread skill exclusions for " + thread.providerId);
      const current = (await threadRows(thread.id)).find(row => row.name === name);
      if (!current) throw new Error("Unknown skill in this thread.");
      if (!enabled && current.unavailableReason) throw new Error(current.unavailableReason);
      if (current.inheritedFrom) throw new Error("Enable this skill in " + current.inheritedFrom);
      const key = "disable:" + name;
      await bb.sdk.threads.updatePluginMetadata({ threadId: thread.id, ...(enabled ? { remove: [key] } : { set: { [key]: true } }) });
    } else {
      await setEnabled(target, name, enabled);
    }
    bb.realtime.publish("changed", {});
    return true;
  }
  bb.rpc.register(contract, {
    projects: async () => (await bb.sdk.projects.list()).map(({ id, name }) => ({ id, name }))
      .sort((a, b) => a.name.localeCompare(b.name)),
    projectSkills: async ({ projectId }) => sortedRows(await catalogRows({ projectId, environmentId: null })),
    usagePage: async ({ threadId, after }) => {
      const events = await bb.sdk.threads.events.list({
        threadId, afterSeq: String(after), order: "asc", limit: "64",
        types: ["client/turn/requested", "item/completed"],
      });
      return { counts: countLoads(events), next: events.length === 64 ? events[63].seq : null };
    },
    threads: async () => (await bb.sdk.threads.list({ limit: 200 })).map(t => ({ id: t.id, title: t.title || t.id })),
    threadInfo: async ({ threadId }) => {
      const thread = await bb.sdk.threads.get({ threadId });
      return { provider: thread.providerId, supported: supportedProviders.includes(thread.providerId), runtimeAvailable: supportedProviders.length > 0 };
    },
    list: async input => input.scope === "thread" ? threadRows(input.threadId) : row.array().parse(await inventory(input)),
    toggle: input => toggle(input, input.name, input.enabled),
  });

  const usage = "bb plugin run skill-switchboard list|enable <name>|disable <name> --global | --project <absolute-path> | --folder <absolute-path> | --thread <id>";
  bb.cli.register({
    name: "skill-switchboard",
    summary: "List installed skills and switch them on or off",
    async run(argv) {
      if (!argv.length || argv.includes("--help")) return { exitCode: 0, stdout: usage };
      const [verb, ...args] = argv;
      const name = verb === "list" ? "" : args.shift();
      const [flag, directory = ""] = args;
      if (flag === "--thread" && args.length === 2 && directory && ["list","enable","disable"].includes(verb)) {
        if (verb === "list") return {exitCode: 0, stdout: (await threadRows(directory)).map(row => row.state + "\t" + row.name).join("\n") || "No skills found."};
        if (!name) return {exitCode: 1, stderr: usage};
        await toggle({scope: "thread", threadId: directory}, name, verb === "enable");
        return {exitCode: 0, stdout: name + (verb === "enable" ? " enabled" : " disabled")};
      }
      const scope = flag === "--project" ? "project" : flag === "--folder" ? "folder" : "global";
      if (!(["list", "enable", "disable"].includes(verb)) || (verb !== "list" && !name) ||
          (scope === "global" ? flag !== "--global" || args.length !== 1 : args.length !== 2)) {
        return { exitCode: 1, stderr: usage };
      }
      const target = { scope, directory } as z.output<typeof selection>;
      if (name) {
        await toggle(target, name, verb === "enable");
        return { exitCode: 0, stdout: name + (verb === "enable" ? " enabled" : " disabled") };
      }
      const rows = row.array().parse(await inventory(target));
      return { exitCode: 0, stdout: rows.map(r => r.state + "\t" + r.name).join("\n") || "No skills found." };
    },
  });
}
