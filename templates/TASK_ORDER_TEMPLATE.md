# Worker task order: <TASK_ID>

## Verification
- Lead thread: <LEAD_THREAD_ID>; Worker identity/parent relationship verified through host metadata.
- Owner authorization record: <AUTHORIZATION_RECORD>; scope and validity: <SCOPE_AND_VALIDITY>.
- Project: <PROJECT_ROOT>; task and authorization records match. If unverifiable, stop.

## Allowed writes
- Runtime mode: <EXPLICIT_ALLOWED_MODE>
- Files/directories: <WRITE_ALLOWLIST>
- Reads: <READ_ALLOWLIST>
- No delegation, permission expansion, or out-of-scope edits.

## Specification
- Goal: <GOAL>
- Deliverables: <DELIVERABLES>
- Provider/model/effort: <AUTHORIZED_TARGET>
- Timeout and retry limit: <TIMEOUT> / <RETRY_LIMIT>
- Stop conditions: <STOP_CONDITIONS>

## Tests and acceptance
- Required checks: <CHECKS>
- Test command rule: never pass a directory to `node --test` (it fails on Node 24 for any content). Use `node --test` with no argument, a glob, or explicit file paths: <TEST_COMMAND>
- Run the real thing: besides unit tests, run the actual CLI or program on a sample input and report its real stdout, stderr and exit code in your result. Shell heredocs can double-escape backslashes (a literal `\n` instead of a newline), so a file can look right and still be wrong. Passing unit tests alone is not acceptance.
- Independent Lead checks: <INDEPENDENT_CHECKS>
- Do not treat completion status or executedModel alone as proof.

## Finish rule
Return status, concise summary, executedModel as host-reported, host identifiers, files changed, commands and exit codes, the real output of the CLI or program you ran (not only test results), limitations, and any stop condition. Stop on ambiguity, failed authorization, unexpected retry, or uncertain execution.

## Lead checklist
- [ ] Authorization and task scope recorded before dispatch
- [ ] Lead `runtimeMode` read from the host immediately before deliver and passed as `--observed-runtime-mode` (checked against the Lead's own authorization); preflight record at most 1800 s old (refresh after any pause); `deliver` given the same `--router-authorization-file` the preflight used
- [ ] `deliver` returned `ok:true` (not merely exit code 0 of some other command), and the final `ledger recheck` immediately before the host call returned no refusal (`DIAGNOSTIC_OK` is diagnostic only; on any refusal do not call the host)
- [ ] Worker `runtimeMode` in the host call equals the value in the verified task authorization and router decision (not copied from an example, never inherited)
- [ ] Ledger create/check-dispatch/preflight/deliver completed before host dispatch
- [ ] Receipt independently checked against original criteria, including running the real CLI or program (not only the Worker's tests)
- [ ] Verdict recorded; no automatic unauthorized fallback

### Diagnostic results are not dispatch authorization

A successful diagnostic result, including exit code 0, ok: true, or DIAGNOSTIC_OK, does not establish or restore dispatch eligibility.

Dispatch requires an explicitly successful delivery operation and completion of all mandatory final authorization, timing, binding, and runtime-mode checks.

An uncertain, failed, or unconfirmed delivery must not proceed on the basis of a subsequent diagnostic result.

When execution eligibility cannot be established, stop and reconcile the task before taking further action.
