# AWOS Portable 2.3.0 - release notes

AWOS Portable is a self-contained package for running a Lead / Worker / Owner multi-agent workflow on your own projects: routing, planning, a file-based task ledger, acceptance checks, host adapters and a Routing Skill. It needs Node.js 24 or newer and a POSIX shell, has no runtime dependencies, needs no network access and changes no global configuration.

## What is in the package

- **CLI** `cli/awos.mjs`: `init`, `doctor`, `status`, and the `route`, `plan`, `ledger`, `accept`, `flow` command groups.
- **Core** (`core/`): the routing, planning, ledger, acceptance, failure/fallback, evidence and host-profile logic the CLI runs.
- **Host adapters** for T3 Code (tested on 0.1.12) and a manual mode that dispatches nothing.
- **Routing Skill** (`skills/awos-routing/`), the **task order template** and handover template (`templates/`), and a synthetic example (`examples/synthetic-project/`).
- **Documents** (`docs/`): INSTALL, QUICKSTART, DISPATCH_GUIDE, FORMATS, UNINSTALL, UPGRADE, HOST_BOUNDARY, KNOWN_LIMITS, and these notes.
- **A portable test suite** (`test/portable/`, synthetic fixtures only) and a file manifest with a SHA-256 for every file (`MANIFEST.sha256.json`).

## What 2.3.0 adds over the earlier 2.3.0-pkg2 package

Existing projects must read `UPGRADE.md` first; some commands and file formats changed.

- **Dispatch gate hardening.** `ledger deliver` judges time at every commit point with the system clock, re-reads every authorization file, requires the Lead's observed runtime mode, and records a delivery confirmation. Authorization validity is mandatory.
- **`ledger recheck` is diagnostic only.** Its success code is `DIAGNOSTIC_OK` with `dispatch_qualification: false`; it keeps its veto (a refusal means do not call the host) but is never a dispatch permission. An optional `--preflight` reports `MATCH`, `MISMATCH` or `NOT_VERIFIED`. Only a successful `deliver`, followed by the final checks, qualifies a dispatch.
- **History integrity.** New records carry a history marker and transition directory; a task whose history was removed while dispatch evidence survives is refused (`HISTORY_BLOCKED`) and `migrate-history` cannot override it. It is not a tool to reset a task or clear quota.
- **Replacement attempts** (`attempt N > 1`) have their own authorization and are checked at create, migrate, check-dispatch, preflight and deliver; `ledger withdraw` cancels a never-dispatched attempt.
- **Order header** is one strictly parsed line; the parent authorization must be named by its exact id.
- **Install and uninstall safety.** `init` refuses symbolic links and conflicting files before writing; a documented, path-checked manual uninstall removes only the program files and keeps your configuration and task data (`UNINSTALL.md`).

## Verified at release

- Portable suite: 1543 of 1543 tests pass (run from a copy under a path with spaces and CJK characters, with an empty environment).
- Package manifest verified, deterministic rebuild, and a content scan with no findings.
- Install, `doctor`, uninstall, reinstall and the upgrade path from 2.3.0-pkg2 were exercised.
- Not verified: installation on another device (`NOT_VERIFIED`) and collaboration between two different Worker providers (`NOT_TESTED`).

## Limits you should know before relying on it

Read `KNOWN_LIMITS.md`. In short: AWOS organizes and records a Lead's process; it is not a host lock, does not make a check and a host call atomic, does not provide host-level isolation, and does not protect against someone who can rewrite its local files. Only T3 Code 0.1.12 on macOS was tested. Token and cost use are reported as UNAVAILABLE or UNKNOWN, never zero.

## License

MIT, Copyright (c) 2026 Zhoujun Ju. See `LICENSE` and `NOTICE`.
