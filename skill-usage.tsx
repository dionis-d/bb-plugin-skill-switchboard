import { useEffect, useState } from "react";
import { useRpc } from "@get-bb/plugin-sdk/app";
import { Button } from "./components/ui/button";
import type { contract } from "./server";

type UsageRow = { name: string; loads: number; threads: number };

export function SkillUsage() {
  const rpc = useRpc<typeof contract>();
  const [version, setVersion] = useState(0);
  const [rows, setRows] = useState<UsageRow[]>([]);
  const [progress, setProgress] = useState("");
  const [failed, setFailed] = useState(0);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(true);
  useEffect(() => {
    let active = true;
    async function scan() {
      setBusy(true);
      setRows([]);
      setFailed(0);
      setError("");
      setProgress("Finding threads…");
      const totals = new Map<string, UsageRow>();
      const threads = await rpc.call("threads");
      let completed = 0;
      let skipped = 0;
      for (const thread of threads) {
        if (!active) return;
        setProgress(`Checking thread ${completed + skipped + 1} of ${threads.length}…`);
        const counts = new Map<string, number>();
        let after = 0;
        try {
          for (;;) {
            const page = await rpc.call("usagePage", { threadId: thread.id, after });
            if (!active) return;
            for (const { name, loads } of page.counts) counts.set(name, (counts.get(name) ?? 0) + loads);
            if (page.next === null) break;
            if (page.next <= after) throw new Error("Thread history cursor did not advance.");
            after = page.next;
          }
        } catch {
          if (!active) return;
          setFailed(++skipped);
          continue;
        }
        completed++;
        for (const [name, loads] of counts) {
          const prior = totals.get(name);
          totals.set(name, { name, threads: (prior?.threads ?? 0) + 1, loads: (prior?.loads ?? 0) + loads });
        }
        if (counts.size) setRows([...totals.values()].sort((a, b) =>
          b.threads - a.threads || b.loads - a.loads || a.name.localeCompare(b.name)));
      }
      if (active) setProgress(`${completed} of ${threads.length} threads checked.`);
    }
    scan().catch(cause => { if (active) { setError(String(cause)); setProgress(""); } })
      .finally(() => { if (active) setBusy(false); });
    return () => { active = false; };
  }, [rpc, version]);

  return <main className="h-full overflow-y-auto">
    <div className="mx-auto max-w-3xl p-5">
      <div className="flex items-center justify-between gap-3">
        <h1 className="text-xl font-semibold">Skill usage</h1>
        <Button variant="outline" disabled={busy} onClick={() => setVersion(n => n + 1)}>Refresh</Button>
      </div>
      <p className="mt-3 text-sm">Skills ranked by the number of threads with a recorded load, across up to 200 threads in the Switchboard picker.</p>
      <p className="my-3 text-sm text-muted-foreground">{progress}</p>
      {error && <p role="alert">{error}</p>}
      {failed > 0 && <p role="status">Could not read history for {failed} {failed === 1 ? "thread" : "threads"}. Totals exclude those threads.</p>}
      {rows.length > 0 ? <table className="w-full text-sm">
        <thead className="border-b border-border"><tr>
          <th scope="col" className="py-2 text-left">Skill</th>
          <th scope="col" className="text-right">Threads</th>
          <th scope="col" className="text-right">Load events</th>
        </tr></thead>
        <tbody className="divide-y divide-border">{rows.map(row => <tr key={row.name}>
          <th scope="row" className="break-all py-2 text-left font-medium">{row.name}</th>
          <td className="text-right tabular-nums">{row.threads}</td>
          <td className="text-right tabular-nums">{row.loads}</td>
        </tr>)}</tbody>
      </table> : !busy && !error && !failed && <p>No skill loads recorded in these threads.</p>}
    </div>
  </main>;
}
