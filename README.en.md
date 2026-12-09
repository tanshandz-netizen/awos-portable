# AWOS Portable

**AI Workflow OS gives a team of AI agents a shared process for planning, delivery, and acceptance.**

Muse supervises progress, ChatGPT develops the strategy, Claude leads Codex in T3 Code, and DeepSeek helps with selected tasks. AWOS keeps the task scope, dispatch history, Worker reports, and acceptance decisions in the project so the team can pick up work, limit rework, and hand it over.

**[Download v2.3.0](https://github.com/tanshandz-netizen/awos-portable/releases/tag/v2.3.0)** · [Workflow](#the-workflow) · [Two-Worker demo](#two-worker-demo) · [Quick start](#quick-start) · [简体中文](README.md)

---

## Why AWOS

T3 Code can start agents, assign workspaces, and show results. AWOS adds a **project-level process** for recording who approved the work, what each Worker may change, how deliverables are evaluated, and which part needs rework if a check fails. This is especially useful for projects that go through several iterations, change hands between conversations, or need a record of why a delivery was accepted.

| Common problem | How the AWOS workflow handles it |
| --- | --- |
| Implementation and testing wait on each other | Agree on the interface first. Assign independent tasks in parallel and schedule dependent work in a later batch |
| Agents interpret requirements differently or overwrite changes | Set a shared interface, read and write scopes, and deliverables in each task order. The Lead brings the work together |
| A Worker passes its own tests, but the program fails in actual use | The testing Worker checks the interface, and the Lead independently runs the program and tests |
| One defect forces the whole task to be redone | Evaluate deliveries separately, retain the ones that pass, and send only the defective work back |
| A new conversation starts with only a summary | Retrieve authorization, dispatch state, Worker reports, and verdicts from the project ledger |

For a small one-off change, T3's built-in delegation may be enough. Parallel work saves time when deliverables can proceed independently. Overall time still depends on task dependencies and coordination overhead.

## The workflow

```mermaid
flowchart TD
    O["Owner · Sets the goal"]
    M["Muse · Supervises progress and handoffs"]
    G["ChatGPT · Proposes strategy and acceptance criteria"]
    A["Owner · Approves the plan and scope"]
    L["Claude · Plans and dispatches"]
    C["Codex · Implements and tests"]
    D["DeepSeek · Handles selected auxiliary tasks"]
    V["Claude · Integrates and verifies independently"]
    R["Muse · Reports results and open decisions"]
    X["AWOS · Task orders, preflight, ledger, and acceptance"]

    O --> M --> G --> A
    A -->|Muse hands off the approved scope| L
    L --> C --> V
    L -.->|Authorized text-only work| D
    D -.->|Candidate cases or analysis| V
    V -->|Acceptance, rework, or blocker| R
    X -.-> L
    X -.-> V

    classDef decision fill:#e0f2fe,color:#0c4a6e,stroke:#7dd3fc;
    classDef delivery fill:#dcfce7,color:#14532d,stroke:#86efac;
    classDef records fill:#ede9fe,color:#4c1d95,stroke:#c4b5fd;
    class O,M,G,A,R decision;
    class L,C,D,V delivery;
    class X records;
```

| Role | What they do | What they hand off |
| --- | --- | --- |
| **Owner** | Confirms goals, scope, budget, and material changes | Authorized scope, limits, and acceptance goals |
| **Muse · Supervision** | Tracks milestones, progress, and blockers, coordinates phase starts, and hands approved work to Claude | Decision context for ChatGPT, a scoped brief for Claude, and results for the Owner |
| **ChatGPT · Strategy** | Clarifies requirements, compares options, and proposes priorities, risks, and acceptance criteria | A plan for the Owner's approval. Muse can bring independent advice from an external advisor into this step |
| **Claude · Development Lead** | Verifies authorization in T3 Code, plans tasks, delegates to Workers, integrates changes, and verifies the result | Task orders, acceptance evidence, and rework decisions |
| **Codex · Development execution** | Implements, tests, and fixes work within each task's scope. Separate deliverables can go to different Workers once the interface is agreed | File changes, checks run, and delivery reports |
| **DeepSeek · Auxiliary execution** | Handles approved text-only work as needed, such as proposing edge cases from synthetic requirements | Candidate results for Claude to verify independently |

### What AWOS does

1. **Planning and authorization checks.** The Lead turns the approved plan into task orders that define dependencies, read and write scopes, and acceptance criteria. AWOS provides planning, model routing, and dispatch checks to help the Lead choose an execution path within the approved scope and host capabilities.
2. **Dispatch and tracking.** The Lead starts Workers through T3 Code. AWOS records the reserved attempt before dispatch, then ties the host dispatch record, delivery status, and Worker report to the local ledger. When the dispatch outcome is unclear, the Lead checks the host records before deciding what to do next.
3. **Acceptance and rework.** The Lead verifies the scope of the changes and runs the actual program and tests. Each result is recorded as accepted, rejected, or pending reconciliation. Rework gets a separate attempt record that preserves the original report and failure evidence.
4. **Supervision and handoff.** Muse can use the Lead's report to track outcomes and open decisions. A new Lead can use the handover template and ledger to resume the work and verify whether authorization still applies.

AWOS Portable 2.3.0 installs task tools, templates, and a ledger in the project. T3 Code or an approved channel runs the models. Muse and ChatGPT can hand off information through their own conversations. See the [dispatch guide](docs/DISPATCH_GUIDE.md), [record formats](docs/FORMATS.md), and [host boundary](docs/HOST_BOUNDARY.md).

## Two-Worker demo

**Goal: add a `count` command to a to-do CLI.** Given three items, the command should exit with code `0` and write the bytes `33 0A` to stdout, representing the digit `3` followed by a newline. The task and results are synthetic. The newline defect is based on an issue found during a project pilot.

| Stage | What the team does | Result |
| --- | --- | --- |
| **Agree on the plan** | Muse summarizes the goal. ChatGPT proposes separate checks for the count, exit code, and line ending. The Owner approves the scope | Everyone uses the same interface contract |
| **Work in parallel** | Claude assigns Codex A the CLI and its unit tests. Codex B writes separate process-level tests. Each Worker edits different files | B can write the tests before the implementation is ready |
| **Reject the first delivery** | A's counting tests pass. Claude integrates B's test and runs the actual CLI | Expected `33 0A`, got `33 5C 6E`: a literal `\n`. A's delivery is **REJECTED** |
| **Send back the affected task** | After confirming authorization, Claude sends only the output fix back to A. B's test and the original acceptance criteria carry forward | Rework stays narrow and the first failure remains on record |
| **Rerun and accept** | Claude reruns the actual CLI, integration tests, and regression tests | Exit code is still `0` and stdout is `33 0A`. The second attempt is **ACCEPTED**, and Muse reports the outcome |

Testing starts early, an independent check catches a gap in the unit tests, and only the implementation needs rework. DeepSeek can suggest additional cases such as empty or malformed input, which the Lead can verify and consider for acceptance.

## Quick start

Use **Node.js 24+** and a POSIX shell. Download and unpack the [v2.3.0 release ZIP](https://github.com/tanshandz-netizen/awos-portable/releases/tag/v2.3.0). Keep the package directory together and select an existing real directory for your project.

```bash
AWOS_PACKAGE="/path/to/AWOS-v2.3.0-portable"
AWOS_PROJECT="/path/to/your-project"

node "$AWOS_PACKAGE/cli/awos.mjs" init "$AWOS_PROJECT" --host t3
node "$AWOS_PACKAGE/cli/awos.mjs" doctor --project-root "$AWOS_PROJECT"
node "$AWOS_PACKAGE/cli/awos.mjs" status --project-root "$AWOS_PROJECT"
```

- **Try the workflow first.** Initialize a temporary project with `--host manual` and follow the [quickstart example](docs/QUICKSTART.md) to try routing, planning, and creating a ledger entry. In manual mode, the operator assigns tasks and records Worker reports.
- **Use it in T3.** Open the same project in T3 and ask the Claude Lead to read `.awos/skills/awos-routing/SKILL.md`. Have it check the example configuration against actual host models and permissions. Give the Lead the goal, file scope, and authorization deadline, then follow the [dispatch guide](docs/DISPATCH_GUIDE.md) for the first delivery.
- **Review task status.** Run `node .awos/kit/cli/awos.mjs status` from the project root. If the project has an earlier AWOS installation, see the [upgrade guide](docs/UPGRADE.md).

## Verification and project resources

The 2.3.0 release record reports **1,543 of 1,543** portable-package tests passing and a same-project T3 pilot that included dispatch, rejection, and rework. The tested host was **T3 Code 0.1.12 on macOS**. Installation on another device and using Codex and DeepSeek in the same portable workflow remain unverified. The Lead applies the preflight and ledger checks. The host controls filesystem isolation and process permissions.

| Topic | Read first |
| --- | --- |
| Installation, version, and recovery | [Installation](docs/INSTALL.md) · [Release notes](docs/RELEASE_NOTES.md) · [Uninstall and recovery](docs/UNINSTALL.md) |
| Everyday dispatch and handover | [Dispatch guide](docs/DISPATCH_GUIDE.md) · [Routing Skill](skills/awos-routing/SKILL.md) · [Task order template](templates/TASK_ORDER_TEMPLATE.md) · [Handover template](templates/HANDOVER_RECORD_TEMPLATE.md) |
| Examples, interfaces, and boundaries | [Synthetic example](examples/synthetic-project/README.md) · [Record formats](docs/FORMATS.md) · [Known limits](docs/KNOWN_LIMITS.md) |

Author: Zhoujun Ju · [MIT License](LICENSE)
