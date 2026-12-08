# Quickstart (AWOS Portable 2.3.0, about 10 minutes)

Use the synthetic inputs in `examples/synthetic-project`. Set `<PROJECT_ROOT>` to a fresh absolute temporary directory and `<PACKAGE>` to this package folder.

1. `node <PACKAGE>/cli/awos.mjs init <PROJECT_ROOT> --host manual`
2. `node <PACKAGE>/cli/awos.mjs doctor --project-root <PROJECT_ROOT>`
3. Route (all paths absolute; `E` is `<PACKAGE>/examples/synthetic-project`): `node <PACKAGE>/cli/awos.mjs route route --request E/request.json --catalog E/catalog.json --providers E/providers.json --authorization E/authorization.json --now 2030-01-02T00:00:00Z` (the first `route` is the awos subcommand, the second is the router command). Expected: one JSON line with `"ok":true` and the primary `example-worker` / `gpt-6.2-luna`.
4. Plan: `node <PACKAGE>/cli/awos.mjs plan plan --plan E/plan.json`. Expected: `"ok":true` with one wave.
5. Create a ledger record from inside the project: `cd <PROJECT_ROOT> && node <PACKAGE>/cli/awos.mjs ledger create --input E/ledger-task.json`. The base defaults to `<PROJECT_ROOT>/.awos/state/communication/`. Expected: `"result":"CREATED","status":"READY"`; running it again reports `DUPLICATE_SAME`.
6. `node <PACKAGE>/cli/awos.mjs status --project-root <PROJECT_ROOT>` lists recorded tasks.

The manual host does not dispatch. For real work, connect a supported host only after reviewing its profile, confirming authorization and permissions, and independently verifying its receipt. See the example README for observed source-script outputs.

## Where to go next

- [DISPATCH_GUIDE.md](DISPATCH_GUIDE.md): the Lead's operating procedure (permission check, preflight, `deliver`, the final check, receipt and verdict).
- `templates/TASK_ORDER_TEMPLATE.md`: the task order and the Lead checklist. Read "Diagnostic results are not dispatch authorization" there: exit code 0, `ok:true` or `DIAGNOSTIC_OK` from a diagnostic command never authorizes a dispatch; only a successful `deliver` plus the final checks does.
- [KNOWN_LIMITS.md](KNOWN_LIMITS.md) and [HOST_BOUNDARY.md](HOST_BOUNDARY.md): what the package does not do.
