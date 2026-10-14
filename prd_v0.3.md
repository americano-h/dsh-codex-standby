# 持久 Codex 子 agent 产品需求文档

| 项目 | 内容 |
| --- | --- |
| 文档版本 | v0.3 |
| 状态 | 待实现的产品基线 |
| 日期 | 2026-10-11 |
| 目标产品 | DeepSeek Harness Desktop 0.2.0-rc.2 |
| 技术规范 | [spec.md](spec.md) |
| 上一版本 | [archive/prd_v0.2.md](archive/prd_v0.2.md) |
| 插件名 | `dsh-codex-standby`，独立于官方一次性插件；v0.1–v0.2 及本版早期使用的工作名为 `dsh-subagent-codex-persistent` |
| 对齐的官方接口基线 | `@deepseek-ai/dsh-subagent@0.2.0-rc.2`、`@deepseek-ai/dsh-subagent-codex@0.2.0-rc.2` |

## 1. 产品目标

让用户在 DeepSeek Harness Desktop 中拥有可持续协作的 Codex standby：首次委派后保留身份和上下文，能够追问、追加任务、查看实时进度、中断当前工作，并在重启 Desktop 后继续同一段 Codex 会话。

本文把被委派并保持待命的 Codex 称为“Codex standby”，简称 standby；一个 standby 对应一个稳定身份和一个持久 Codex thread。

“长期存在”指身份、历史和可续接关系持久保存。空闲时可以释放 Codex 进程；再次协作时恢复原线程。它不意味着进程永久运行，也不意味着退出 Desktop 后仍会继续计算。

> - DSH 主 agent 负责统筹，Codex 使用自己的 harness 完成子任务。
> - 每个 Codex standby 拥有稳定的插件身份，并绑定一个持久 Codex thread。
> - 用户可以直接与 Codex standby 交流，也可以让 DSH 主 agent 继续委派。
> - 发送成功、执行完成、任务验收通过是三个不同的状态。
> - standby 按官方 subagent 词汇表达排队、注入、中断和归属，但不伪装成 DSH 原生 continuable 子 agent。

## 2. 官方接口基线与已确认事实

本产品以实际 Desktop `0.2.0-rc.2`、官方发布标签 `dsh-v0.2.0-rc.2` 和同版本 npm 包为基线。本地其他版本源码和上游 `master` 不作为该版本运行行为的依据。本节区分“官方已有能力”与“新产品要求”，第 13 节给出证据。

### 2.1 官方 Codex 能力

| 已有能力 | 该版本事实 | 对本产品的影响 |
| --- | --- | --- |
| 官方 Codex 插件 | 以一次性 `SubagentProvider` 接入真实 Codex App Server；每次委派新建临时线程、只执行一个 turn | 协议方向可延续，但持久 thread 和后续 turn 必须另行实现 |
| 官方权限模式 | `never`、`approve-for-me`、`dangerously-bypass-approvals-and-sandbox` 三档非交互模式；已知审批请求被拒绝，未知 server request 失败关闭 | 人工审批是新产品能力，不能声称沿用官方插件行为 |
| 官方结果返回 | 父会话只得到最终文本或安全诊断；commentary、reasoning、工具活动、原始 stderr 和 diff 不进入父会话 | 实时进度、审批交互和历史界面均需新增 |
| 官方运行载荷 | 依赖 `@openai/codex@0.153.4`；由 Profile bundle patch 注册休眠 provider，工具由 Agent Preset 行单独授予 | 安装方式和工具暴露方式须按该版本验证 |
| 官方工具命名 | 委派工具名由配置行 `toolName` 决定；全局控制工具固定为 `send_message`、`interrupt_agent`、`list_agents` | 本插件使用独立工具族即可，不存在必须避让的硬冲突 |

### 2.2 官方 subagent 接口能力

| 已有能力 | 该版本事实 | 对本产品的影响 |
| --- | --- | --- |
| 原生 continuable 子 agent | `ctx.subagents.startContinuable()` 建立持久子会话，由 continuation manager 组合 DSH Agent，负责冷恢复、归属与释放 | 持久会话、冷恢复和父子消息语义已有权威实现可对齐 |
| Provider 契约 | `ctx.subagents.registerProvider()` 注册命名 provider；`prepareContinuable?` 只贡献 seed 数据，不接管子 agent 生命周期 | 外部 Codex 进程不能通过该方法托管；standby 须自建 supervisor |
| 外部进程 provider 工具面 | 提供 `NO_START_CAPABILITIES`、`resolveChildCwd`、`settleRunResult`、`subprocessRunHandle` 和 `JsonRpcLineTransport` | 只复用 `resolveChildCwd` 与 `JsonRpcLineTransport`。其余三项服务于“一次运行、一个结果、用完即释放”的一次性 run，standby 是多 turn 持久实体，不采用 |
| 原生消息控制 | `send_message`、`interrupt_agent`、`list_agents` 只作用于 continuable DSH 子 agent；`list_agents` 明确过滤一次性子 agent | standby 不能复用原生控制工具；须提供语义一致的专用工具 |
| 子 agent 注册表 | provider 注册是 effect 作用域；一次性 run 没有 steer 和恢复，且只能由父 agent 发起 | 本插件不注册 provider：用户在面板直接追问没有父 agent，走不通该路径 |
| 托管子进程 | `ctx.subprocess.spawn()` 提供托管进程范围、凭证清洗环境、`terminate()` 与 `waitForExit()` | 进程管理与清理应复用该 seam，而不是自行按进程名终止 |
| 宿主生命周期 | 归档前询问 `workspace/session-activity`，任何非空回答都会拒绝默认归档；`workspace/session-stop` 只在调用方带 `stopActivity` 归档时派发；归档集合可从 `ctx.workspaceRegistry.archivedSessionIds` 读取 | 本插件不回答 activity，使 standby 不阻止归档；监听 stop，并自行核对归档集合来覆盖默认归档路径 |
| 模型工具注册 | `defineTool` 经 `ctx.tools.register()` 注册，作用域内名称唯一，工具策略链统一执行 | 工具注册、策略和展示可直接复用 |
| 用户审批 seam | `approval/request` 是 DSH 工具审批的应答链：要求发起会话处于未结束的轮次内，结果只有 `allowed-once`/`rejected`/`cancelled`/`unavailable`，应答者可以是机器，问答写入发起会话日志 | 不适用于 standby 审批：standby 在父 agent 本轮结束后仍会运行，且需要保留 Codex 给出的全部决定选项和真人作答 |

### 2.3 官方客户端接口能力

| 已有能力 | 该版本事实 | 对本产品的影响 |
| --- | --- | --- |
| 客户端插件挂载 | 声明 `dsh.client` 并提供 `exports["./client"]` 的 loader factory；可注册 `main` 面板、`sidebar.right.pane.tab` 等 slot | standby 面板有受支持的挂载方式，无需重写聊天渲染器 |
| 原生 subagent UI | 官方面板注册目录、对话与 composer 座位，但其组件不对外导出，且规范禁止跨插件运行时导入 | standby 面板必须自建，不能复用官方组件 |
| 宿主—客户端调用 | `TypertRemoteService` + `@Remote` 生成类型化命名空间，客户端经 `ctx.remote.<namespace>` 调用；`@Remote({ mode: 'stream' })` 提供宿主到客户端的流，`ctx.remote.$stream` 负责断线重开 | 面板与宿主之间使用官方鉴权通道；实时事件走流式 Remote，由本插件维护续接游标（已由最小实验初步证实，见第 13 节） |
| 转发事件 | `ctx.remote.$on` 的合法键是应用编译期固定的白名单，普通通知断线后不回放 | 插件事件无法经该通道到达面板，不采用 |
| 客户端会话 | 客户端可用 `ctx.sessions`、`ctx.remote`、`ctx.connection`、`ctx.jobs` | 列表、通知和重连有标准接入点；standby 审批走本插件自己的通道（见 R08） |
| 原生 UI 范围 | 原生 subagent 对话视图面向 DSH 会话；本插件 standby 不是 DSH 会话 | v0.1 不能宣称 standby 出现在原生 subagent 卡片中 |

### 2.4 关键边界结论

官方 `SubagentProvider.prepareContinuable` 只贡献“是否用父历史播种”，continuation manager 自己组合子 agent、持有 `AgentHandle`、负责冷恢复与释放；`ctx.agents` 只有一个由 agent loop 持有的工厂槽，第三方无法注册自定义 agent provider。因此 `0.2.0-rc.2` 不存在“让外部 Codex 进程成为原生 continuable 子 agent”的公开接口。

本产品的结论是：

> - standby 由插件自有 supervisor 管理，与原生 continuable 子 agent 是两种执行实体。
> - standby 的排队、注入、中断和归属在语义上对齐官方契约，实现上独立。
> - 语义相符的官方 seam 一律复用，不自建第二套协议或进程层。
> - 一次性 run 契约、DSH 工具审批通道和转发事件白名单与 standby 的语义不符，明确不采用。
> - 原生整合列为 P1，且以未来上游公开生命周期契约为前提。

本文后续标有需求编号的内容均为新产品要求，不表示官方已经提供。

## 3. v0.3 产品形态与范围

v0.3 采用独立可安装插件 `dsh-codex-standby`，包含宿主服务、模型可调用的专用委派工具和 Desktop 内的 Codex standby 面板。官方 `subagent_codex` 继续保持原有行为，用户可同时安装两者。

新插件使用 `codex_standby_*` 工具族，工具名前缀可按 Agent Preset 行配置，避免与官方 `subagent_codex`、`send_message`、`list_agents` 等名称冲突。v0.3 不宣称其 standby 已成为 DSH 原生 continuable 子 agent；后续原生整合必须另行验证接口适配。

| 优先级 | 纳入内容 |
| --- | --- |
| P0，v0.3 必须交付 | 创建 standby、持久会话、多轮追问、排队追加、运行中补充、实时事件、中断、恢复、直接用户交流、权限交互、历史与结果读取、归档恢复、官方 seam 复用与兼容记录 |
| P1，后续版本 | 深度复用原生 subagent 卡片、standby 作为原生 continuable 子 agent、跨父会话重新关联、自动创建 worktree、完整 diff 浏览、图片附件、模型和推理强度的会话级调整 |
| 明确不做 | 远程多机服务、离线于 Desktop 的守护进程、自动付费、自动提交或发布、将 GPT 模型路由伪装为 Codex、接管已有 Codex Desktop 聊天、篡改官方插件或应用包 |

v0.3 首个发布验收平台为用户当前的 macOS Desktop。Windows 支持须完成对应进程管理、路径和沙箱验证后另行声明，不因依赖具有 Windows 载荷就宣称兼容。

## 4. 使用场景

### 4.1 首次委派和后续追问

用户让 DSH 把一个模块交给 Codex 调整。DSH 创建“接口重构”standby，传入目标、必要背景、相关路径、限制和验收方式。Codex 完成本轮后保持可联系状态。用户随后说“继续补充错误处理”，DSH 向该 standby 发送新任务，并复用原 thread。

### 4.2 执行过程中补充要求

用户看到 Codex 正在修改模块，补充“保留现有接口名称”。界面允许选择“下一轮处理”或“立即补充”。前者加入持久队列，后者尽力注入当前 turn；界面明确显示实际投递结果。该语义与官方 continuable 子 agent 的 queue/steer 一致，但由本插件自己的调度器实现。

### 4.3 查看实时工作

用户展开 standby 面板，看到 Codex 的公开过程说明、正在运行的命令、工具状态、文件变更事件和输出。用户无需持续催问主 agent。主会话保留简洁的状态和结果引用，不被每条进度刷屏。

### 4.4 停止后继续

用户停止当前 turn，已产生的文件修改仍然保留。standby 身份和历史不消失，排队消息暂停派发。用户明确选择继续，或发送一条带“恢复队列”选项的新消息后，Codex 再次工作。

### 4.5 重启 Desktop 后恢复

用户退出 Desktop，插件记录未完成轮次并清理所拥有的进程。再次打开后，standby 列表和历史恢复；插件先核对线程状态，用户发送新指令后才恢复执行。执行结果不明的消息需单独处理，不被自动重发。

## 5. 用户体验与功能需求

### R01 创建和识别 Codex standby

- 支持由主 agent 调用工具创建，也支持用户在 standby 面板创建。
- 创建时记录名称、所属父会话、工作目录、任务文本和生效配置摘要。
- 返回稳定 `agentId` 和初始消息回执；界面区分“请求已保存”“正在连接”“可以执行”。
- 同一 standby 名称可以修改；身份和原 thread 绑定不随名称变化。
- 首次任务不自动复制父会话全文。委派方必须提供足够背景，直接创建时由用户填写。
- standby 身份由插件生成，不复用原生 `SubagentRunId` 或子会话 id；界面明确标识其为插件 standby。

### R02 保持上下文并支持多轮任务

- 每次正常追问使用同一个持久 thread，新建 turn，而不是创建新的临时会话。
- 空闲进程释放、界面切换和 Desktop 重启均不改变 standby 身份。
- 配置目录、工作目录或 thread 丢失时，显示可诊断状态；不得悄悄新建线程并声称保留了原上下文。
- 对话很长时允许 Codex 自身压缩上下文；不承诺模型逐字记住全部历史。用户仍可浏览已保存的展示历史。
- 官方 continuation manager 负责原生子 agent 的冷恢复；本插件的恢复由自有 supervisor 实现，不冒用该路径。

### R03 消息排队与运行中补充

| 投递方式 | 用户意图 | 产品行为 |
| --- | --- | --- |
| 下一轮处理，默认 | 当前工作结束后再处理 | 持久保存，按接收顺序启动新 turn |
| 立即补充 | 调整当前工作要求 | 对确定的当前 turn 发起 steer，显示接受、拒绝或结果未知 |

- 同一 standby 同时最多运行一个 turn；用户和主 agent 的消息共享同一调度序列。
- “立即补充”是尽力执行，不承诺打断已运行的 shell 命令。Codex 与官方 continuable 子 agent 一样，在最近的步骤边界接收补充内容（产品已确认；具体回执字段仍按 spec 的 G0.5 取证）。
- 当前 turn 已结束而 steer 被明确拒绝时，可以转入下一轮，但须显示转换后的投递方式。
- 若 steer 是否接受无法确认，不自动转为下一轮，避免重复执行。
- 每条消息可查看已保存、排队、已提交、已注入、完成、失败或投递待核对状态；“已保存”不代表模型已经读到。
- 与官方契约的差异必须可见：官方 `send_message` 只服务于 continuable DSH 子 agent，本插件 standby 使用专用工具，不注册到原生控制工具名下。

### R04 实时进度与历史

- standby 面板展示时间线：用户消息、主 agent 委派、公开 assistant 消息、命令和工具状态、输出片段、文件变更及轮次结束。
- 面板通过官方客户端插件契约挂载，可占用 `main` 面板或 `sidebar.right.pane.tab` 座位，不修改原生聊天渲染器。
- 正常连接时实时更新；输出过多时折叠、截断或按需加载，并明确标注范围。
- 不要求、推断或展示隐藏思维链。仅展示协议公开提供的工作说明和事件。
- 面板关闭后任务继续运行；重新打开时先读取历史，再接续事件。
- 断线时显示最后更新时间和恢复状态，不将旧活动冒充实时进度；断线重连使用官方连接世代信号。
- 实时事件经流式 Remote 推送，面板按事件序号续接，重连后不丢失也不重复。
- 变更事件与模型声称“测试通过”不等于独立验证。展示原始退出状态或标记为模型报告。
- 官方原生 subagent 目录与对话视图不包含本插件 standby；面板须自行提供等价浏览能力。

### R05 中断与队列控制

- 停止只针对当前 turn，不删除 standby 或历史；先显示“正在停止”，确认后显示“已停止”。
- 停止时默认暂停该 standby 的队列自动派发，直到用户明确恢复。未领取的队列保留，这一点与官方 `interrupt` 的 `keepInbox` 相同；恢复条件比官方严格：官方在下一次发送唤醒时就恢复队列，本插件必须由用户明确恢复，或由带“恢复队列”选项的发送触发。
- 可取消尚未投递的排队消息；已提交且执行结果未知的消息不能简单标为取消成功。
- 停止失败时允许受控终止插件拥有的进程范围，并显示轮次需要核对；终止使用托管进程 seam，而不是按进程名杀进程。
- 停止或进程终止不会回滚文件及外部系统的副作用。

### R06 重启恢复与结果核对

- 持久保存 standby 映射、消息回执、事件游标、队列和未完成操作。
- 启动时恢复列表和历史；默认暂停遗留队列，不直接启动推理。
- 恢复时使用原 thread；仅核对历史不会被解释为用户批准重跑任务。
- 发送过程断线且结果无法确认时，标记“投递待核对”。用户可查看已知证据，明确选择继续核对或重新发送。
- 每个明确完成的 turn 只产生一次逻辑完成结果；重新连接不重复创建完成通知。
- 父会话归档后，standby 被冻结、其活动任务被停止；重启恢复时已归档父会话下的 standby 只读，不恢复执行。

### R07 主 agent 与用户共同协作

- 主 agent 可以创建、列出、发送消息、读取状态和结果、中断其所属的 Codex standby。
- 用户可直接在面板追问；消息来源可见，不能把主 agent 的文本伪装成用户授权。
- 主 agent 默认只读取状态摘要和最终答案，可按需分页读取公开进度。
- UI 必须提供完成、失败和需用户操作的通知中心。父 agent 尚在线且公开投递接口可用时，转交一条简洁结果通知；否则保留待领取结果，供下一次状态或结果查询获取。
- 实时进度不逐条进入父模型上下文；一个任务完成也不自动让主 agent 无限继续工作。
- 归属鉴权沿用官方“仅相邻直系”原则：只允许父会话与自己的 standby 互访，不允许知道 `agentId` 就访问其他父会话的 standby。

### R08 用户输入、审批和权限

- 初始执行权限显式固定为工作区写入沙箱和按需审批；不依赖用户本机可能更宽的沙箱默认值，也不依赖官方插件的非交互权限模式。
- 协议要求的命令或文件审批显示具体对象、原因、范围和可选决定，由真实用户作答。
- 主 agent 的普通消息不能代答人工审批；未回答、超时或界面断开不视为允许。
- 支持当前兼容版本已验证的输入问答。需要尚未支持的交互时，明确拒绝或取消，并解释阻塞，不让任务永久无提示挂起。
- 身份认证沿用 Codex 原生机制，不从模型参数接收 API key，不把凭证复制到工作区。
- 必须说明差异：官方一次性插件不提供人工审批通道，其已知审批请求被拒绝、未知请求失败关闭；人工审批完全属于本插件的新增能力。
- 审批走本插件自己的通道：请求随 standby 事件流到达面板，答复经本插件的用户专属接口返回。不接入 DSH 的 `approval/request`，因为它要求父会话处于未结束的轮次、只有四种结果、允许机器应答，并会把问答写入父会话日志。

### R09 工作目录和并发

- standby 默认使用父会话已授权的工作目录；UI 创建时从当前工作区获得目录。
- 目录解析复用官方 `resolveChildCwd` 语义：绝对路径、可进入目录、相对路径不得回退到宿主启动目录。
- v0.3 不接受主 agent 随意指定工作区外的路径；目录经宿主鉴权和真实路径校验。
- 同一真实工作目录内，插件自身的 Codex standby 按轮次串行派发。不同目录可以在容量限制内并行。
- 该串行规则只能约束本插件；DSH 主 agent、IDE 或其他 Codex 客户端仍可能写入同一目录，界面显示共享工作区提示，委派说明要求避免同时修改同一文件。
- 不自动清理用户改动、切换分支或创建 worktree；自动隔离工作区列入 P1。

### R10 生命周期和归档

- 主 agent 本轮结束、用户切换会话或关闭 standby 面板，不终止已接受的 Codex 任务。
- Desktop 完全退出或插件停用时，记录状态并停止所拥有的活动进程；下次恢复依赖重新启用插件和原配置。
- 父会话归档后，禁止新委派，直接停止该归属下的活动任务并冻结 standby，保留历史供合法恢复。
- 有 standby 在运行时，父会话仍可正常归档：插件不向归档准入报告 standby 活动，不拦截、不追加确认。
- 父会话失去访问权限的情形 v0.3 不单独处理，与官方一致。
- 空闲 standby 可以归档；归档保留映射和历史，恢复后可继续同一 thread。
- 运行中归档须先停止并核对轮次、处置队列。v0.3 不提供永久删除 Codex 历史或自动清理用户文件。
- 插件卸载和重载与停用同样处理：记录状态、暂停队列、停止所拥有的活动进程。不承诺任务跨插件重载存活。

### R11 安装与故障诊断

- 安装为独立插件，经官方 `dsh plugin --profile <name> add` 或等价 bundle patch 挂载，不修改应用包、官方一次性插件或本地其他版本源码。
- 启动诊断显示实际 Desktop 版本、插件版本、Codex 载荷版本、目标 Profile、客户端挂载状态和协议兼容状态。
- 不满足兼容基线时阻止执行，仍允许读取已保存的列表和历史。
- 登录失效、目录不可用、容量占满、协议不兼容、子进程退出和存储失败具有不同提示及可操作的恢复路径。
- macOS GUI 启动场景不依赖用户交互式 shell 的 `PATH`；可执行文件解析经托管进程 seam 完成。

### R12 官方接口复用与兼容证据

- 复用官方 seam 的每一处必须在兼容记录中登记：官方包名与版本、使用的导出符号、行为假设和验证方法。
- 必须复用的最小集合：`resolveChildCwd`、`JsonRpcLineTransport`、`ctx.subprocess`、`defineTool` 与工具策略链、客户端 `dsh.client`/slot 挂载、`TypertRemoteService` 与 `@Remote`（含流式模式）、`ctx.remote.$stream`、`workspace/session-stop` 与归档集合读取。
- 明确不采用并须在兼容记录写明理由的官方接口：`ctx.subagents.registerProvider`、`NO_START_CAPABILITIES`、`settleRunResult`、`subprocessRunHandle`（一次性 run 契约）；`approval/request`（DSH 工具审批）；`workspace/session-activity`（会阻止归档）；`ctx.remote.$on`（固定白名单）。
- 不得自建与官方等价的第二套机制（自写 JSONL framing、自写 RPC 关联、自建进程终止梯级、自建客户端传输通道），除非兼容记录说明官方接口不可用及验证证据。
- standby 的 turn 级结算、消息队列、审批关联和重启恢复在官方没有等价物，属于本插件的新增机制，不算重复自建。
- 官方接口不可用或语义不符时，记录具体缺口与替代路径，再调整设计；禁止在文档外悄悄修改应用包或把缺失功能称为已完成。

## 6. 界面结构与状态

v0.3 通过官方客户端插件契约提供“Codex standby”入口与面板：声明 `dsh.client`、提供 loader factory 形式的 `exports["./client"]`，并注册到 `main` 面板或 `sidebar.right.pane.tab` 等座位。具体挂载接口须按 `0.2.0-rc.2` 验证，不要求重写 DSH 原生聊天渲染器，也不得导入官方 subagent UI 的组件。

| 区域 | 必须展示的内容 |
| --- | --- |
| standby 列表 | 名称、所属会话、最新活动、当前状态、待领取结果、排队数量 |
| 详情头部 | 工作目录、实际模型或未知标记、权限摘要、连接状态 |
| 时间线 | 历史消息、公开进度、命令输出、轮次终态 |
| 输入区 | 下一轮处理、立即补充、投递回执 |
| 控制区 | 停止、恢复队列、归档、恢复归档 |
| 待处理区 | 人工审批、输入问答、投递待核对、失败恢复 |

状态至少区分三组信息，不用单个“运行中”覆盖全部情况：

- 生命周期：活动、已归档。
- 执行：空闲、排队、启动中、工作中、等待审批、等待输入、停止中、已暂停、需要核对、不可用。
- 最近一轮结果：完成、失败、中断、未知；没有运行过则为空。

“最近一轮完成”代表 Codex turn 正常结束。任务是否满足验收标准，应由具体结果和验证证据判断。

## 7. 非功能要求

以下为 v0.3 工程验收目标，测试时记录机器、数据规模和测量方法；不把模型响应速度或外部网络延迟计为插件性能。

| 编号 | 指标 |
| --- | --- |
| N01 | 正常本机连接下，从宿主收到公开事件到面板可见的延迟 p95 不超过 1 秒 |
| N02 | 已就绪服务接受文本消息并完成本地持久回执的延迟 p95 不超过 1 秒；不等待推理完成 |
| N03 | 重开面板不会启动新 turn；1 万条已保存事件的历史使用分页或窗口渲染 |
| N04 | 默认最多 2 个 Codex 进程；容量占满时返回可见排队状态，不无界启动进程 |
| N05 | 已承诺持久保存的消息在插件或 Desktop 重启后仍可列出；结果未知时不自动重复执行 |
| N06 | 进度展示和输出缓存有明确限额，超出部分只保留指针和摘要等元信息；单条协议消息不另设大小上限，与官方传输层一致；截断不会丢弃轮次终态、用户消息和审批记录 |
| N07 | 新插件与官方一次性 Codex 插件同时启用，不产生工具名、Remote 命名空间或注册身份冲突；本插件不注册 subagent provider |
| N08 | 所有读写接口执行宿主侧归属鉴权；日志、诊断和前端不接收认证凭证 |
| N09 | 客户端挂载、宿主 Remote 接口和工具注册均使用官方公开契约，不导入其他插件的运行时值 |

## 8. v0.3 验收场景

| 场景 | 操作 | 通过标准 |
| --- | --- | --- |
| A01 真实 agent | 委派读取文件并执行一条验证命令 | 观察到真实工具事件和执行结果，不只有文本回答 |
| A02 多轮上下文 | 首轮约定随机测试标记，第二轮询问 | 同一个 `agentId` 和 thread，Codex 正确使用上一轮上下文 |
| A03 双来源排队 | 工作中由用户和主 agent 依次提交消息 | 回执可追踪，按接收顺序处理，无同 thread 双 turn |
| A04 运行中补充 | 对活跃 turn 立即补充要求 | 显示真实 steer 回执；竞争失败或结果未知有对应状态 |
| A05 实时进度 | 执行有多段输出的任务并关闭、重开面板 | 持续显示公开进度，重开后历史衔接，不重复执行 |
| A06 中断继续 | 当前 turn 运行中停止，再继续协作 | 停止确认可见，队列暂停，后续仍使用原 thread |
| A07 正常重启 | 完成一轮，退出、重启 Desktop 后追问 | 列表、历史和身份恢复，按原 thread 继续 |
| A08 崩溃恢复 | 在发送前、发出后未确认、已确认后分别断开进程 | 未发送消息保留；不确定消息停止重放；可核对已确认轮次 |
| A09 权限交互 | 触发需人工批准的命令或文件操作，其中一次在父 agent 本轮已结束后触发 | 用户可在 Codex 给出的决定选项中作答；模型不能伪造批准，过期答复无效；父会话日志不出现审批记录 |
| A10 隔离与并发 | 两个 standby 使用同目录，另一个使用不同目录 | 同目录串行，不同目录受容量限制；一方故障不终止其他 standby |
| A11 归档 | 归档空闲 standby 并恢复 | 历史保留，恢复同 thread；运行中不能直接归档成功 |
| A12 访问控制 | 从其他父会话访问或伪造 standby 身份 | 读取、发送、停止和审批均被宿主拒绝 |
| A13 同时安装 | 启用官方一次性插件与新插件 | 两套工具、Remote 命名空间和注册身份可区分；subagent provider 列表不出现本插件；原功能通过回归验证 |
| A14 重复请求 | 使用同一请求标识重复创建或发送 | 返回原回执；不同内容复用同一标识被拒绝 |
| A15 存储或线程失效 | 制造日志写失败、原线程缺失 | 不伪报保存或恢复成功，不自动新建替代线程 |
| A16 父会话结束 | 主 agent 结束本轮，再打开 standby 面板；随后在 standby 运行中归档父会话 | 已接受的子任务继续；归档不被 standby 拦截，归档后 standby 被停止并冻结；停用或重载插件同样停止任务 |
| A17 官方接口复用 | 检查实现依赖与兼容记录 | 必须复用项逐项登记且无重复自建；明确不采用项有理由记录；未复用项有缺口说明 |
| A18 客户端挂载 | 在真实 Desktop 中启用插件并打开 standby 面板 | 面板经官方 slot 或面板座位挂载，未导入其他插件运行时值，断线可重连 |

## 9. 交付阶段

| 阶段 | 交付内容 | 出口条件 |
| --- | --- | --- |
| M0 兼容验证 | 实际 Desktop/Profile 识别、官方 seam 与客户端挂载接口核对、固定 Codex 协议证据、小型续接验证 | spec 的 G0 全部有证据；兼容记录首版完成；不改应用包 |
| M1 持久执行 | standby 身份、持久 thread、创建/发送/查询、队列、进程管理、重启恢复 | A01–A03、A06–A08、A14–A15 通过 |
| M2 Desktop 协作 | 面板、事件流、立即补充、审批、通知与访问控制 | A04–A05、A09、A12、A18 通过 |
| M3 发布验证 | 容量限制、目录冲突控制、归档、官方插件共存、接口复用审计、安装卸载说明 | 全部 A01–A18 和 N01–N09 通过 |

M1 的无界面验证属于阶段成果；未交付实时面板和直接追问时，不能把整个 v0.3 宣称完成。

## 10. 关键风险与产品处理

| 风险 | 处理方式 |
| --- | --- |
| DSH 版本和本地源码不一致 | 运行时识别和精确版本适配；以 0.2.0-rc.2 npm 包与发布标签为文档来源 |
| Codex 新文档字段超出 0.153.4 | 生成该载荷的 schema，建立兼容表，再实现功能 |
| 官方 seam 语义在后续版本变化 | 兼容记录登记符号与假设；G0 重新验证后才升级基线 |
| 误把 standby 当作原生子 agent | 文档、工具名和界面均明确区分；不注册 subagent provider，也不注册到原生控制工具名下 |
| 默认归档路径不派发停止信号 | 插件在派发前和运行中核对归档集合，不只依赖 `workspace/session-stop` |
| 单条协议消息过大占用内存 | 与官方传输层一致，不设帧上限；G0 记录实际观测到的最大帧，展示和缓存层只保留元信息 |
| 断线造成重复副作用 | 持久回执、结果核对、禁止盲目重发 |
| 同工作区多人同时修改 | 插件内串行，显示外部并发限制，P1 引入隔离工作区 |
| 子任务长期等待审批 | 显示待处理通知，可拒绝或停止；不自动批准 |
| 进度和文件内容包含敏感信息 | 私有本地存储、归属鉴权、限制父模型自动接收内容、可见截断 |
| 官方通知接口不支持可靠投递 | 插件保留待领取结果和 UI 通知，不伪称父 agent 已读 |
| 客户端组件不可复用 | 面板自建，只依赖官方公开 seat 与 Remote 通道 |

## 11. 已作出的产品决策

- 优先交付在当前 Desktop 中可安装的独立插件，不要求用户升级、降级或维护 DSH fork。
- 持久性以 thread 为核心，空闲时释放进程；一个 Codex standby 不绑定永久 PID。
- 默认采用“下一轮处理”，运行中补充为明确选择的行为。
- 重启和中断后不自动派发遗留队列；未知投递不自动重试。
- v0.3 standby 归属固定到创建时的父会话和工作区；跨会话迁移列入 P1。
- 公开进度面向用户，父模型默认只接收摘要和最终结果。
- 人工审批由用户完成，走本插件自己的通道，不接入 DSH 工具审批；默认不提供关闭沙箱的产品选项。
- 语义相符的官方 seam 优先于自建等价机制；每一处复用、不采用和缺口都进入兼容记录。
- 不注册 subagent provider；standby 只经专用工具和面板进入。
- standby 运行不阻止父会话归档；归档即停止并冻结。插件停用、卸载或重载即停止任务。
- 父会话失去访问权限的情形不单独处理，与官方一致。
- 实时事件走流式 Remote 并由插件维护续接游标。
- standby 保持独立执行实体定位，不伪装原生 continuable 子 agent。
- 插件定名 `dsh-codex-standby`，项目目录同名。产品概念、工具族、Remote 命名空间和私有存储目录全部对齐：被委派并保持待命的 Codex 称为“Codex standby”（简称 standby），对外标识为 `codex_standby_*`、`codexStandby`、`codex-standby/`。此前文档里的“Codex 同事”和 `codex_colleague_*`、`codexColleagues`、`codex-colleagues/` 指同一组对象，不再使用。

## 12. 文档维护

本文件为 v0.3 产品权威入口，技术约束见 [spec.md](spec.md)。后续出现替代版本时，在同一次更新中将本文件移入 `archive/`，更新技术规范中的现行链接；并行用途文档不视为旧版。更新 `spec.md` 时同样保留带版本标识的归档副本。v0.2 与 v0.1 已归档于 [archive/prd_v0.2.md](archive/prd_v0.2.md)、[archive/prd_v0.1.md](archive/prd_v0.1.md)。

## 13. 依据

以下引用用于确认现有平台行为，不表示新插件功能已实现。访问日期为 2026-10-09。

- [DSH 0.2.0-rc.2 发布](https://github.com/deepseek-ai/deepseek-harness/releases/tag/dsh-v0.2.0-rc.2)：目标发布标签和版本。
- [该版本官方 Codex 插件](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.0-rc.2/packages/subagent/subagent-codex/README.md)：一次性委派、非交互权限模式及展示边界。
- [该版本 Codex 依赖](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.0-rc.2/packages/subagent/subagent-codex/package.json)：固定原生载荷版本。
- [该版本 subagent 类型契约](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.0-rc.2/packages/subagent/subagent/src/types.ts)：`SubagentProvider`、continuable 契约与外部 Codex 接入边界。
- [该版本 subagent 服务](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.0-rc.2/packages/subagent/subagent/src/index.ts)：`registerProvider`、`startContinuable`、`sendMessage`、`interrupt` 与列表接口。
- [该版本控制工具](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.0-rc.2/packages/subagent/tool-subagent-control/src/list-agents.ts)：`list_agents` 只列举 continuable 子 agent 的过滤事实。
- [该版本 subagent 子系统文档](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.0-rc.2/docs/subsystems/subagent.md)：continuable、steer、中断、归档准入与 Cordis API。
- [该版本客户端插件开发指引](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.0-rc.2/docs/subsystems/client-modules.md)：`dsh.client` 声明、`exports["./client"]` 与 slot 挂载。
- [该版本 Remote API 指南](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.0-rc.2/docs/cookbook/adding-a-remote-api.md)：`TypertRemoteService` 与 `@Remote` 的宿主—客户端契约。
- [该版本 API Gateway 说明](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.0-rc.2/packages/api/gateway/README.md)：流式 Remote、`$stream`、`$mount` 与 `$on` 的行为。
- [该版本 API Remotes 说明](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.0-rc.2/packages/api/remotes/README.md)：转发事件白名单及其不回放的限制。
- [该版本用户审批子系统文档](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.0-rc.2/docs/subsystems/approval.md)：`approval/request` 的轮次要求、结果词汇与会话日志审计。
- [该版本工作区子系统文档](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.0-rc.2/docs/subsystems/workspace.md)：归档准入、`session-activity` 与 `session-stop` 的派发条件。
- [OpenAI Codex App Server](https://learn.chatgpt.com/docs/app-server)：持久线程和交互协议的产品方向。该页面持续更新，具体字段须以固定载荷生成的 schema 为准。
- 本机证据：实际 Desktop `0.2.0-rc.2` 包内 `@deepseek-ai/dsh-subagent@0.2.0-rc.2` 类型与运行时；npm `@deepseek-ai/dsh-subagent-codex@0.2.0-rc.2` 包内容。
- 本机实验：[compatibility/host-0.2.0-rc.2.md](compatibility/host-0.2.0-rc.2.md) 记录的 Remote 推送最小实验（2026-10-10），在应用包内同版本运行时上证实流式 Remote 可按游标续接。
