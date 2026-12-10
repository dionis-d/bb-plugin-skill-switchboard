import { useEffect, useState } from "react";
import { useRpc } from "@get-bb/plugin-sdk/app";
import { Button } from "./components/ui/button";
import type { contract } from "./server";
import type { usageStatus } from "./usage.mjs";
import type { z } from "zod";

type UsageStatus = z.infer<typeof usageStatus>;

export function SkillUsage() {
  const rpc = useRpc<typeof contract>();
  const [version, setVersion] = useState(0);
  const [status, setStatus] = useState<UsageStatus>();
  const [pending, setPending] = useState(true);
  const [requestError, setRequestError] = useState("");
  const snapshot = status?.snapshot;
  const busy = pending || (status?.refreshing && !requestError);

  useEffect(() => {
    let active = true;
    let timer: number | undefined;

    function fail(cause: unknown) {
      if (!active) return;
      const message = cause instanceof Error ? cause.message : String(cause);
      setRequestError("Could not update Skill usage. " + message);
      setPending(false);
    }

    async function readStatus() {
      const next = await rpc.call("usageStatus");
      if (!active) return;
      setStatus(next);
      setPending(false);
      if (next.refreshing) timer = window.setTimeout(() => readStatus().catch(fail), 750);
    }

    async function load() {
      if (version > 0) await rpc.call("refreshUsage");
      if (active) await readStatus();
    }

    load().catch(fail);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [rpc, version]);

  const error = requestError || status?.error;
  const scanning = status?.refreshing || (pending && version > 0);
  return <main className="h-full overflow-y-auto">
    <div className="mx-auto max-w-3xl p-5">
      <div className="flex items-center justify-between gap-3">
        <h1 className="text-xl font-semibold">Skill usage</h1>
        <Button type="button" variant="outline" disabled={Boolean(busy)} onClick={() => {
          setPending(true);
          setRequestError("");
          setVersion(n => n + 1);
        }}>Refresh</Button>
      </div>
      <p className="mt-3 text-sm">Skills ranked by the number of threads with a recorded load, across up to 200 threads in the Skills Manager picker.</p>
      <p className="my-3 text-sm text-muted-foreground" role="status">
        {snapshot ? <>Last completed scan <time dateTime={snapshot.completedAt}>{new Date(snapshot.completedAt).toLocaleString()}</time>
          {" · "}{snapshot.threadsChecked} {snapshot.threadsChecked === 1 ? "thread" : "threads"} checked</> : status && "No completed scan yet."}
      </p>
      {busy && <p className="my-3 text-sm text-muted-foreground">{scanning ? "Scanning thread history…" : "Loading saved results…"}</p>}
      <div role="alert">{error && !busy && <p className="my-3 text-sm text-destructive">
        {requestError ? error : "Refresh failed. " + error}
        {snapshot && " Showing the last completed scan."}
      </p>}</div>
      {snapshot ? snapshot.rows.length > 0 ? <table className="w-full text-sm">
        <thead className="border-b border-border"><tr>
          <th scope="col" className="py-2 text-left">Skill</th>
          <th scope="col" className="text-right">Threads</th>
          <th scope="col" className="text-right">Load events</th>
        </tr></thead>
        <tbody className="divide-y divide-border">{snapshot.rows.map(row => <tr key={row.name}>
          <th scope="row" className="break-all py-2 text-left font-medium">{row.name}</th>
          <td className="text-right tabular-nums">{row.threads}</td>
          <td className="text-right tabular-nums">{row.loads}</td>
        </tr>)}</tbody>
      </table> : <p>No skill loads were recorded in these threads.</p> :
        !busy && !error && <p>Choose Refresh to scan thread history.</p>}
    </div>
  </main>;
}
