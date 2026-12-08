# Known limits (AWOS Portable 2.3.0)

These are the product boundaries of this release. Nothing here is a promise beyond what is stated; where a capability is not listed as verified, it is not claimed.

1. Router model IDs are recognized only as `gpt-<version>-<luna|sol|astra|terra>`; family tiers are hard-coded and other names are `NOT_ROUTABLE`.
2. Ledger, router, and flow runtime-mode constants still use host vocabulary (`approval-required`, `auto-accept-edits`); only provenance and receipts use the host profile.
3. Only T3 Code 0.1.12 is tested. Other hosts and versions are UNKNOWN.
4. Hosts do not guarantee exactly-once delivery. Cancellation is VERIFIED only in one narrow scenario and UNKNOWN otherwise.
5. Accept-check is advisory text-level lint, not proof of safety; decisions stay with the Lead.
6. Ledger CLI deliver gate is a Lead-process check, not a host interlock.
7. Token/cost use is UNAVAILABLE and cost UNKNOWN, never zero.
8. macOS first (POSIX paths); Windows untested.
9. Portable tests use synthetic fixtures; original repository-history regression tests are not shipped. Moved code does not automatically inherit prior repository acceptance. The package received an independent review (PKG-5); the defects it found were fixed in this version.
10. No uninstall or upgrade command; the manual procedures are in UNINSTALL.md and UPGRADE.md. Upgrades stay manual.
11. File ledger assumes a single writer per task directory. Two Leads must not manage the same task at the same time (`SINGLE_WRITER_REQUIRED = true`).
12. `providerInvariants` (a check of one project's own provider-status file against its stop gates) is not part of the package; provider status files in your project are yours to validate.
13. The package ships the V2.2 routing, planning, ledger, acceptance and flow core only. The earlier native-workflow kit, MCP and connector experiments are not included.
14. Only the host-profile fields documented in HOST_BOUNDARY are configurable; other host-specific wording inside core comments and error messages is unchanged.
15. (PKG-4) Permission drift cannot be prevented by the package. `ledger deliver` requires the Lead to pass the `runtimeMode` it read from the host (`--observed-runtime-mode`) and refuses a disallowed value, but the value is Lead-reported, a change after the read is undetectable, and no host-side lock exists. See DISPATCH_GUIDE.md section 1.
16. (PKG-4) Authorization validity is mandatory. Records created before this rule (without `authorization_valid_until_utc`) stay readable but cannot be delivered; there is no migration that gives them a validity.
17. (PKG-4) `ledger deliver` reserves and counts the dispatch before the host call, so a stop between `deliver` and `dispatched` leaves a consumed attempt that is reconciled by hand (DISPATCH_GUIDE.md section 2). It is not one atomic step.
18. (PKG-4) The preflight 1800 s limit is fixed; after an Owner-confirmation pause the preflight must be re-run. `flow preflight` only reports when a record stops being deliverable.
19. (PKG-4) Same-project dispatch was proven on one host version and one pilot task. AWOS has not independently verified whether the host blocks out-of-project file access. No out-of-project reads were observed during PKG-3, but enforcement was not deliberately tested (`NOT_VERIFIED`).
20. (PKG-4) The format documents (FORMATS.md) describe the shipped checks; no generator exists. They are checked against the code by tests, not by a schema file.
21. (PKG-5) The Lead's mode (`--observed-runtime-mode`) is supplied by the operator and is **not independently authenticated against the host**; the package also cannot read the Lead's own authorization. There is a time gap between the permission read and the dispatch and no atomic host guarantee. The Worker's mode is taken from the verified task authorization, but the package cannot see the final host-call parameter: the operator verifies it (DISPATCH_GUIDE.md section 1).
22. (PKG-5) Ledger history: a missing or unreadable history directory of a record created by this version is refused (`CORRUPT`), and a legacy record without verifiable history is not dispatchable until migrated with an explicit confirmation. Replacing the whole history, rolling back to an older backup, forging records with local write access, and deleting both the history marker and directory are **not** detected (`LEDGER_TAMPER_RESISTANCE = NOT_GUARANTEED`). `HOST_EXACTLY_ONCE_EXECUTION = NOT_GUARANTEED`.
23. (PKG-5) Installation is not atomic: `init` exit 3 can coexist with files that were created. Conflict recovery is in UNINSTALL.md. The symbolic-link check before writing is a local path-boundary check; it is not host isolation and does not stop a path being replaced concurrently during an install.
24. (PKG-5) Manual-mode source evidence means local operator entry only (nothing was verified by a host). A T3 `doctor` PASS means the configuration and profile capability are present, not that a live connection exists.
25. (PKG-5) Not verified: installation on another device (`NOT_VERIFIED`); collaboration between two different Worker providers (`NOT_TESTED`).
26. (PKG-5) Time: the package trusts the local system clock; there is no remote time attestation. A real delivery uses only the system clock and refuses an implausible one (`CLOCK_UNTRUSTED`). Timestamp syntax differs between the router and the ledger (FORMATS.md section 1).
27. (PKG-5) The last check before the host call (`ledger recheck`) is run by the Lead and the host call itself happens outside the CLI, so a gap between the check and the call always remains; the package cannot make them atomic. A file changed by another local process after the last check is not detected (local trust; no file locking).
28. (PKG-5) A replacement attempt is checked at create, migrate-history, check-dispatch, preflight and deliver. A legacy `READY` record whose history cannot be verified cannot be withdrawn; the path is to reconcile and create a new linked task (DISPATCH_GUIDE.md section 2.5).
29. (PKG-5 Round 3) There is no atomic dispatch-authorization guarantee across the CLI and the host: `ledger recheck` is a Lead-run check and the host call happens outside the CLI. AWOS cannot detect every external state rollback (for example restoring an older copy of the whole task directory, or deleting ALL persistent evidence of a task: record, marker, transitions and delivery confirmation). Everything the software CAN recognize is handled conservatively: surviving history evidence for a task id and attempt (marker, transitions, delivery confirmation) is never treated as a brand-new task, a reservation that was not confirmed by `deliver` is refused by `recheck`, an expired authorization is refused, and an unsafe project path is refused by the documented uninstall procedure.
30. (PKG-5 Round 3) `recheck` needs the delivery confirmation written by `deliver` of this version. A `DELIVERING` reservation persisted by an earlier package version has none and is refused conservatively (`DELIVERY_NOT_CONFIRMED`); the way out is `ledger recover` or `ledger uncertain`, then a documented replacement attempt.
31. (PKG-5 Round 4) `ledger recheck` is `DIAGNOSTIC_ONLY` (`DISPATCH_QUALIFICATION = false`). Its success code is `DIAGNOSTIC_OK`; it keeps its veto (a refusal means do not call the host) but a success is never a dispatch permission and never re-grants qualification. If `deliver` ends `UNCERTAIN` and even the conservative `STOPPED_UNCERTAIN` write fails, the ledger stays `DELIVERING` and a confirmation that was already published can still produce a non-qualifying `DIAGNOSTIC_OK`; the `deliver` result (`UNCERTAIN`) is what counts.
32. (PKG-5 Round 4) `ledger dispatched` records what the Lead reports; it does not itself re-verify the delivery confirmation, and the ledger cannot stop the host call.
33. (2.3.0) Order header format: a parent authorization id that itself ends in `.` (allowed by the id pattern) cannot be matched by a header that ends the id with a sentence dot, because one trailing `.`, `,` or `;` is dropped from the token before the exact comparison (a trailing `:` is not dropped either). Written as the bare id, such a header gives a false `ORDER_HEADER_MISMATCH`: a refusal, never a wrongly authorized task. Writing the id followed by one extra `.` (for example `parent authorization AUTH-PARENT..` for the id `AUTH-PARENT.`) matches, or use an id without a trailing dot.
34. (2.3.0) After the ledger history of a task is found inconsistent or removed (`HISTORY_BLOCKED`), even `status` exits 4 for that task. This is by design: the only way forward is to reconcile the task or create a new task id (`UPGRADE.md`, the history limitations below).
35. (2.3.0) Contract and responsibility boundary. AWOS gives checks and records; it is not a host interlock. A program that calls the host without going through `ledger deliver` and the final checks is outside what AWOS can stop, and a caller that reads only an exit code (0, `ok:true` or `DIAGNOSTIC_OK`) as permission misuses the interface (see the order template: "Diagnostic results are not dispatch authorization"). AWOS does not provide host-level filesystem isolation or process sandboxing, does not make the check and the host call atomic, and does not provide full tamper resistance of local ledger files.

## Ledger history and rollback limitations

AWOS relies on the integrity and continued retention of its local task
records, transition history, history markers, and delivery confirmations.

Detectable inconsistencies or surviving evidence of prior dispatch prevent
automatic restoration of dispatch eligibility.

AWOS does not provide comprehensive tamper resistance. If all relevant
evidence is removed, replaced, or rolled back together, AWOS may be unable
to establish whether a task previously consumed a dispatch reservation or
reached the execution host.

The operator must preserve the complete ledger history and reconcile
uncertain execution states before authorising further dispatches.

Local ledger state does not independently guarantee exactly-once execution
by the host.
