# Manual uninstall, partial installs and conflict recovery

There is **no uninstall command and no transactional install**. This page is the whole procedure. It never deletes your business project and never deletes `.awos/` as a whole: `.awos/state/` holds your task records, authorizations and receipts. All commands act on **one project path that you give explicitly**; nothing depends on the current working directory.

## 1. What is what

Everything below is inside `<project>/.awos/`.

| Path | What it is | By default |
|---|---|---|
| `kit/` (core, cli, adapters, `VERSION`, `LICENSE`), `KIT_VERSION`, `manifest.json` | **AWOS program files** copied by `init`. `manifest.json` lists the SHA-256 of every file under `kit/` | removed by uninstall |
| `config.json` | project configuration (host, host profile, kit version) | kept |
| `providers.json`, `catalog.json` | **your configuration**, seeded by `init`; you are expected to edit them | kept |
| `templates/`, `skills/`, `PROJECT_INSTRUCTIONS.md`, `AGENTS.md.template` | text seeded by `init` that you may have edited | kept |
| `state/` | **your task data**: ledger records, transitions, authorizations, preflight records, receipts | **kept, never deleted by this procedure** |

## 2. Manual uninstall (program files only)

1. Do not run this while a task is `DELIVERING`, `DISPATCHED` or `STOPPED_UNCERTAIN` without reconciling it first (`DISPATCH_GUIDE.md` section 2).
2. Back up what is yours: copy `.awos/state/` and any file in the "kept" rows that you edited, to a place outside `.awos/`.
3. Run the block below **twice**. Without `CONFIRM=yes` it is a dry run: it validates everything, prints the normalized project path and exactly what it would remove, and removes nothing. Then run it again with `CONFIRM=yes`. Set `PROJECT` to the absolute path of the project root (for example `PROJECT=/work/my-project`).

The block stops, removing nothing, when: `PROJECT` is unset or not an absolute path; `PROJECT` is not in normal form (a trailing slash, `//`, or `.` / `..` segments are refused, because a trailing slash makes the shell follow a symbolic link instead of reporting it); the path is not an existing real directory, or its last component is a symbolic link or any other alias of a different directory (all refused, with or without a trailing slash, and it never falls back to the current directory); `.awos` is missing, is a symbolic link, or has no AWOS `config.json`; `kit`, `KIT_VERSION` or `manifest.json` is a symbolic link; `manifest.json` is missing or unreadable while a `kit` exists; or any file under `kit/` was changed, added, is a link, or is not listed in the manifest (it prints those files; move or back them up, then run again). If there is nothing to remove it says so and exits 0, so repeating it is safe. It only ever removes `kit/`, `KIT_VERSION` and `manifest.json` under the validated `.awos`.

```sh
set -eu
if [ -z "${PROJECT:-}" ]; then echo "STOP: set PROJECT to the absolute path of the project root" >&2; exit 2; fi
case "$PROJECT" in /*) ;; *) echo "STOP: PROJECT must be an absolute path" >&2; exit 2;; esac
case "$PROJECT" in */|*//*|*/.|*/./*|*/..|*/../*) echo "STOP: PROJECT must be written in normal form (no trailing slash, no //, no . or .. segments): $PROJECT" >&2; exit 2;; esac
if [ -L "$PROJECT" ] || [ ! -d "$PROJECT" ]; then echo "STOP: not an existing real directory: $PROJECT" >&2; exit 2; fi
ROOT=$(cd "$PROJECT" && pwd -P) || { echo "STOP: cannot enter $PROJECT" >&2; exit 2; }
PARENT=$(cd "$(dirname "$PROJECT")" && pwd -P) || { echo "STOP: cannot enter the parent of $PROJECT" >&2; exit 2; }
if [ "$PARENT/$(basename "$PROJECT")" != "$ROOT" ]; then echo "STOP: $PROJECT is not the real path of the project (the last path component is an alias): $ROOT" >&2; exit 2; fi
if [ -z "$ROOT" ] || [ "$ROOT" = "/" ]; then echo "STOP: refusing to act on the filesystem root" >&2; exit 2; fi
A="$ROOT/.awos"
if [ -L "$A" ] || [ ! -d "$A" ]; then echo "STOP: $A is missing or is a symbolic link" >&2; exit 2; fi
if [ ! -f "$A/config.json" ] || ! grep -q '"awos-config-v1"' "$A/config.json"; then echo "STOP: $A is not an AWOS project (no awos-config-v1 config.json)" >&2; exit 2; fi
if [ ! -e "$A/kit" ] && [ ! -e "$A/KIT_VERSION" ] && [ ! -e "$A/manifest.json" ]; then echo "Nothing to uninstall: no program files under $A (already uninstalled)."; exit 0; fi
if [ -L "$A/kit" ] || [ -L "$A/KIT_VERSION" ] || [ -L "$A/manifest.json" ]; then echo "STOP: a program path under $A is a symbolic link" >&2; exit 2; fi
if [ -d "$A/kit" ]; then
  node --input-type=module -e '
    import { readFileSync, readdirSync, lstatSync, existsSync } from "node:fs";
    import { createHash } from "node:crypto";
    import path from "node:path";
    const a = process.argv[1], problems = [];
    let manifest;
    try { manifest = JSON.parse(readFileSync(path.join(a, "manifest.json"), "utf8")).files; } catch { console.error("STOP: manifest.json is missing or unreadable, so the kit cannot be verified; compare it with a fresh package first"); process.exit(3); }
    const walk = (dir) => { for (const e of readdirSync(dir, { withFileTypes: true })) { const f = path.join(dir, e.name), rel = path.relative(a, f).split(path.sep).join("/");
      if (e.isSymbolicLink()) problems.push(`link: ${rel}`); else if (e.isDirectory()) walk(f);
      else if (!Object.hasOwn(manifest, rel)) problems.push(`not in the manifest (yours?): ${rel}`);
      else if (createHash("sha256").update(readFileSync(f)).digest("hex") !== manifest[rel]) problems.push(`changed: ${rel}`); } };
    walk(path.join(a, "kit"));
    for (const rel of Object.keys(manifest)) if (!existsSync(path.join(a, rel))) problems.push(`missing: ${rel}`);
    if (problems.length) { console.error("STOP: the kit contains files that are not unmodified AWOS program files:\n  " + problems.join("\n  ") + "\nMove or back up the ones that are yours, then run again."); process.exit(3); }
  ' "$A"
fi
echo "Project (normalized): $ROOT"
echo "Will remove ONLY: $A/kit  $A/KIT_VERSION  $A/manifest.json"
echo "Will keep: config.json providers.json catalog.json templates skills PROJECT_INSTRUCTIONS.md AGENTS.md.template and everything under state/"
if [ "${CONFIRM:-}" = "yes" ]; then
  rm -rf -- "$A/kit"
  rm -f -- "$A/KIT_VERSION" "$A/manifest.json"
  echo "Removed the AWOS program files. Your configuration and task data were kept."
else
  echo "Dry run: nothing was removed. Run again with CONFIRM=yes to remove."
fi
```

4. What remains in `.awos/` is configuration and task data. Keep it, or remove individual items deliberately. Remove the `.awos` directory itself only when it is empty (`rmdir`). Never `rm -r .awos` while `state/` holds records you need.

### What `doctor` says afterwards

After a normal uninstall `doctor` still reports `project_initialized` as `PASS`, because that check only means "an `.awos` directory is present". It reports `kit_version` and `kit_manifest` as `FAIL`, so the overall result is not ok. That is the correct signal that the program files are gone while your configuration and records remain. To use the project again, run `init` from a package folder: it recreates the missing program files and leaves everything you kept untouched.

## 3. `init` is not atomic: what an exit 3 means

`init` copies files one by one and **never overwrites an existing file**. When an existing file differs from the package version it is listed under `conflicts`, left exactly as it is, and `init` exits 3 with `ok: false`. Exit 3 does **not** mean that nothing was written:

- files that were missing **are created** (so an interrupted or partly deleted install gets its missing files back);
- files that match the package are counted as `unchanged`;
- files that differ are **kept** (your edits, an older version, or a truncated file) and reported;
- `manifest.json` is written **only when there are no conflicts and none exists yet**; an existing `manifest.json` is never rewritten, so after a conflict on a project that already had a manifest, `doctor` can still report ok. The authoritative record of a conflict is the `init` output (`conflicts`, exit 3), not `doctor`;
- `KIT_VERSION` and `config.json` are also never overwritten: an older version marker stays as it was and is reported as a conflict.

`init` also refuses, before writing anything, to install through a symbolic link: if `.awos`, or a directory under it that `init` has to write into, is a symbolic link or not a directory, it stops with `SYMLINK_IN_INSTALL_TARGET` and writes nothing. Remove the link deliberately and run `init` again. (Aliases above the project root, such as `/tmp` on macOS, are fine. This is a local path check, not host isolation, and it cannot stop a path being swapped by another process during the install.)

## 4. Recovering from a conflict or an interrupted install

1. Read the `conflicts` list in the `init` output.
2. For each conflicting file decide: **keep yours** or **take the package's**.
   - To take the package's version of a file, move your copy aside (keep it), delete the original, and run `init` again: only the missing file is recreated.
   - To keep yours, leave it. The project works, but `init` keeps exiting 3 and no manifest is written if there was none. That is the honest state of a project with deliberately edited program files. Keep customizations in the "kept" files (`providers.json`, `catalog.json`, templates) where possible.
3. A **truncated or partial** file from an interrupted install: delete it and run `init` again. Do not delete `state/`.
4. Run `doctor` again, and keep the `init` result: a complete install has `conflicts: []`, exit 0, a `manifest.json`, and all `doctor` checks pass (`host_provenance` is `UNAVAILABLE` for the manual host).
5. Never edit `KIT_VERSION` by hand to silence a warning. A version mismatch means the program files are from another version; follow `UPGRADE.md`.
