# Lead handover record: <TASK_OR_STAGE_ID>

A record, not a module. Fill it in when one Lead hands a stage to another so the new Lead can reuse prepared artefacts instead of rebuilding everything. Nothing here grants authority: the new Lead still needs its own Owner authorization record.

## 1. Identity (do not copy forward)
- Outgoing Lead thread: <OLD_LEAD_THREAD_ID>; incoming Lead thread: <NEW_LEAD_THREAD_ID> (verify through the host thread list, never from this file)
- Host project and path now: <PROJECT_ID> / <PROJECT_ROOT>
- Why the handover happened: <REASON>
- Owner authorization in force for the incoming Lead: <AUTHORIZATION_ID, valid_until_utc> (the old Lead's authorization is not transferred or extended)

## 2. State at handover
- Dispatches used / allowed: <USED>/<ALLOWED>; ledger records and their status: <TASK_ID: STATUS, VERSION>
- Anything uncertain: <LIST, or none>. Do not re-dispatch an uncertain record; reconcile it first.

## 3. Reusable as is (path and sha256)
Artefacts that contain no Lead thread id or project path and whose hashes are unchanged:
| artefact | path | sha256 |
|---|---|---|
| task specification | <PATH> | <SHA256> |
| hidden tests / reference (Lead-private) | <PATH> | <SHA256> |
| acceptance basis inputs | <PATH> | <SHA256> |
| catalog / providers (check the dates) | <PATH> | <SHA256> |

## 4. Must be rebuilt by the incoming Lead (they embed identity or paths)
- [ ] Owner authorization record for the new Lead (own id, own `valid_until_utc`)
- [ ] Parent and child authorization records (ids, thread, project path)
- [ ] Task order text (`Issued by ... for the project <PROJECT_ROOT>`, authorization ids)
- [ ] Ledger task record (authorization id and `authorization_valid_until_utc`)
- [ ] Router run and preflight record (preflight expires after 1800 s)
- [ ] Permission check: read `runtimeMode` from the host and record it

## 5. Open points and next step
- Open questions for the Owner: <LIST>
- Next step for the incoming Lead: <STEP>
