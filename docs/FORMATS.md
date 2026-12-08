# Record and input formats

These are the formats the checks enforce. They were previously discoverable only by reading source. Everything here is checked by a test (`test/portable/awos-pkg4-docs.test.mjs`) against the shipped code, so a drift in an enum or key list fails the suite. Examples use fictional ids.

## 1. Authorization (router input and Owner record)

- `valid_until_utc` is **mandatory**: a strict UTC timestamp that is a real calendar instant.
- **Timestamp syntax differs by tool.** The **router** accepts `YYYY-MM-DDTHH:MM:SSZ` or the same with exactly three fractional digits (`.mmm`); a one- or two-digit fraction is `INVALID_INPUT` there. The **ledger and the flow tools** accept zero to three fractional digits (`.5` and `.50` are valid for them). Each source is judged with its own syntax, including at delivery. Whole seconds, or exactly three fractional digits, are valid everywhere; use one of those.
- Missing, `null`, empty, non-string, malformed or non-existent dates (for example `2026-02-30T00:00:00Z`) are refused (`INVALID_INPUT`).
- The limit is exclusive: at exactly `valid_until_utc` the authorization is already expired (`AUTH_EXPIRED`).
- A ledger task record carries `authorization_valid_until_utc` with the ledger's syntax. A record without it stays readable (read-only) but `check-dispatch` and `deliver` refuse it with `AUTH_INVALID`. An old record never confers execution permission.
- Other required router authorization fields: `providers` (string array), `models` (string array), `runtime_modes` (non-empty subset of `approval-required`, `auto-accept-edits`), `max_concurrency` (integer >= 1). `max_effort` is optional; if present it must be valid.

## 2. Judgement / router request enums

| field | allowed values |
|---|---|
| `difficulty` | `routine`, `moderate`, `complex`, `hard` (`low` is rejected) |
| `risk` | `low`, `medium`, `high` |
| `size` | `small`, `medium`, `large` |
| `dependencies` | `none`, `some`, `many` |
| `acceptance` | `mechanical`, `tests`, `judgment` |
| `needs_write` | boolean |

A router request also needs a `task_id` of the form `AWOS-...`. Optional: `require_fallback` (default true), `prefer_model`, `prefer_newest`.

## 3. Router fallback (`NO_FALLBACK`)

By default the router refuses (`NO_FALLBACK`, exit 3) unless it can name a **fallback candidate that is present in the catalog** and eligible for the task. A catalog with one eligible model therefore cannot route. Either add a second eligible catalog entry (it may have no run history; it is then reported as first use) or set `require_fallback: false` in the request. With `require_fallback: false` and no fallback, routing succeeds with the warning `NO_FALLBACK` and `fallback: null`. Do not invent a fallback outside the catalog.

## 4. Acceptance basis (input to `createBasis`)

Key **order is strict**; the input object must have exactly these keys in this order:

```
task_id, kind, created_utc, spec_path, spec_sha256, items, uses_worker_helpers
```

- `kind` is `CODE_HIDDEN_TESTS` or `CHECKLIST`.
- `items` is 1 to 30 objects, each exactly `{ path, sha256 }` in that order.
- `spec_sha256` must equal the **order hash**, which is the task record's `payload_sha256` (the sha256 of the order text). The consistency check `BASIS_SPEC_HASH_MISMATCH` refuses a mismatch.
- The stored record has keys `schema, task_id, kind, created_utc, expectations_derived_from, spec, uses_worker_helpers, items, corrections`; `spec` is `{ path, sha256 }`.

## 5. Parent authorization record (flow consistency input)

Exactly these keys: `authorization_id`, `children`, `dispatch_accounting`.

- `children`: a plain object mapping each child `task_id` to its child `authorization_id` (a string). The task being checked must be listed with the same id the child record carries.
- `dispatch_accounting`: exactly `authorized_objectives`, `authorized_dispatch_attempts`, `actual_dispatch_attempts` (non-negative integers). The check `DISPATCH_ATTEMPTS_EXCEEDED` refuses when `actual_dispatch_attempts + 1 > authorized_dispatch_attempts` or `authorized_objectives < 1`.
- An old-format parent without `dispatch_accounting` is incompatible input (exit 2).

Child record keys (exactly): `task_id`, `authorization_id`, `parent_authorization_id`, `scope`. `scope` has exactly these keys: `model`, `reasoning_effort`, `runtime_mode`, `soft_timeout_minutes`, `project_dir`, `work_read_scope`, `write_paths`, `read_allowlist`. The consistency input also carries `task_record` (`task_id`, `target {model, reasoning_effort}`, `runtime_mode`, `allowed_paths`, `soft_timeout_minutes`, `payload_sha256`) and `basis` (`{ spec_sha256 }` or `null`).

## 6. Order text lines the checks look for

The order is plain text. These exact line shapes are matched:

- the **header**: exactly one line that starts at column 0 with `Task id: `, shaped `Task id: <task_id> (attempt <N>). Own authorization id: <child authorization id>, ... parent authorization <parent authorization id> ...`. It may be preceded only by blank lines and at most one Markdown title line (`# ...`). The task id, the attempt number (a positive integer without leading zeros or extra characters) and the authorization id are taken from that one line, and `parent authorization <id>` must appear on it with the parent's EXACT id (the whitespace-delimited token after the phrase, minus one trailing `.`, `,` or `;`; a longer id that merely starts with the parent id is refused). Zero or several `Task id: ` lines, text before the header, a malformed attempt label, or a quoted copy of the text later in the file never satisfy the check (`ORDER_HEADER_MISMATCH`). The package never searches the rest of the file for the header
- the **first** line starting `Worker: ` contains `<model>, reasoning <effort>, runtimeMode <mode>` (must equal the task record and the authorization scope)
- contains `Soft time limit: <N> minutes`
- a line starting `You may read, read-only: ` whose remainder equals the single `work_read_scope` entry
- a heading line starting `## 1. Allowed writes` followed by bullet lines `- <path>`; the listed paths must equal the task record's `allowed_paths` and the authorization's `write_paths` as sets
- a line `Issued by <...> for the project <project directory>` where the directory equals the authorization `project_dir` (a trailing period is allowed)
- paths under `state/communication/` or `.awos-pilot/` that appear after the `## 1.` heading and outside the read and write scope are refused (`ORDER_PATH_OUTSIDE_SCOPE`), except in sentences with a prohibition (`do not`, `never`, `must not`)

## 7. Ledger deliver

`ledger deliver` needs `--task`, `--expected-version`, `--preflight <absolute path>`, `--router-authorization-file <absolute path>` and `--observed-runtime-mode`; `--attempt N` selects the attempt (default 1). It accepts no `--now`: it uses the system clock (see `DISPATCH_GUIDE.md` section 2.1). The preflight record may be **at most 1800 seconds** old (exactly 1800 s is accepted).

### 7.1 Preflight record (`flow preflight` output, field `record`)

| Field | Meaning |
|---|---|
| `schema` | `awos-preflight-run-v2` (a record without the three binding fields is `awos-preflight-run-v1` and is refused by `deliver`) |
| `check_set_version`, `task_id`, `attempt`, `as_of_utc`, `ledger_version`, `task_spec_sha256`, `payload_sha256`, `result` | as before; `attempt` is the attempt the record was taken for |
| `router_authorization_sha256` | SHA-256 of the router authorization file bytes, as read by the preflight |
| `child_authorization_sha256` | SHA-256 of the task's child authorization file (`authorization.json`, or `authorization.attempt-N.json`) |
| `effective_valid_until_utc` | the earlier of the router authorization's `valid_until_utc` and the ledger record's `authorization_valid_until_utc` |

Each authorization file is read once as raw bytes and parsed, validated and hashed from that one copy. `deliver` recomputes all three from the files and the ledger record as they are at delivery time; any difference is `PREFLIGHT_INVALID` (`ROUTER_AUTHORIZATION_CHANGED`, `CHILD_AUTHORIZATION_CHANGED`, `EFFECTIVE_EXPIRY_CHANGED`), and an effective limit that has passed is `AUTH_EXPIRED` (before any reservation). Per-attempt file names are listed in `DISPATCH_GUIDE.md` section 2.5. A child authorization for attempt N > 1 must contain `"attempt": N` (for attempt 1 the field is optional but must equal 1 if present), and the order text must contain exactly `Task id: <ID> (attempt N)`.

