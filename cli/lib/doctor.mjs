// awos doctor: local, read-only checks. No network, no writes.
import { accessSync, constants, existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { listFiles, sha256File } from "./init.mjs";

const json = (file) => JSON.parse(readFileSync(file, "utf8"));

export function runDoctor({ packageRoot, projectRoot }) {
  const checks = [];
  const add = (id, status, detail) => checks.push({ id, status, detail });
  const major = Number(process.versions.node.split(".")[0]);
  add("node_version", major >= 24 ? "PASS" : "FAIL", `node ${process.versions.node} (needs >=24)`);

  // package integrity: only when the package ships its manifest (a built package does; a dev tree does not)
  const pm = path.join(packageRoot, "MANIFEST.sha256.json");
  if (existsSync(pm)) {
    try {
      const m = json(pm); const bad = [];
      for (const [rel, h] of Object.entries(m.files)) { const f = path.join(packageRoot, rel); if (!existsSync(f) || sha256File(f) !== h) bad.push(rel); }
      const extra = listFiles(packageRoot).filter((rel) => rel !== "MANIFEST.sha256.json" && !Object.hasOwn(m.files, rel));
      add("package_manifest", bad.length || extra.length ? "FAIL" : "PASS", bad.length || extra.length ? `changed/missing: ${bad.join(", ") || "none"}; unlisted: ${extra.join(", ") || "none"}` : `${Object.keys(m.files).length} files match`);
    } catch { add("package_manifest", "FAIL", "package manifest unreadable"); }
  } else add("package_manifest", "WARN", "no MANIFEST.sha256.json (development tree)");

  const awos = path.join(projectRoot, ".awos");
  if (!existsSync(awos)) { add("project_initialized", "FAIL", "no .awos directory; run awos init"); return result(checks); }
  add("project_initialized", "PASS", ".awos present");
  let config;
  try { config = json(path.join(awos, "config.json")); add("config", config.schema === "awos-config-v1" && ["t3", "manual"].includes(config.host) ? "PASS" : "FAIL", `host=${config.host}`); }
  catch { add("config", "FAIL", "config.json missing or invalid"); }

  try {
    const kv = readFileSync(path.join(awos, "KIT_VERSION"), "utf8").trim(), vv = readFileSync(path.join(awos, "kit", "VERSION"), "utf8").trim();
    add("kit_version", kv === vv ? "PASS" : "FAIL", kv === vv ? kv : "KIT_VERSION differs from kit/VERSION");
  } catch { add("kit_version", "FAIL", "KIT_VERSION or kit/VERSION unreadable"); }

  // project kit vs. the package running this doctor (PKG-2): a difference means an upgrade is pending, not a failure.
  try {
    const pv = readFileSync(path.join(packageRoot, "VERSION"), "utf8").trim(), kv = readFileSync(path.join(awos, "kit", "VERSION"), "utf8").trim();
    add("package_vs_project_version", pv === kv ? "PASS" : "WARN", pv === kv ? pv : `project kit ${kv} differs from this package ${pv}; see docs/UPGRADE.md`);
  } catch { add("package_vs_project_version", "WARN", "package VERSION or project kit/VERSION unreadable"); }

  try {
    const m = json(path.join(awos, "manifest.json")); const bad = [];
    for (const [rel, h] of Object.entries(m.files)) { const f = path.join(awos, rel); if (!existsSync(f) || sha256File(f) !== h) bad.push(rel); }
    add("kit_manifest", bad.length ? "FAIL" : "PASS", bad.length ? `changed or missing: ${bad.join(", ")}` : `${Object.keys(m.files).length} kit files match`);
  } catch { add("kit_manifest", "FAIL", "manifest.json missing or invalid"); }

  for (const f of ["providers.json", "catalog.json"]) {
    try { const d = json(path.join(awos, f)); add(f, d && typeof d === "object" && !Array.isArray(d) ? "PASS" : "FAIL", d?.schema ?? "no schema field"); }
    catch { add(f, "FAIL", "missing or not valid JSON"); }
  }
  try { accessSync(path.join(awos, "state", "communication"), constants.R_OK | constants.W_OK); add("state_dir", "PASS", ".awos/state/communication is readable and writable"); }
  catch { add("state_dir", "FAIL", ".awos/state/communication missing or not writable"); }

  // provenance availability comes from the host profile. Manual mode reports UNAVAILABLE, never PASS.
  try {
    const prof = json(path.join(awos, "kit", "adapters", config?.host === "t3" ? "host-t3" : "host-manual", "host-profile.json"));
    add("host_provenance", prof.provenance?.available ? "PASS" : "UNAVAILABLE", prof.provenance?.available ? `${prof.profile_id} (host ${prof.host?.name} ${prof.host?.tested_version}); verify with the host's own thread listing` : prof.provenance?.unavailable_reason ?? "UNAVAILABLE");
  } catch { add("host_provenance", "FAIL", "host profile unreadable"); }
  return result(checks);
}
const result = (checks) => ({ ok: !checks.some((c) => c.status === "FAIL"), checks, network_used: false, writes_performed: 0 });
