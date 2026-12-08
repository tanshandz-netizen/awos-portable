---
name: awos-routing
description: Use when a Lead needs to route, authorize, record, dispatch, and verify a bounded Worker task.
---

# Lead routing procedure

Use this workflow for delegated work with a clear deliverable. The Owner is the sole authorization source. A coordinator may relay instructions but cannot grant authority.

1. Decide whether the Lead should do the work directly or a Worker has a separable package. Routing output informs judgement; it does not make the decision.
2. Confirm provider, model, effort, runtime mode, budget, scope, and host capabilities are authorized and available. Use least privilege. Stop if required evidence is missing.
3. Record the Owner authorization and task scope. Write a task order with deliverables, read/write allowlists, acceptance criteria, stop conditions, timeout, and retry limit. A Worker cannot delegate or expand scope.
4. Create the ledger record, check dispatch eligibility, run preflight, then record delivery before invoking the host. These checks organize the Lead process; they are not host interlocks.
5. Dispatch through the host with an explicit `runtimeMode` equal to the task authorization's value (never inherited), and record host identifiers. Capture the receipt as supplied.
6. Verify receipt status and summary, treat executedModel as host-reported metadata rather than proof, and independently inspect outputs against the original specification. Record an acceptance verdict.

## Ledger call steps (CLI)

All commands run from the project root through `awos ledger <command>` (base defaults to `.awos/state/communication/`); every state change carries `--expected-version`.
1. `create --input <abs task input>`; `status --task <ID>`.
2. `check-dispatch --task <ID>`; then `awos flow preflight ...` and save its record.
3. `deliver --task <ID> [--attempt N] --expected-version N --preflight <abs record> --router-authorization-file <abs path> --observed-runtime-mode <mode>` BEFORE the host dispatch. It uses the system clock (no `--now`) and re-judges the router and child authorization (earliest expiry wins). Read your own `runtimeMode` from the host thread list immediately before and pass exactly that value; a disallowed mode (for example `full-access`) stops with `RUNTIME_MODE_DRIFT`. That is the **Lead's** mode, checked against your own authorization. The **Worker's** `runtimeMode` for the host call comes from the verified task authorization and the router decision (`decision.primary.runtime_mode`), never from an example or a habit. Without a valid preflight that is at most 1800 s old it refuses. **Continue to the host call only if `deliver` printed `ok:true` with a `result`; an exit code alone, or the exit code or `ok:true` of any other command, is never dispatch authorization. If `deliver` returned `UNCERTAIN`, `EXPIRED_DURING_DELIVERY` or any refusal, do not call the host: stop and reconcile (`uncertain`, `recover`).** See `docs/DISPATCH_GUIDE.md`.
3b. Immediately before the host call: `recheck --task <ID> [--attempt N] --router-authorization-file <abs path> --observed-runtime-mode <mode>` (read-only, last check; the host call itself is outside the CLI; optional `--preflight <abs path>` reports `preflight_binding` MATCH / MISMATCH / NOT_VERIFIED). `recheck` is diagnostic only: `DIAGNOSTIC_OK` has `dispatch_qualification: false` and is never a dispatch permission by itself; only a `deliver` that returned `ok:true` qualifies a dispatch, and recheck keeps its veto. On any refusal do not call the host and record the consumed reservation with `uncertain`.
4. `dispatched ... --run-id --host-task-id --child-thread-id` with the host identifiers.
5. `receipt --receipt-sha256 <hash>` after saving the raw receipt; then `verdict --accepted|--rejected --review-sha256 <hash>`.
6. If the outcome is unclear: `uncertain --reason ...`, then reconcile against the host; never re-deliver on uncertainty. Cancel with `cancel-requested` and `cancelled --confirmed` only after observation.

Exit codes: 0 ok, 2 usage, 3 refusal/state conflict, 4 corrupt/not found, 5 IO. Exit code 0, `ok:true` and `DIAGNOSTIC_OK` from a diagnostic command (`status`, `check-dispatch`, `recheck`, `doctor`) never establish or restore dispatch eligibility: dispatch needs a successful `deliver` plus the final checks, and an uncertain, failed or unconfirmed delivery must not proceed on a later diagnostic result.

## Authorization and stop gates

Effective scope is Owner authorization ∩ project rules ∩ task order ∩ actual runtime permissions. Message text alone does not prove authority. Stop for unclear provenance, conflicting records, missing authorization, out-of-scope changes, unexpected retries, or uncertain execution. New fees, credentials or accounts, scope expansion, cross-project access, irreversible actions, push/remote changes, or full-access for Workers require explicit Owner authorization. Never silently switch to an unauthorized provider or model.

## Failure and retry

A retry is allowed only when its single retry was written in advance and the prior attempt is confirmed not executed. Uncertain outcomes are not retry permission. Do not automatically fall back to an unauthorized provider. Token use may be unavailable and cost unknown; never treat unknown as zero.

## Mechanical checks and judgement

Router, planner, ledger, preflight, and acceptance checks validate inputs and record evidence. They do not authorize work, guarantee exactly-once delivery, prove safety, or replace Lead judgement. The Lead owns acceptance.

## T3 Code notes

The tested host profile targets T3 Code 0.1.12. Host task events and cancellation guarantees are narrow and version-specific; consult the profile and known limits.
