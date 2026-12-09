import { defineRpcContract, type BbPluginApi } from "@get-bb/plugin-sdk";
import * as manager from "./manager.mjs";
import { review } from "./review.mjs";
import { homedir } from "node:os";
import { basename, delimiter, isAbsolute } from "node:path";
import { realpath, stat } from "node:fs/promises";
import { authorsFromText, declaredAuthors } from "./authors.mjs";
import { join } from "node:path";
import { z } from "zod";
import { inventory, setEnabled, scanScope } from "./inventory.mjs";
import { countLoads } from "./usage.mjs";

const selection = z.object({
  scope: z.enum(["project", "folder", "global"]),
  directory: z.string().max(32767).default(""),
});
const field = z.string().min(1).max(32767);
const installPath = selection.extend({path:field});
const manifest = {description:z.string().trim().min(1).max(32768),body:z.string().min(1).max(2_000_000)};
const changeSet = z.object({source:field,version:field,changes:z.array(z.object({file:field,kind:z.string(),conflict:z.boolean()}))});
const check = installPath.extend({source:z.string().max(32767)});
const decision = z.object({version:field,choices:z.record(z.string(),z.enum(["local","source"])),independent:z.boolean()});
const launcher = selection.extend({verb:z.enum(["install","update"]),value:field});
const threadId = z.string().min(1).max(128);
const target = z.union([selection, z.object({ scope: z.literal("thread"), threadId })]);
const row = z.object({
  name: z.string(), authors: z.array(z.string()), paths: z.array(z.string()),
  conflictPaths: z.array(z.string()).optional(),
  inheritedFrom: z.string().optional(),
  unavailableReason: z.string().optional(),
  state: z.enum(["enabled", "disabled", "mixed", "conflict"]),
});
export type SkillRow = z.infer<typeof row>;
export type Selection = z.output<typeof target>;
export const contract = defineRpcContract({
  projectDirectory:{input:z.object({id:field}),output:z.string().nullable()},
  installation:{input:z.object({threadId,file:field}),output:selection.nullable()},
  removeMany:{input:selection.extend({paths:z.array(field).min(1).max(128)}),output:z.boolean()},
  roots:{input:selection,output:z.array(field)},
  inspect:{input:installPath,output:z.object({actual:field,linked:z.boolean(),parked:z.boolean(),revision:field,description:z.string(),body:z.string(),tracked:z.boolean()})},
  create:{input:selection.extend({root:field,name:field,...manifest}),output:z.boolean()},
  edit:{input:installPath.extend({...manifest,revision:field,independent:z.boolean()}),output:z.boolean()},
  remove:{input:installPath,output:z.string()},
  trash:{input:selection,output:z.array(z.object({id:field,name:field,path:field,parked:z.boolean()}))},
  finishTrash:{input:selection.extend({id:z.uuid(),replacement:z.string(),purge:z.boolean()}),output:z.boolean()},
  preview:{input:check,output:changeSet},
  apply:{input:check.extend({decision}),output:z.boolean()},
  launch:{input:launcher,output:z.string()},
  usagePage: {
    input: z.object({ threadId, after: z.number().int().nonnegative() }),
    output: z.object({
      counts: z.array(z.object({ name: z.string(), loads: z.number().int().positive() })),
      next: z.number().int().nullable(),
    }),
  },
  projects: { input: z.null(), output: z.array(z.object({ id: z.string(), name: z.string() })) },
  projectSkills: { input: z.object({ projectId: z.string().min(1).max(128) }), output: z.array(row) },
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
  async function change<T>(work:()=>Promise<T>) {
    const result = await manager.serialized(work);
    bb.realtime.publish("changed", {});
    return result;
  }
  async function launch(input:z.infer<typeof launcher>) {
    const {verb,value,scope,directory} = input;
    if (scope === "folder") throw Error("Choose the project folder for the skills CLI.");
    if (value.startsWith("-") || /[\u0000-\u001f]/.test(value)) throw Error("Invalid command argument.");
    if (verb === "update") {
      const matches = (await scanScope(input)).filter(i => (i.name === value || basename(i.path) === value));
      if (!matches.length || matches.some(i => i.parked)) throw Error("Use Review update for disabled or missing installations.");
      if (!(await manager.info(input,matches[0].path)).tracked) throw Error("Connect a source and use Review update for this skill.");
    }
    if (scope === "project" && !isAbsolute(directory)) throw Error("Choose an absolute project directory.");
    const cwd = scope === "global" ? homedir() : await realpath(directory);
    if (!isAbsolute(cwd) || !(await stat(cwd)).isDirectory()) throw Error("Choose a project folder.");
    const hostId = (await bb.sdk.system.config()).primaryHostId;
    if (!hostId) throw Error("BB has no primary host.");
    let executable = ["npx"];
    if (process.platform === "win32") {
      for (const directory of (process.env.PATH ?? "").split(delimiter).filter(isAbsolute)) {
        const entry = join(directory,"node_modules","npm","bin","npx-cli.js");
        if ((await stat(entry).catch(()=>null))?.isFile()) {
          executable = ["node",entry];
          break;
        }
      }
    }
    const argv = [...executable,"skills",verb === "install" ? "add" : "update",verb === "update" ? basename(value) : value];
    if (scope === "global") argv.push("-g"); else if (verb === "update") argv.push("-p");
    return (await bb.sdk.terminals.create({scope:{kind:"host_path",hostId,cwd},cols:100,rows:30,title:"Skills Manager",start:{mode:"argv",argv}})).id;
  }
  bb.rpc.register(contract, {
    projectDirectory: async ({id}) => {
      const project = await bb.sdk.projects.get({projectId:id});
      const hostId = (await bb.sdk.system.config()).primaryHostId;
      const sources = project.sources.filter(s=>s.hostId===hostId);
      return (sources.find(s=>s.isDefault) ?? sources[0])?.path ?? null;
    },
    installation:async ({threadId:id,file})=>{
      const thread = await bb.sdk.threads.get({threadId:id});
      const project = await bb.sdk.projects.get({projectId:thread.projectId});
      const host = (await bb.sdk.system.config()).primaryHostId;
      const scopes:z.output<typeof selection>[] = [{scope:"global",directory:""},...project.sources.filter(s=>s.hostId===host).map(s=>({scope:"project" as const,directory:s.path}))];
      for(const scope of scopes) if((await scanScope(scope)).some(i=>join(i.path,"SKILL.md")===file))return scope;
      return null;
    },
    removeMany: t=>change(async()=>{
      const ids:string[]=[];
      const paths=await Promise.all([...new Set(t.paths)].map(async path=>{const item=await manager.selected(t,path);return {path,linked:(await manager.exists(item.physical))?.isSymbolicLink()};}));
      paths.sort((a,b)=>Number(b.linked)-Number(a.linked));
      try{for(const {path} of paths)ids.push(await manager.removeSkill(t,path));}
      catch(error){for(const id of ids.reverse())await manager.finishTrash(t,id,"",false);throw error;}
      return true;
    }),
    roots: t => manager.skillRoots(t),
    inspect: async t => { const {actual,linked,parked,revision,description,body,tracked} = await manager.info(t,t.path); return {actual,linked,parked,revision,description,body,tracked}; },
    create: t => change(async()=>{await manager.createSkill(t,t.name,t.description,t.body,t.root);return true;}),
    edit: t => change(async()=>{await manager.editSkill(t,t.path,t.revision,t.description,t.body,t.independent);return true;}),
    remove: t => change(()=>manager.removeSkill(t,t.path)),
    trash: t => manager.trashEntries(t),
    finishTrash: t => change(async()=>{await manager.finishTrash(t,t.id,t.replacement,t.purge);return true;}),
    preview: t => review(t,t.path,t.source,null),
    apply: t => change(async()=>{await review(t,t.path,t.source,t.decision);return true;}),
    launch,
    usagePage: async ({ threadId, after }) => {
      const events = await bb.sdk.threads.events.list({
        threadId, afterSeq: String(after), order: "asc", limit: "64",
        types: ["client/turn/requested", "item/completed"],
      });
      return { counts: countLoads(events), next: events.length === 64 ? events[63].seq : null };
    },
    projects: async () => (await bb.sdk.projects.list()).map(({ id, name }) => ({ id, name }))
      .sort((a, b) => a.name.localeCompare(b.name)),
    projectSkills: async ({ projectId }) => sortedRows(await catalogRows({ projectId, environmentId: null })),
    threads: async () => (await bb.sdk.threads.list({ limit: 200 })).map(t => ({ id: t.id, title: t.title || t.id })),
    threadInfo: async ({ threadId }) => {
      const thread = await bb.sdk.threads.get({ threadId });
      return { provider: thread.providerId, supported: supportedProviders.includes(thread.providerId), runtimeAvailable: supportedProviders.length > 0 };
    },
    list: async input => input.scope === "thread" ? threadRows(input.threadId) : row.array().parse(await inventory(input)),
    toggle: input => toggle(input, input.name, input.enabled),
  });

  const usage = "Install or update: install <source> | update <skill> --project <path> | --global (opens a BB terminal). Remove: remove <installation-path> --global | --project <path> | --folder <path>.\n"+"bb plugin run skill-switchboard list|enable <name>|disable <name> --global | --project <absolute-path> | --folder <absolute-path> | --thread <id>";
  bb.cli.register({
    name: "skill-switchboard",
    summary: "Manage skill installations and thread availability",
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
      if (name && ["install","update","remove"].includes(verb) && ((flag === "--global" && args.length === 1) || (["--project","--folder"].includes(flag) && args.length === 2))) {
        const selected = {scope,directory} as z.output<typeof selection>;
        if (verb === "remove") return {exitCode:0,stdout:"Moved to trash: " + await change(()=>manager.removeSkill(selected,name))};
        return {exitCode:0,stdout:"BB terminal: " + await launch(launcher.parse({...selected,verb,value:name}))};
      }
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
