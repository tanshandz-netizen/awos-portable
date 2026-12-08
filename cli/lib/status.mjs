// awos status: one line per task found under .awos/state/communication (read-only; uses the ledger's own loadState).
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

export async function runStatus({ projectRoot }) {
  const base = path.join(projectRoot, ".awos", "state", "communication");
  if (!existsSync(base)) return { ok: false, code: "NOT_INITIALIZED", message: "no .awos/state/communication; run awos init", tasks: [] };
  const { loadState } = await import(pathToFileURL(path.join(projectRoot, ".awos", "kit", "core", "v22-ledger.mjs")).href);
  const tasks = []; let ok = true;
  for (const name of readdirSync(base, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name).sort()) {
    const file = path.join(base, name, "task.json");
    if (!existsSync(file)) continue;
    try {
      const rec = JSON.parse(readFileSync(file, "utf8"));
      const s = await loadState(base + path.sep, rec.task_id, rec.attempt);
      tasks.push({ task_id: s.task_id, attempt: s.attempt, status: s.status, version: s.version, dispatch_count: s.dispatch_count });
    } catch (error) { ok = false; tasks.push({ task_id: name, status: "UNREADABLE", code: error.code ?? "ERROR" }); }
  }
  return { ok, tasks };
}
