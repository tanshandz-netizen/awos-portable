# Core and host boundary

Core consists of pure functions and a file ledger for routing, planning, deduplication/quota records, acceptance checks, failure/fallback classification, and evidence/receipt classification. Host Execution dispatches and observes a Worker; this is outside Core.

The interface has three contracts: (1) capability catalog JSON; (2) dispatch request/receipt, with `{provider, model, reasoningEffort, runtimeMode}` out and `{status, summary, executedModel, host ids}` in; (3) provenance rows.

`host-profile.json` maps host field names through `provenance.field_map`, defines `expected_relationship` and `expected_created_by`, and lists `runtime_modes.worker_allowed` plus `runtime_modes.forbidden_for_workers`.

The manual profile guarantees a documented degraded workflow: no host events, human or other tool dispatch, JSON-entered receipts, and provenance `UNAVAILABLE`. It does not fabricate events, prove execution, or establish exactly-once delivery.

To add a host, write a profile, then independently verify provenance and receipt behavior with your own tests. A profile alone does not make a host supported.
