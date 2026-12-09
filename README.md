# AWOS Portable

**AI Workflow OS：让多个 AI Agent 围绕同一个目标分工、交付和验收。**

Muse 监督进度，ChatGPT 拟定策略，Claude 带领 Codex 在 T3 Code 中执行，DeepSeek 按需提供辅助结果。AWOS 把任务范围、派发、回执和验收留在项目里，方便继续开发、限定退修和交接。

**[下载 v2.3.0](https://github.com/tanshandz-netizen/awos-portable/releases/tag/v2.3.0)** · [完整协作流程](#完整协作流程) · [双 Worker 演示](#双-worker-演示) · [快速开始](#快速开始) · [English](README.en.md)

---

## 为什么需要 AWOS

T3 Code 可以直接启动 Agent、分配执行环境和查看运行结果。AWOS 在这个执行能力上加了一套**项目级工作流程**：谁批准了什么、不同 Worker 改哪些文件、按什么标准验收、失败后重做哪一部分。最适合多次迭代、需要换对话接手，或需要保留验收依据的项目。

| 开发中的问题 | AWOS 工作流怎么处理 |
| --- | --- |
| 实现和测试排队等前一项完成 | 提前定接口，把相互独立的任务并行派发，把依赖上游产物的任务放到下一批 |
| 多个 Agent 对需求理解不同，或改动互相覆盖 | 任务单写明共享接口、可读写范围和交付件，Lead 负责集成 |
| Worker 自测通过，真实运行出错 | 测试 Worker 按接口设计检查，Lead 独立运行实际程序和测试 |
| 一处缺陷导致整个工作重来 | 按任务验收，保留合格的交付，只给有缺陷的部分安排退修 |
| 换对话后只剩一段摘要 | 从本地台账找回授权、派发状态、回执和验收记录 |

一次性小修可以直接用 T3。当任务能拆成互不阻塞的交付件时，并行才可能省时间。AWOS 提供更明确的分工和验收记录，整体耗时仍取决于依赖和协调成本。

## 完整协作流程

```mermaid
flowchart TD
    O["Owner · 提出目标"]
    M["Muse · 监督进度与协调"]
    G["ChatGPT · 拟定策略和验收建议"]
    A["Owner · 确认方案与授权"]
    L["Claude · 拆任务与派发"]
    C["Codex · 实现与测试"]
    D["DeepSeek · 按需辅助执行"]
    V["Claude · 集成与独立验收"]
    R["Muse · 汇报结果与待决事项"]
    X["AWOS · 任务单、预检、台账、验收"]

    O --> M --> G --> A
    A -->|Muse 交接已授权的范围| L
    L --> C --> V
    L -.->|经授权的纯文本任务| D
    D -.->|候选用例或分析| V
    V -->|通过、退修或阻塞| R
    X -.-> L
    X -.-> V

    classDef decision fill:#e0f2fe,color:#0c4a6e,stroke:#7dd3fc;
    classDef delivery fill:#dcfce7,color:#14532d,stroke:#86efac;
    classDef records fill:#ede9fe,color:#4c1d95,stroke:#c4b5fd;
    class O,M,G,A,R decision;
    class L,C,D,V delivery;
    class X records;
```

| 角色 | 做什么 | 交付或移交什么 |
| --- | --- | --- |
| **Owner** | 确认目标、范围、预算和重要变更 | 授权范围、限制和验收目标 |
| **Muse · 监督** | 跟踪计划、进度和阻塞，协调阶段启动，把批准的任务交给 Claude | 给 ChatGPT 的决策材料、给 Claude 的任务摘要、给 Owner 的进度和验收结论 |
| **ChatGPT · 策略大脑** | 整理需求，比较方案，提出优先级、风险和验收思路 | 供 Owner 确认的方案。外部顾问的独立意见也可由 Muse 带入这一步 |
| **Claude · 执行 Lead** | 在 T3 Code 里核对授权、拆分任务、派发 Worker、集成和独立验收 | 任务单、验收证据和退修决定 |
| **Codex · 开发执行** | 按任务单开发、测试和修复。接口明确时可派不同 Worker 分头完成 | 文件改动、实际检查结果和回执 |
| **DeepSeek · 辅助执行** | 按需处理经批准的纯文本任务，如根据合成需求补边界用例 | 由 Claude 独立核对的候选结果 |

### AWOS 在其中做什么

1. **计划和授权核对。** Lead 将已批准的方案写成任务单，明确依赖、读写范围和验收依据。AWOS 提供规划、模型路由和派发预检，帮助 Lead 按授权和宿主能力选择执行方式。
2. **派发和记录。** Lead 通过 T3 Code 启动 Worker。AWOS 在派发前登记尝试，并把实际派发、Worker 回执和交付状态写入本地台账。出现派发不明时，Lead 先核对宿主记录再决定后续动作。
3. **验收和退修。** Lead 核对改动范围，运行真实程序和测试，记录通过、拒收或待对账的结论。退修按新的尝试记录，保留原回执和失败证据。
4. **监督和交接。** Muse 可以根据 Lead 的回执追踪结果和待决事项。换新的 Lead 对话时，可用交接模板和台账恢复上下文，并核对授权是否仍适用。

AWOS Portable 2.3.0 把任务工具、模板和台账安装进项目。模型执行由 T3 Code 或经批准的渠道承担。Muse 和 ChatGPT 可通过各自的对话交接信息。详见[派发指南](docs/DISPATCH_GUIDE.md)、[记录格式](docs/FORMATS.md)和[宿主边界](docs/HOST_BOUNDARY.md)。

## 双 Worker 演示

**目标：给待办 CLI 加一个 `count` 命令。** 给定三条待办事项，退出码应为 `0`，标准输出应为字节 `33 0A`，也就是字符 `3` 后跟一个换行。这个例子使用合成任务和结果，换行问题来自项目试点遇到过的一类缺陷。

| 阶段 | 谁在做什么 | 得到什么结果 |
| --- | --- | --- |
| **定方案** | Muse 整理目标。ChatGPT 建议把计数、退出码和行尾分别验收。Owner 批准范围 | 所有人使用同一份接口约定 |
| **并行执行** | Claude 派 Codex A 改 CLI 和单元测试，派 Codex B 写独立进程测试。两人修改不同文件 | B 可以在实现完成前按接口开始写测试 |
| **首轮拒收** | A 的计数自测通过。Claude 集成 B 的测试并运行实际命令 | 期望 `33 0A`，实际是 `33 5C 6E`，即输出了字面量 `\n`。A 的交付记为 **REJECTED** |
| **限定退修** | Claude 在确认退修授权后只派 A 修正行尾，保留 B 的测试和原验收标准 | 变更范围小，首轮失败证据还在 |
| **复验通过** | Claude 复跑实际命令、集成测试和回归测试 | 退出码仍为 `0`，stdout 为 `33 0A`。第二轮记为 **ACCEPTED**，Muse 汇报结论 |

这个例子里的协同收益可以具体看见：测试提前开工，独立检查发现自测遗漏，且只有实现需要返工。DeepSeek 可以补充空输入或格式异常等候选用例，由 Lead 决定哪些纳入验收。

## 快速开始

需要 **Node.js 24+** 和 POSIX shell。下载并解压 [v2.3.0 安装包](https://github.com/tanshandz-netizen/awos-portable/releases/tag/v2.3.0)，保留完整目录。选择一个已存在的真实目录作为目标项目。

```bash
AWOS_PACKAGE="/path/to/AWOS-v2.3.0-portable"
AWOS_PROJECT="/path/to/your-project"

node "$AWOS_PACKAGE/cli/awos.mjs" init "$AWOS_PROJECT" --host t3
node "$AWOS_PACKAGE/cli/awos.mjs" doctor --project-root "$AWOS_PROJECT"
node "$AWOS_PACKAGE/cli/awos.mjs" status --project-root "$AWOS_PROJECT"
```

- **先体验、再派工。** 用 `--host manual` 初始化一个临时项目，按[快速入门](docs/QUICKSTART.md)走完路由、规划和本地建账。手动模式由操作人负责派工和录入回执。
- **用 T3 做真实项目。** 在 T3 打开同一个项目，让 Claude Lead 读取 `.awos/skills/awos-routing/SKILL.md`，用实际宿主模型和权限核对示例配置。给它本轮目标、可修改文件和授权截止时间，再按[派发指南](docs/DISPATCH_GUIDE.md)走完一次交付。
- **查任务状态。** 在项目根目录运行 `node .awos/kit/cli/awos.mjs status`。如果项目已经装过旧包，先看[升级说明](docs/UPGRADE.md)。

## 验证范围与项目资料

2.3.0 发布记录包含 **1,543 / 1,543** 项便携包测试通过及同项目 T3 派发、拒收和退修试点。实测宿主为 **macOS 上的 T3 Code 0.1.12**。跨设备安装、同一个便携工作流里的 Codex 与 DeepSeek 联合运行待验证。任务预检和台账检查由 Lead 执行，文件隔离和进程权限由宿主负责。

| 想了解什么 | 从这里开始 |
| --- | --- |
| 安装、版本与恢复 | [安装](docs/INSTALL.md) · [发布说明](docs/RELEASE_NOTES.md) · [卸载与恢复](docs/UNINSTALL.md) |
| 日常派发与交接 | [派发指南](docs/DISPATCH_GUIDE.md) · [Routing Skill](skills/awos-routing/SKILL.md) · [任务单模板](templates/TASK_ORDER_TEMPLATE.md) · [交接模板](templates/HANDOVER_RECORD_TEMPLATE.md) |
| 示例、接口与边界 | [合成示例](examples/synthetic-project/README.md) · [记录格式](docs/FORMATS.md) · [已知限制](docs/KNOWN_LIMITS.md) |

作者：Zhoujun Ju · [MIT 许可证](LICENSE)
