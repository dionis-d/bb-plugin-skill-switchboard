import { useCallback, useEffect, useRef, useState } from "react";
import { definePluginApp, experimental_Icon as Icon, useRealtime, useRpc, useSdk } from "@get-bb/plugin-sdk/app";
import { Button } from "./components/ui/button";
import { Input } from "./components/ui/input";
import { Manager } from "./skills-manager";
import { SkillUsage } from "./skill-usage";
import type { contract, SkillRow, Selection } from "./server";

type CatalogTarget = { scope: "catalog"; projectId: string };

function DeleteSkill({ row, busy, remove }: {
  row: SkillRow;
  busy: boolean;
  remove: (path: string) => Promise<boolean>;
}) {
  const [path, setPath] = useState<string | null>(null);
  const available = row.paths.filter(item => !row.conflictPaths?.includes(item));
  if (!available.length) return null;
  if (path === null) return (
    <Button size="sm" variant="outline" aria-label={"Delete " + row.name} disabled={busy}
      onClick={() => setPath(available.length === 1 ? available[0] : "")}>Delete</Button>
  );
  return <form className="flex w-full flex-wrap items-center gap-2" onSubmit={async event => {
    event.preventDefault();
    if (!busy && available.includes(path) && await remove(path)) setPath(null);
  }}>
    {available.length === 1
      ? <span className="min-w-0 break-all text-sm">Move {path} to Trash?</span>
      : <select autoFocus aria-label={"Installation of " + row.name + " to delete"} value={path}
          className="max-w-full rounded-md border border-input bg-background p-2 text-sm"
          disabled={busy} onChange={event => setPath(event.target.value)}>
          <option value="">Choose an installation to delete</option>
          {available.map(item => <option key={item} value={item}>{item}</option>)}
        </select>}
    <small className="text-muted-foreground">Links to a folder in Trash stop working until you restore it.</small>
    <Button size="sm" type="submit" variant="destructive" disabled={busy || !path}>Move to Trash</Button>
    <Button size="sm" type="button" variant="outline" disabled={busy} onClick={() => setPath(null)}>Cancel</Button>
  </form>;
}

function Skills({ target, openThread, openInstallation, initialPath }: {initialPath:string;openInstallation:(t:Selection,path:string)=>void; target: Selection | CatalogTarget; openThread: (id: string) => void }) {
  const rpc = useRpc<typeof contract>();
  const [rows, setRows] = useState<SkillRow[] | null>(null);
  const [threadInfo, setThreadInfo] = useState<{ supported: boolean; provider: string; runtimeAvailable: boolean } | null>(null);
  const threadSupport = threadInfo?.supported;
  const [filter, setFilter] = useState("");
  const [author, setAuthor] = useState("");
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [activePath,setActivePath] = useState(initialPath);
  const [checked,setChecked] = useState<string[]>([]);
  const [confirmRemove,setConfirmRemove] = useState(false);
  const managerArea=useRef<HTMLDivElement>(null);
  useEffect(()=>{if(activePath)managerArea.current?.scrollIntoView({block:"start"});},[activePath]);
  const local = target.scope !== "thread" && target.scope !== "catalog" ? target : null;
  const version = useRef(0);
  const refresh = useCallback(async () => {
    const request = ++version.current;
    try {
      const [next, info] = await Promise.all([
        target.scope === "catalog" ? rpc.call("projectSkills", { projectId: target.projectId }) : rpc.call("list", target),
        target.scope === "thread" ? rpc.call("threadInfo", {threadId: target.threadId}) : null,
      ]);
      if (request === version.current && info) setThreadInfo(info);
      if (request === version.current) { setRows(next); setError(""); }
    } catch (cause) {
      if (request === version.current) setError(String(cause));
    }
  }, [rpc, target]);
  useEffect(() => { void refresh(); return () => { version.current++; }; }, [refresh]);
  useRealtime("changed", refresh);
  async function toggle(row: SkillRow, enabled: boolean) {
    if (target.scope === "catalog") return;
    setBusy(row.name);
    try { await rpc.call("toggle", { ...target, name: row.name, enabled }); await refresh(); }
    catch (cause) { await refresh(); setError(String(cause)); }
    finally { setBusy(""); }
  }
  const authors = [...new Set(rows?.flatMap(row => row.authors))].sort((a, b) => a.localeCompare(b));
  async function removeInstallation(path: string) {
    if (!local) return false;
    setBusy("remove");
    try {
      await rpc.call("remove", { ...local, path });
      setActivePath(current => current === path ? "" : current);
      setChecked(current => current.filter(item => item !== path));
      setConfirmRemove(false);
      await refresh();
      return true;
    } catch (cause) {
      await refresh();
      setError(String(cause));
      return false;
    } finally {
      setBusy("");
    }
  }
  const selected = authors.includes(author) ? author : "";
  const visible = rows?.filter(row => (!selected || row.authors.includes(selected)) && row.name.toLowerCase().includes(filter.toLowerCase()));
  const groups = (selected ? [selected] : authors).map(label => ({
    label, rows: visible?.filter(row => row.authors.includes(label)) ?? [],
  })).filter(group => group.rows.length);
  const blocked = threadInfo?.runtimeAvailable ? rows?.filter(row => row.state === "disabled" && (
    !threadSupport || (threadInfo.provider === "claude-code" && row.name.includes(":"))
  )) ?? [] : [];
  return <section className="mt-5">
    {local && <div ref={managerArea}><Manager key={activePath} path={activePath} target={local} refresh={refresh} onClose={()=>setActivePath("")}/></div>}
    {local && checked.length > 0 && <div className="flex flex-wrap gap-2"><Button variant="outline" disabled={!!busy} onClick={async()=>{
      if(!confirmRemove){setConfirmRemove(true);return;}setBusy("remove");
      try{await rpc.call("removeMany",{...local,paths:checked});setActivePath("");setChecked([]);await refresh();}
      catch(e){setError(String(e));}finally{setBusy("");setConfirmRemove(false);}
    }}>{confirmRemove?"Confirm move to trash":"Move selected to trash"} ({checked.length})</Button>
    <Button variant="outline" onClick={()=>{setChecked([]);setConfirmRemove(false);}}>Clear selection</Button></div>}
    {blocked.length > 0 && <div className="mb-3 rounded-md border border-border p-3 text-sm" role="alert">
      <strong>{threadInfo?.provider} cannot start this thread.</strong> It cannot hide the following skills. Re-enable them where they were disabled, then retry.
      <ul className="mt-2 list-inside list-disc">{blocked.map(row => <li key={row.name}>{row.name}
        {row.inheritedFrom ? <> · <button className="underline" onClick={() => openThread(row.inheritedFrom!)}>{row.inheritedFrom}</button></> : " · this thread"}
      </li>)}</ul>
    </div>}
    {target.scope === "thread" && !blocked.length && <p className="mb-3 text-sm">{threadSupport === false
      ? "This BB build or provider does not support thread skill switches."
      : "A switch applies to this thread and its descendants when a new provider session starts."}</p>}
    <div className="flex items-center gap-2">
      <Input aria-label="Filter skills by name" placeholder="Filter skills by name" value={filter} onChange={e => setFilter(e.target.value)} />
      <select aria-label="Filter by author" value={selected} onChange={e => setAuthor(e.target.value)}
        className="max-w-[45%] rounded-md border border-input bg-background p-2 text-sm">
        <option value="">All authors</option>
        {authors.map(label => <option key={label}>{label}</option>)}
      </select>
      <Button variant="outline" onClick={refresh}>Refresh</Button>
    </div>
    {error && <p className="mt-3 text-sm text-destructive" role="alert">{error}</p>}
    <p className="my-3 text-sm text-muted-foreground" role="status">{rows
      ? visible?.length + " of " + rows.length + " skills" : error ? "" : "Loading skills…"}</p>
    {groups.map(group => <section key={group.label} aria-label={group.label}>
      <h2 className="mt-5 border-b border-border pb-1 text-sm font-semibold">{group.label}</h2>
      <ul className="divide-y divide-border">
      {group.rows.map(row => <li key={row.name} className="flex flex-wrap items-center gap-3 py-3">
        <details className="min-w-0 flex-1">
          <summary className="cursor-pointer break-words font-medium">{row.name}</summary>
          {row.paths.map(path => <div key={path} className="my-1 break-all font-mono text-xs text-muted-foreground">{local && <input type="checkbox" aria-label={"Select "+path} checked={checked.includes(path)} onChange={e=>{setConfirmRemove(false);setChecked(e.target.checked?[...checked,path]:checked.filter(p=>p!==path));}}/>} {path}
            {target.scope==="thread" && <Button size="sm" variant="outline" onClick={async()=>{try{
              const destination=await rpc.call("installation",{threadId:target.threadId,file:path});
              if(destination)openInstallation(destination,path.replace(/[/\\]SKILL\.md$/i,""));else setError("This installation is managed by its provider.");
            }catch(e){setError(String(e));}}}>View installation</Button>} {local && <Button variant="outline" size="sm" onClick={()=>setActivePath(path)}>Manage</Button>}</div>)}
        </details>
        <span className="text-sm text-muted-foreground">{busy === row.name ? "Saving…" : row.state}</span>
        {target.scope === "catalog" ? null : row.inheritedFrom ? <small>Inherited from <button className="underline" onClick={() => openThread(row.inheritedFrom!)}>{row.inheritedFrom}</button></small> : row.unavailableReason && row.state === "enabled" ? <small>{row.unavailableReason}</small> : row.state === "conflict" ? <small>Both copies exist. Check the paths before restoring.</small> :
          <>{row.state !== "enabled" && <Button size="sm" variant="outline" aria-label={"Enable " + row.name} disabled={!!busy || (target.scope === "thread" && threadSupport !== true && row.state !== "disabled")} onClick={() => toggle(row, true)}>Enable</Button>}
            {row.state !== "disabled" && <Button size="sm" variant="outline" aria-label={"Disable " + row.name} disabled={!!busy || (target.scope === "thread" && threadSupport !== true)} onClick={() => toggle(row, false)}>Disable</Button>}</>}
        {local && <DeleteSkill key={JSON.stringify([row.paths, row.conflictPaths])} row={row} busy={!!busy} remove={removeInstallation}/>}
      </li>)}
      </ul>
    </section>)}
    {rows && visible?.length === 0 && <p>{rows.length ? "No matching skills." : "No installed skills found here."}</p>}
  </section>;
}

function ProjectPicker({ value, onChange }: { value: string; onChange: (id: string) => void }) {
  const rpc = useRpc<typeof contract>();
  const [projects, setProjects] = useState<{ id: string; name: string }[] | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    let current = true;
    rpc.call("projects").then(items => {
      if (!current) return;
      const seen = new Set<string>();
      const repeated = new Set<string>();
      for (const { name } of items) {
        if (seen.has(name)) repeated.add(name);
        seen.add(name);
      }
      setProjects(items.map(({ id, name }) => ({ id, name: repeated.has(name) ? name + " (" + id + ")" : name })));
      setError("");
    }, cause => { if (current) setError(String(cause)); });
    return () => { current = false; };
  }, [rpc]);
  return <div className="mt-4">
    <select aria-label="BB project" value={value} disabled={!projects?.length}
      className="w-full rounded-md border border-input bg-background p-2 text-sm"
      onChange={event => onChange(event.target.value)}>
      <option value="">{error ? "Projects unavailable" : !projects ? "Loading projects..." : projects.length ? "Choose a BB project" : "No BB projects found"}</option>
      {projects?.map(project => <option key={project.id} value={project.id}>{project.name}</option>)}
    </select>
    {error && <p role="alert">{error}</p>}
  </div>;
}

const globalTarget: Selection = { scope: "global", directory: "" };
function SkillLocations() {
  const rpc = useRpc<typeof contract>();
  const sdk=useSdk();
  const [initialPath,setInitialPath]=useState("");
  const [threads, setThreads] = useState<{id:string;title:string}[]>([]);
  const [threadSearch, setThreadSearch] = useState("");
  const [pickerError, setPickerError] = useState("");
  const [scope, setScope] = useState<Selection["scope"]>("global");
  const [directory, setDirectory] = useState("");
  const [target, setTarget] = useState<Selection | CatalogTarget | null>(globalTarget);
  useEffect(() => {
    if (scope !== "thread") return;
    let current = true;
    rpc.call("threads").then(items => { if (current) { setThreads(items); setPickerError(""); } },
      error => { if (current) setPickerError(String(error)); });
    return () => { current = false; };
  }, [scope, rpc]);
  function openThread(id: string) {
    setThreadSearch(id);
    setTarget({ scope: "thread", threadId: id });
  }
  return <>
      <div role="group" aria-label="Skill location" className="flex flex-wrap gap-2">
        {(["global", "project", "folder", "thread"] as const).map(value => <Button key={value}
          variant={scope === value ? "default" : "outline"} aria-pressed={scope === value}
          onClick={() => { setInitialPath(""); setPickerError(""); setScope(value); setTarget(value === "global" ? globalTarget : null); }}>
          {{ global: "Global", project: "Project", folder: "Skills folder", thread: "Thread & children" }[value]}
        </Button>)}
      </div>
      {scope === "thread" && <form className="mt-4 flex gap-2" onSubmit={event => {
        event.preventDefault(); openThread(threadSearch.trim());
      }}>
        <Input aria-label="Thread" list="switchboard-threads" placeholder="Choose a thread or enter its ID"
          value={threadSearch} onChange={e => {setThreadSearch(e.target.value); setTarget(null);}} />
        <datalist id="switchboard-threads">{threads.map(t => <option key={t.id} value={t.id}>{t.title}</option>)}</datalist>
        <Button disabled={!threadSearch.trim()}>Open</Button>
      </form>}
      {pickerError && <p role="alert">{pickerError}</p>}
      {scope === "project" && <ProjectPicker value={target?.scope === "catalog" ? target.projectId : ""}
        onChange={async id => { setInitialPath("");setDirectory("");setTarget(id ? {scope:"catalog",projectId:id}:null);
          if(id)try{const dir=await rpc.call("projectDirectory",{id});if(dir){setDirectory(dir);setTarget(current=>current?.scope==="catalog"&&current.projectId===id?{scope:"project",directory:dir}:current);}}catch(e){setPickerError(String(e));}
        }} />}
      {(scope === "project" || scope === "folder") && <form className="mt-4 flex gap-2" onSubmit={event => {
        event.preventDefault(); setTarget({ scope, directory: directory.trim() });
      }}>
        <Input aria-label="Absolute directory path" placeholder={scope === "project" ? "Or enter an absolute project directory" : "Directory containing skill folders"}
          value={directory} onChange={e => { setDirectory(e.target.value); setTarget(null); }} />
        <Button type="button" variant="outline" onClick={async()=>{try{const hostId=(await sdk.system.config()).primaryHostId;if(!hostId)throw Error("BB has no primary host.");const picked=await sdk.hosts.pickFolder({hostId,clientHostId:hostId});if(picked.path){setDirectory(picked.path);setInitialPath("");setTarget({scope,directory:picked.path});}}catch(e){setPickerError(String(e));}}}>Browse</Button>
        <Button type="submit" disabled={!directory.trim()}>Open</Button>
      </form>}
      {target && <Skills key={target.scope === "catalog" ? "project:" + target.projectId : target.scope === "thread" ? target.threadId : target.scope + target.directory} target={target} openThread={openThread} initialPath={initialPath} openInstallation={(t,p)=>{setScope(t.scope);setTarget(t);setInitialPath(p);if(t.scope!=="thread")setDirectory(t.directory);}} />}
  </>;
}

function Switchboard() {
  const [showUsage, setShowUsage] = useState(false);
  return <main className="h-full overflow-y-auto">
    <div className="mx-auto max-w-3xl p-5">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
        <h1 className="text-xl font-semibold">Skills Manager</h1>
        <Button type="button" variant="outline" onClick={() => setShowUsage(open => !open)}>
          <Icon name={showUsage ? "ArrowLeft" : "ChartColumn"} className="size-4" aria-hidden />
          {showUsage ? "Back to skills" : "Skill usage"}
        </Button>
      </div>
      <div hidden={showUsage}><SkillLocations /></div>
      {showUsage && <SkillUsage />}
    </div>
  </main>;
}
export default definePluginApp(app => {
  app.slots.navPanel({ id: "skills", title: "Skills Manager", icon: "SlidersHorizontal", path: "skills", component: Switchboard });
});
