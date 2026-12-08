# Synthetic example

Fictional inputs use task `AWOS-EXAMPLE-001` and dates in 2030. Use absolute temporary copies as CLI inputs. The router request/context shape follows the source router CLI; planner input follows the planner schema; ledger input follows `createTaskRecord`. Run source equivalents from the repository: `node scripts/v22-router-cli.mjs route --request <abs-request> --catalog <abs-catalog> --providers <abs-providers> --authorization <abs-authorization> --now 2030-01-02T00:00:00Z`; `node scripts/v22-planner-cli.mjs plan --plan <abs-plan>`; `node scripts/v22-ledger-cli.mjs create --input <abs-ledger-task> --base <abs-temp-base>`. Record only outputs observed in your environment.

## Observed verification in source checkout

Using absolute temp copies and the commands above, router exited 0 and selected `example-worker` / `gpt-6.2-luna` at `low`, with `gpt-6.2-sol` as fallback and warning `FIRST_USE`; planner exited 0 with plan order `summary` and one wave; ledger create exited 0 with result `CREATED`, status `READY`, version 1, and durability `file_sync: OK`, `dir_sync: OK`. Hashes and generated path are environment-specific. These are source-script checks, not a host dispatch test.

## Runtime mode in this example (do not copy it)

The Worker mode here is `approval-required`. It comes from the example's own records: `authorization.json` allows only `approval-required` and the router decision carries `runtime_mode: approval-required`, which equals `ledger-task.json`'s `runtime_mode`. A real task takes the Worker's `runtimeMode` from **its** verified task authorization and router decision, and passes that value explicitly to the host. The Lead's own mode is separate: read it from the host and pass it to `ledger deliver --observed-runtime-mode`, checked against the Lead's own authorization (`docs/DISPATCH_GUIDE.md` section 1).
