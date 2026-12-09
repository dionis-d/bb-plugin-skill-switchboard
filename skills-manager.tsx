import { useEffect, useState } from "react";
import { useBbNavigate, useRpc, useSdk } from "@get-bb/plugin-sdk/app";
import { Button } from "./components/ui/button";
import { Input } from "./components/ui/input";
import type { contract, Selection } from "./server";

type Local = Exclude<Selection, { scope: "thread" }>;
type Inspection = {
  actual: string;
  linked: boolean;
  parked: boolean;
  revision: string;
  description: string;
  body: string;
  tracked: boolean;
};
type Preview = {
  source: string;
  version: string;
  changes: { file: string; kind: string; conflict: boolean }[];
};
const panel = "my-3 grid gap-3 rounded-md border border-border p-3";
const select = "rounded-md border border-input bg-background p-2 text-sm";

export function Manager({
  target,
  path,
  refresh,
  onClose,
}: {
  target: Local;
  path: string;
  refresh: () => Promise<void>;
  onClose: () => void;
}) {
  const rpc = useRpc<typeof contract>(),
    sdk = useSdk(),
    nav = useBbNavigate();
  const [mode, setMode] = useState(path ? "installation" : "");
  const [error, setError] = useState(""),
    [status, setStatus] = useState(""),
    [busy, setBusy] = useState(false);
  const [source, setSource] = useState(""),
    [name, setName] = useState(""),
    [description, setDescription] = useState(""),
    [body, setBody] = useState("");
  const [roots, setRoots] = useState<string[]>([]),
    [root, setRoot] = useState("");
  const [item, setItem] = useState<Inspection | null>(null),
    [independent, setIndependent] = useState(true);
  const [preview, setPreview] = useState<Preview | null>(null),
    [choices, setChoices] = useState<Record<string, "source" | "local">>({});
  const [results, setResults] = useState<{ id: string; name: string }[]>([]);
  const [trash, setTrash] = useState<
    { id: string; path: string; parked: boolean }[]
  >([]);
  const [cwd, setCwd] = useState(
    target.scope === "project" ? target.directory : "",
  );
  const [confirmId, setConfirmId] = useState("");
  const [replacement, setReplacement] = useState<Record<string, string>>({});
  const input = { ...target, path };
  useEffect(() => {
    if (!path) return;
    let active = true;
    rpc.call("inspect", { ...target, path }).then(
      (value) => {
        if (active) {
          setItem(value);
          setDescription(value.description);
          setBody(value.body);
        }
      },
      (e) => {
        if (active) setError(String(e));
      },
    );
    return () => {
      active = false;
    };
  }, [path, target, rpc]);
  async function act(fn: () => Promise<void>) {
    setBusy(true);
    setError("");
    setStatus("");
    try {
      await fn();
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }
  async function host() {
    const id = (await sdk.system.config()).primaryHostId;
    if (!id) throw Error("BB has no primary host.");
    return id;
  }
  async function run(verb: "install" | "update") {
    const scope = target.scope === "global" ? "global" : "project";
    const terminalId = await rpc.call("launch", {
      scope,
      directory: cwd,
      verb,
      value: verb === "install" ? source : nameForUpdate(),
    });
    if (!(await nav.experimental_openTerminal({ terminalId })))
      throw Error("Open the Skills Manager terminal in BB to continue.");
    setStatus("Refresh the inventory when the command finishes.");
  }
  function nameForUpdate() {
    return path.split(/[\\/]/).pop()!;
  }
  async function complete(message: string) {
    await refresh();
    setMode("");
    setStatus(message);
    if (path) onClose();
  }
  const btn = (label: string, fn: () => Promise<void>, disabled = false) => (
    <Button
      size="sm"
      variant="outline"
      disabled={busy || disabled}
      onClick={() => void act(fn)}
    >
      {label}
    </Button>
  );
  const show = (next: string) => {
    setError("");
    setStatus("");
    setMode(next);
  };
  const editor = (
    <>
      <label>
        Description
        <Input
          value={description}
          onChange={(e) => setDescription(e.target.value)}
        />
      </label>
      <label>
        Instructions
        <textarea
          className={select + " block min-h-48 w-full font-mono"}
          value={body}
          onChange={(e) => setBody(e.target.value)}
        />
      </label>
    </>
  );
  const linkChoice = item?.linked && (
    <label>
      Linked to <code>{item.actual}</code>
      <select
        className={select}
        value={independent ? "copy" : "shared"}
        onChange={(e) => setIndependent(e.target.value === "copy")}
      >
        <option value="copy">Make independent copy</option>
        <option value="shared">Edit shared skill</option>
      </select>
    </label>
  );
  return (
    <section aria-label="Manage skills" className={panel}>
      <div className="flex flex-wrap items-center gap-2">
        {path ? (
          <>
            <strong className="break-all">{path}</strong>
            {btn("Close", async () => onClose())}
          </>
        ) : (
          <>
            {btn("Install with npx", async () => show("install"))}
            {btn("BB registry", async () => {
              show("registry");
              setSource("");
            })}
            {btn("Create skill", async () => {
              const list = await rpc.call("roots", target);
              setRoots(list);
              setRoot(
                list.find((p) => /[\\/]\.agents[\\/]skills$/.test(p)) ??
                  list[0],
              );
              setDescription("");
              setBody("");
              setName("");
              show("create");
            })}
            {btn("Trash", async () => {
              setTrash(await rpc.call("trash", target));
              show("trash");
            })}
          </>
        )}
      </div>
      {mode === "installation" && (
        <div className="flex flex-wrap gap-2">
          {btn("Edit", async () => show("edit"), !item)}
          {target.scope !== "folder" &&
            item?.tracked &&
            !item.parked &&
            btn("Update with npx", () => run("update"))}
          {btn(
            "Review update",
            async () => {
              show("review");
              setSource("");
              setPreview(null);
            },
            !item,
          )}
          {btn(
            "Open folder",
            async () => {
              if (
                !nav.experimental_openFileExternally({
                  target: {
                    kind: "host",
                    hostId: await host(),
                    path: item!.actual,
                  },
                  location: null,
                })
              )
                throw Error("This client cannot open the folder.");
            },
            !item,
          )}
          {btn("Move to trash", async () => show("remove"))}
        </div>
      )}
      {mode === "install" && (
        <>
          {target.scope !== "global" && (
            <label>
              Project folder
              <Input value={cwd} onChange={(e) => setCwd(e.target.value)} />
              {btn("Choose folder", async () => {
                const hostId = await host();
                const result = await sdk.hosts.pickFolder({
                  hostId,
                  clientHostId: hostId,
                });
                if (result.path) setCwd(result.path);
              })}
            </label>
          )}
          <label>
            Repository or local source
            <Input value={source} onChange={(e) => setSource(e.target.value)} />
          </label>
          {btn(
            "Open install terminal",
            () => run("install"),
            !source.trim() || (target.scope !== "global" && !cwd.trim()),
          )}
        </>
      )}
      {mode === "registry" && (
        <>
          <label>
            Search the BB registry
            <Input value={source} onChange={(e) => setSource(e.target.value)} />
          </label>
          {btn("Search", async () => {
            const page = await sdk.skills.registry.search({ query: source });
            setResults(page.skills);
            if (!page.skills.length) setStatus("No matching registry skills.");
          })}
          {results.map((r) => (
            <div key={r.id}>
              {r.name} <small>{r.id}</small>{" "}
              {btn("Install", async () => {
                const result = await sdk.skills.registry.install({
                  registrySkillId: r.id,
                });
                await refresh();
                setStatus("Installed at " + result.filePath);
              })}
            </div>
          ))}
        </>
      )}
      {mode === "create" && (
        <>
          <label>
            Installation directory
            <select
              className={select + " block w-full"}
              value={root}
              onChange={(e) => setRoot(e.target.value)}
            >
              {roots.map((r) => (
                <option key={r}>{r}</option>
              ))}
            </select>
          </label>
          <label>
            Skill name
            <Input value={name} onChange={(e) => setName(e.target.value)} />
          </label>
          {editor}
          {btn(
            "Create",
            async () => {
              await rpc.call("create", {
                ...target,
                root,
                name,
                description,
                body,
              });
              await complete("Created " + name);
            },
            !root || !name || !description || !body,
          )}
        </>
      )}
      {mode === "edit" && item && (
        <>
          {linkChoice}
          {editor}
          {btn(
            "Save changes",
            async () => {
              await rpc.call("edit", {
                ...input,
                description,
                body,
                revision: item.revision,
                independent,
              });
              await complete("Saved.");
            },
            !description || !body,
          )}
        </>
      )}
      {mode === "remove" && (
        <>
          {btn("Confirm move to trash", async () => {
            await rpc.call("remove", input);
            await complete("Moved to trash.");
          })}
        </>
      )}
      {mode === "review" && (
        <>
          <label>
            Skill source
            <Input
              value={source}
              placeholder="Recorded source, or enter a repository or local folder"
              onChange={(e) => {
                setSource(e.target.value);
                setPreview(null);
              }}
            />
          </label>
          {btn(
            source ? "Review connected source" : "Review recorded source",
            async () => {
              setPreview(await rpc.call("preview", { ...input, source }));
              setChoices({});
            },
          )}
          {preview && (
            <>
              <p>{preview.source}</p>
              {linkChoice}
              {!preview.changes.length && <p>Files match the source.</p>}
              {preview.changes.map((c) => (
                <label
                  key={c.file}
                  className="flex flex-wrap items-center gap-2"
                >
                  <code>{c.file}</code>
                  {c.kind}
                  {c.conflict && (
                    <select
                      aria-label={"Resolution for " + c.file}
                      className={select}
                      value={choices[c.file] ?? ""}
                      onChange={(e) =>
                        setChoices({
                          ...choices,
                          [c.file]: e.target.value as "source" | "local",
                        })
                      }
                    >
                      <option value="">Choose a resolution</option>
                      <option value="local">Keep local</option>
                      <option value="source">Use source</option>
                    </select>
                  )}
                </label>
              ))}
              {btn(
                "Apply reviewed update",
                async () => {
                  await rpc.call("apply", {
                    ...input,
                    source,
                    decision: {
                      version: preview.version,
                      choices,
                      independent,
                    },
                  });
                  await complete("Updated.");
                },
                preview.changes.some((c) => c.conflict && !choices[c.file]),
              )}
            </>
          )}
        </>
      )}
      {mode === "trash" && (
        <>
          {!trash.length && <p>Trash is empty.</p>}
          {trash.map((t) => (
            <div key={t.id} className={panel}>
              <strong>{t.path}</strong>
              {t.parked && <small>Restores disabled</small>}
              <Input
                aria-label="Restore under another folder name"
                placeholder="Optional replacement folder name"
                value={replacement[t.id] ?? ""}
                onChange={(e) =>
                  setReplacement({ ...replacement, [t.id]: e.target.value })
                }
              />
              {btn("Restore", async () => {
                await rpc.call("finishTrash", {
                  ...target,
                  id: t.id,
                  replacement: replacement[t.id] ?? "",
                  purge: false,
                });
                setTrash(await rpc.call("trash", target));
                await refresh();
              })}
              {btn(
                confirmId === t.id
                  ? "Confirm permanent deletion"
                  : "Delete permanently",
                async () => {
                  if (confirmId !== t.id) {
                    setConfirmId(t.id);
                    return;
                  }
                  await rpc.call("finishTrash", {
                    ...target,
                    id: t.id,
                    replacement: "",
                    purge: true,
                  });
                  setTrash(await rpc.call("trash", target));
                },
              )}
            </div>
          ))}
        </>
      )}
      {mode &&
        mode !== "installation" &&
        btn("Cancel", async () => show(path ? "installation" : ""))}
      {error && (
        <p role="alert" className="text-destructive">
          {error}
        </p>
      )}
      {status && <p role="status">{status}</p>}
    </section>
  );
}
