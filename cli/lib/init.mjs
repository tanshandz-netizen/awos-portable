// awos init: create <project>/.awos/ from the package. Idempotent; never overwrites an existing file.
import { constants, copyFileSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import path from "node:path";

export const KIT_DIRS = ["core", "adapters", "cli"];
const PROJECT_FILES = [ // [destination under .awos/, source under the package]
  ["providers.json", "templates/providers.json"], ["catalog.json", "templates/catalog.json"],
  ["templates/TASK_ORDER_TEMPLATE.md", "templates/TASK_ORDER_TEMPLATE.md"], ["templates/authorization.json", "templates/authorization.json"],
  ["PROJECT_INSTRUCTIONS.md", "templates/PROJECT_INSTRUCTIONS.md"], ["AGENTS.md.template", "templates/AGENTS.md.template"],
  ["skills/awos-routing/SKILL.md", "skills/awos-routing/SKILL.md"], ["skills/awos-routing/UPGRADE_AND_ACCEPTANCE.md", "skills/awos-routing/UPGRADE_AND_ACCEPTANCE.md"],
];

export const sha256File = (file) => createHash("sha256").update(readFileSync(file)).digest("hex");
export function listFiles(dir, base = dir) {
  const result = [];
  for (const entry of readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
    const full = path.join(dir, entry.name);
    if (entry.isSymbolicLink()) throw new Error(`symbolic link in kit: ${path.relative(base, full)}`);
    if (entry.isDirectory()) result.push(...listFiles(full, base));
    else if (entry.isFile()) result.push(path.relative(base, full).split(path.sep).join("/"));
  }
  return result;
}

// PKG-5 Phase C (D5): local path-boundary protection. BEFORE the first write, every existing component of the install destination (".awos" and each directory
// below it that a file will be written into) is checked with lstat: a symbolic link or a non-directory there is refused, whether it points outside or inside the
// project, so nothing is ever written through a link. Ancestors ABOVE the project root are not inspected (aliases such as macOS /tmp keep working); the project root
// itself must be a real directory. Existing destination FILES that are links stay a conflict (never followed or overwritten). Limits: this is not host-level
// isolation and does not stop a path being replaced concurrently between this check and the write (no atomic install, no race-proof guarantee).
const refuseLink = (rel, what) => Object.assign(new Error(`refusing to install: ${what} (${rel || "."}) under the project's .awos is a symbolic link or not a directory; remove it deliberately and run init again (nothing was written)`), { code: "SYMLINK_IN_INSTALL_TARGET" });
function assertInstallBoundary(awos, relDirs) {
  const checked = new Set();
  for (const relDir of relDirs) {
    const parts = relDir === "" ? [] : relDir.split("/");
    for (let i = 0; i <= parts.length; i += 1) {
      const rel = parts.slice(0, i).join("/");
      if (checked.has(rel)) continue;
      checked.add(rel);
      let st; try { st = lstatSync(rel === "" ? awos : path.join(awos, ...rel.split("/"))); } catch (error) { if (error?.code === "ENOENT") break; throw error; }
      if (st.isSymbolicLink()) throw refuseLink(rel, rel === "" ? ".awos itself" : "directory");
      if (!st.isDirectory()) throw refuseLink(rel, "path component");
    }
  }
}
export function runInit({ packageRoot, projectRoot, host }) {
  if (!["t3", "manual"].includes(host)) throw Object.assign(new Error("--host must be t3 or manual"), { code: "USAGE" });
  if (!projectRoot || !path.isAbsolute(projectRoot) || projectRoot !== path.resolve(projectRoot) || projectRoot === path.parse(projectRoot).root) throw Object.assign(new Error("project root must be an absolute, normalized, non-root directory path"), { code: "USAGE" });
  let st; try { st = lstatSync(projectRoot); } catch { throw Object.assign(new Error("project root does not exist"), { code: "USAGE" }); }
  if (!st.isDirectory() || st.isSymbolicLink()) throw Object.assign(new Error("project root must be a real directory"), { code: "USAGE" });
  const kitVersion = readFileSync(path.join(packageRoot, "VERSION"), "utf8").trim();
  const awos = path.join(projectRoot, ".awos");
  const plan = []; // { dest (relative to .awos), src (absolute) , kit: boolean }
  for (const dir of KIT_DIRS) for (const rel of listFiles(path.join(packageRoot, dir), packageRoot)) plan.push({ dest: `kit/${dir}/${rel.slice(dir.length + 1)}`, src: path.join(packageRoot, dir, rel.slice(dir.length + 1)), kit: true });
  plan.push({ dest: "kit/VERSION", src: path.join(packageRoot, "VERSION"), kit: true }, { dest: "kit/LICENSE", src: path.join(packageRoot, "LICENSE"), kit: true });
  for (const [dest, src] of PROJECT_FILES) plan.push({ dest, src: path.join(packageRoot, src), kit: false });

  const created = [], unchanged = [], conflicts = [];
  // D5: validate the whole destination before any write. Directories that will receive files: every plan destination's directory plus state/communication.
  const relDirs = new Set(["", "state/communication"]);
  for (const item of plan) { const d = path.posix.dirname(item.dest); relDirs.add(d === "." ? "" : d); }
  assertInstallBoundary(awos, relDirs);
  // Belt and braces for an existing .awos: its real path must be the project's own .awos (the project root is resolved once, so aliases above it are fine).
  if (existsSync(awos) && realpathSync(awos) !== path.join(realpathSync(projectRoot), ".awos")) throw refuseLink("", ".awos itself");
  mkdirSync(awos, { recursive: true, mode: 0o700 });
  mkdirSync(path.join(awos, "state", "communication"), { recursive: true, mode: 0o700 });
  const hashes = {};
  for (const item of plan) {
    const target = path.join(awos, item.dest);
    if (existsSync(target) || isLink(target)) {
      if (!isLink(target) && lstatSync(target).isFile() && sha256File(target) === sha256File(item.src)) { unchanged.push(item.dest); if (item.kit) hashes[item.dest] = sha256File(target); }
      else conflicts.push(item.dest);
      continue;
    }
    mkdirSync(path.dirname(target), { recursive: true, mode: 0o700 });
    copyFileSync(item.src, target, constants.COPYFILE_EXCL);
    created.push(item.dest);
    if (item.kit) hashes[item.dest] = sha256File(target);
  }
  const writeOnce = (name, text) => {
    const target = path.join(awos, name);
    if (existsSync(target)) { (readFileSync(target, "utf8") === text ? unchanged : conflicts).push(name); return; }
    writeFileSync(target, text, { flag: "wx", mode: 0o600 }); created.push(name);
  };
  const config = `${JSON.stringify({ schema: "awos-config-v1", host, host_profile: host === "t3" ? "host-t3" : "host-manual", kit_version: kitVersion }, null, 2)}\n`;
  writeOnce("config.json", config);
  writeOnce("KIT_VERSION", `${kitVersion}\n`);
  if (!conflicts.length) {
    const manifest = `${JSON.stringify({ schema: "awos-manifest-v1", kit_version: kitVersion, algorithm: "sha256", files: Object.fromEntries(Object.entries(hashes).sort(([a], [b]) => (a < b ? -1 : 1))) }, null, 2)}\n`;
    writeOnce("manifest.json", manifest);
  }
  return { ok: conflicts.length === 0, kit_version: kitVersion, host, awos_dir: awos, created: created.length, unchanged: unchanged.length, conflicts, note: conflicts.length ? "existing files differ from the package and were NOT overwritten; review them, then remove or keep them deliberately" : created.length ? "initialized" : "already initialized; nothing changed" };
}
const isLink = (p) => { try { return lstatSync(p).isSymbolicLink(); } catch { return false; } };
