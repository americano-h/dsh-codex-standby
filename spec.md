# 持久 Codex 子 agent 技术与代码规范

| 项目 | 内容 |
| --- | --- |
| 规范版本 | v0.3 |
| 状态 | 实施基线；G0 最小接口门槛通过，M1 实现中，产品验收未完成 |
| 日期 | 2026-10-11 |
| 对应需求 | [prd_v0.3.md](prd_v0.3.md) |
| 上一版本 | [archive/spec_v0.2.md](archive/spec_v0.2.md) |
| 目标宿主 | DeepSeek Harness Desktop 0.2.0-rc.2 |
| Codex 初始协议基线 | `@openai/codex@0.153.4` |
| 对齐的官方包 | `@deepseek-ai/dsh-subagent@0.2.0-rc.2`、`@deepseek-ai/dsh-subagent-codex@0.2.0-rc.2` |
| 插件名 | `dsh-codex-standby`；曾用工作名 `dsh-subagent-codex-persistent` |
| 命名 | 产品概念“Codex standby”（简称 standby）；工具族 `codex_standby_*`；Remote 命名空间 `codexStandby`；私有存储目录 `codex-standby/`；内部类型 `StandbyService`、`StandbyRecord`。曾用“Codex 同事”、`codex_colleague_*`、`codexColleagues`、`codex-colleagues/`、`ColleagueService`、`ColleagueRecord` |

## 1. 规范效力与实施边界

本文沿用 PRD 的称呼：被委派并保持待命的 Codex 称为“Codex standby”，简称 standby。

本文中的“必须”“禁止”是 v0.3 实施和验收约束。“建议”允许在保留理由和验证证据后调整。模块名、内部类型和插件工具名是本项目设计，不表示 DSH 或 Codex 已有同名公共 API。

产品范围和用户行为由 [PRD](prd_v0.3.md) 决定，协议、状态、可靠性和代码规范由本文决定。改变产品范围时同时更新两份文件。实现过程中不得将缺少的 P0 功能自行降为后续版本。

> - 调用真实 Codex App Server，使用持久 thread 保存会话。
> - 通过独立插件和专用工具接入，保留官方一次性插件的原有契约。
> - 复用语义相符的官方子进程、传输、工具、客户端和 Remote seam，不自建等价机制。
> - 不注册 subagent provider，不接入 DSH 工具审批通道；两者与持久 standby 的语义不符。
> - DSH Agent 与 Codex agent 是不同执行实体，不伪造原生 continuable 支持。
> - 已接受请求的持久性不等于远端执行的 exactly-once；不确定操作必须核对。

## 2. 官方接口基线与适配决定

本节登记本规范依赖的 `0.2.0-rc.2` 公开接口、采纳方式和未采纳理由。第 16 节给出证据来源与兼容记录清单；G0 负责在实际宿主上逐项证实。

### 2.1 官方能力对照

| 官方能力 | 该版本事实 | 本规范决定 |
| --- | --- | --- |
| `SubagentProvider` 一次性委派 | `ctx.subagents.registerProvider(provider)` 注册命名 provider；`start()` 返回的 `SubagentRun` 只有一个结果，没有 steer 和恢复，消费方用完必须 dispose 到进程停稳；只能由父 agent 发起 | 不采纳。standby 是多 turn 持久实体；用户在面板直接追问没有父 agent；注册后任何委派工具行都能指向它，会多出需求之外的一次性入口 |
| `prepareContinuable` | 只返回是否用父历史播种；continuation manager 组合子 agent、持有 `AgentHandle`、负责冷恢复与释放 | 不采纳为 standby 生命周期路径；standby 由自有 supervisor 管理 |
| `startContinuable` 持久子会话 | 建立 DSH 原生 continuable 子 agent，子 agent 由 DSH agent loop 执行 | 不采纳。Codex 自带 harness，不能作为 DSH agent loop 的后端 |
| `ctx.agents` 自定义 agent provider | 只有一个由 agent loop 持有的工厂槽，`setFactory` 重复注册即失败；`create`/`resume` 只委托该工厂 | 不可用。不存在让外部进程成为 DSH Agent 的公开入口 |
| `ctx.llm.registerAdapter` | 可注册自定义 LLM 路由，适配器契约是 `stream(options): AsyncIterable<StreamChunk>` | 不采纳。把 Codex 降级为模型后端会由 DSH loop 掌控工具与提示，违背“Codex 用自己的 harness 完成子任务” |
| `send_message` / `interrupt_agent` / `list_agents` | 只作用于 continuable DSH 子 agent；`list_agents` 明确过滤一次性子 agent | 不采纳为 standby 控制通道。插件提供语义一致的 `codex_standby_*` 工具，不复用其名称 |
| 外部进程 provider 助手 | `NO_START_CAPABILITIES`、`resolveChildCwd`、`settleRunResult`、`subprocessRunHandle` | 只采纳 `resolveChildCwd`。其余三项只服务一次性 run，不采纳；turn 级结算由 supervisor 依据日志和权威 terminal 完成 |
| `JsonRpcLineTransport` | `@deepseek-ai/dsh-sdk-protocol` 提供的换行分隔 JSON-RPC stdio 传输，负责 framing 与请求关联；不设单帧上限 | 必须采纳。禁止自写 JSONL framing 与 RPC 关联；帧大小与其保持一致，不另设上限 |
| `ctx.subprocess` | `spawn(spec)` 返回托管句柄，`terminate()` 是唯一终止动词，`waitForExit()` 等待托管范围清空；环境先经凭证清洗再叠加显式 `env` | 必须采纳。禁止按进程名终止 |
| `defineTool` + `ctx.tools.register` | 作用域内名称唯一；策略链为 `tools/pre-execute` → guards → `tools/execute` → `tools/post-execute` → `finalizeContent` → `tools/result` | 必须采纳。工具经该链注册与执行 |
| 客户端插件挂载 | 包声明 `dsh.client`（`platform: 'web'`，可选 `inject`/`immediately`/`external`）并提供 loader factory 形式的 `exports["./client"]` | 必须采纳。面板经官方座位挂载 |
| 客户端 seat | 可注册 `main`（keyed root 面板，经 `ctx.layout.selectPanel`）与 `sidebar.right.pane.tab` 等座位 | 采纳。面板占用其一，不修改原生聊天渲染器 |
| 原生 subagent UI | 官方面板注册目录、对话和 composer 座位；`./client` 无导出，规范禁止跨插件运行时导入 | 不可复用组件。面板必须自建 |
| Remote API | `TypertRemoteService` + `@Remote` 生成类型化命名空间，客户端经 `ctx.remote.<namespace>.<method>` 调用，返回 `RemoteResult<T>`；`@Remote({ mode: 'stream' })` 返回宿主到客户端的流，`ctx.remote.$stream` 跨连接世代重开；客户端插件经 `ctx.remote.$mount()` 挂载自己的贡献 | 必须采纳为面板与宿主的唯一通道；事件订阅用流式 Remote（初步证据见 `compatibility/host-0.2.0-rc.2.md`） |
| 转发事件 `ctx.remote.$on` | 合法键是应用编译期固定的白名单（`API_REMOTE_FORWARDED_EVENTS`）；普通通知断线后不回放 | 不可用。插件事件不会被转发 |
| 用户审批 `ctx.approval` / `approval/request` | DSH 工具审批的应答链：要求发起会话处于未结束的轮次内；结果只有 `allowed-once`/`rejected`/`cancelled`/`unavailable`；应答者可以是机器；`approval/asked` 与 `approval/decided` 写入发起会话日志 | 不采纳。standby 在父 agent 本轮结束后仍会请求审批；Codex 的决定选项不能折叠成四种结果；审批记录不得写入父会话日志 |
| 宿主生命周期 | 默认归档先询问 `workspace/session-activity`，任何非空回答都会拒绝归档；`workspace/session-stop` 只在调用方带 `stopActivity` 归档时派发，且归档已先落盘；注册表没有专用归档变更事件（底层有公开 `domain/changed`），归档集合可从 `ctx.workspaceRegistry.archivedSessionIds` 读取 | 监听 `session-stop` 并读取归档集合；不回答 `session-activity`，使 standby 不阻止父会话归档 |
| provider 注册生命周期 | 注册是 effect 作用域；“移除 provider 不撤销已交付 run”依赖共享 subagent service 持有该 run | 不适用。supervisor 本身处于插件 effect 作用域，插件停用、卸载或重载时按 7.5 停止自有任务 |

### 2.2 必须明确的非目标

以下能力在 `0.2.0-rc.2` 不存在公开接口，v0.3 禁止在文档或界面中暗示已具备：

- 让 Codex standby 出现在原生 subagent 目录、`list_agents` 结果或原生 subagent 对话视图中。
- 用原生 `send_message`、`interrupt_agent` 控制 Codex standby。
- 让 Codex standby 继承原生 continuation manager 的冷恢复、归属图或结算通知语义。
- 复用官方 subagent UI 的组件或运行时值。
- 让外部 Codex 进程成为 DSH Agent、原生 continuable 子 agent 或自定义 agent provider。
- 经 `subagent_*` 委派工具行或 `ctx.subagents.start()` 启动 standby。
- 经 DSH `approval/request` 处理 Codex 审批，或让 standby 任务跨插件重载存活。

## 3. G0 兼容验证门槛

开始完整功能开发前，完成小型可运行验证并保存证据。验证使用实际 Desktop 的运行时、Profile 和插件加载路径，不用本地其他版本仓库代替。证据汇总到 `compatibility/host-0.2.0-rc.2.md`。

| 门槛 | 必须确认的内容 | 不通过时的处理 |
| --- | --- | --- |
| G0.1 宿主版本 | 实际应用、宿主包和相关扩展包版本；记录 Profile 标识及数据目录 | 拒绝错误基线，保留诊断 |
| G0.2 宿主扩展 | 工具注册、父会话身份获取、工作区鉴权、客户端面板挂载、双向调用及事件订阅的公开接口 | 明确缺少的接口；不修改 app.asar 或导入未导出的内部文件补洞 |
| G0.3 官方 subagent 契约 | `ctx.subagents.registerProvider` 与 `SubagentProvider` 的边界；确认 `prepareContinuable` 只贡献 seed，且 `ctx.agents` 无自定义 provider 槽 | 使用本规范独立 supervisor 路径；不注册 provider，不给官方 provider 添加虚假 continuation 标记 |
| G0.4 载荷启动 | 固定版本包内 wrapper/平台二进制能从 GUI 宿主经 `ctx.subprocess.spawn` 启动，且环境经凭证清洗 | 不回退到未验证的全局 CLI |
| G0.5 协议证据 | 用固定二进制生成 TypeScript/JSON Schema，验证下表所需方法及字段 | 不把当前在线文档字段直接当作 0.153.4 能力 |
| G0.6 真实恢复 | 创建持久 thread，完成首轮，终止自有进程，重新启动并恢复原 thread 追问 | P0 阻塞，不以新线程加摘要代替 |
| G0.7 Desktop UI | 经 `dsh.client` 挂载面板，用户直接发送、订阅事件、处理审批和关闭重开面板的最小闭环 | P0 阻塞；仅工具可用不能视为产品交付 |
| G0.8 官方 seam 复用 | 逐项证实第 2.1 节“必须采纳”的导出符号存在、签名符合假设、行为可观察 | 记录缺口与已验证替代路径；不得静默自建 |
| G0.9 Remote 通道 | 插件服务经 `TypertRemoteService` + `@Remote` 暴露，客户端经 `ctx.remote.<namespace>` 调用，失败走 `RemoteError` 代码表；事件经流式 Remote 推送并按 `afterSeq` 续接。同版本运行时包上的最小实验已通过；仍须在真实 Desktop 插件加载路径下复验客户端 `$mount`、Typert 生成产物和 strict 模式 | 退回官方既有 Remote 接口或明确记录阻塞 |
| G0.10 生命周期钩子 | 插件能监听 `workspace/session-stop`、读取 `ctx.workspaceRegistry.archivedSessionIds`；不回答 `workspace/session-activity` 时 standby 运行不阻止归档；默认归档（不派发 stop）后 standby 在限定时间内停止 | 记录缺口；父会话归档期间必须有受控降级路径 |

必须验证的 App Server 方法族：`initialize`/`initialized`、`thread/start`、`thread/resume`、`thread/read`、`turn/start`、`turn/steer`、`turn/interrupt`、turn/item 事件、命令与文件审批。记录所用参数、响应、是否需要 experimental opt-in 和错误分支。固定载荷实际使用的核心方法为 `thread/start`（可带 `ephemeral`）、`turn/start`、`turn/interrupt`、`turn/completed` 与 `item/completed`；`thread/resume`、`thread/read`、`turn/steer` 属于本产品新增依赖，必须单独取证。

必须逐项列入兼容表的 server request：`item/commandExecution/requestApproval`、`item/fileChange/requestApproval`、`item/permissions/requestApproval`、`item/tool/requestUserInput`、`mcpServer/elicitation/request`。每项标注为可支持、明确拒绝或取消。官方一次性 provider 对已知审批请求直接拒绝、对未知请求失败关闭；本插件必须为命令与文件审批提供真实人工通道，其余按 allowlist 处理。

若用户问答所需字段必须启用实验接口，应限定方法并记录版本，禁止不加区分地开放全部动态能力。必须支持需求中的直接追问；直接追问通过新 turn 实现，不依赖 Codex 主动问答请求。

协议生成命令按该固定二进制的帮助确认；在线文档给出的 `app-server generate-ts`、`generate-json-schema` 只作入口提示。验证证据不包含真实凭证、私有源码或用户历史。

## 4. 接入方式与模块划分

### 4.1 架构决策

v0.3 不注册任何 subagent provider，也不接管官方 `send_message`、`interrupt_agent`、`list_agents`。插件做三件事：

1. 注册自己的宿主 supervisor 服务，经 `TypertRemoteService` + `@Remote` 向客户端提供 standby 操作接口和事件流。
2. 经 `defineTool` 注册 `codex_standby_*` 工具族，工具直接调用 supervisor，不经过 `ctx.subagents`。
3. 经 `dsh.client` 声明与 `exports["./client"]` 提供 standby 面板，注册到官方客户端座位。

主 agent 的工具调用和用户在面板的操作进入同一个 `StandbyService`，所以每个 standby 只有一条执行路径。

`0.2.0-rc.2` 的 `prepareContinuable` 返回初始化数据，后续由 continuation manager 创建 DSH Agent；它不提供外部 provider 的 turn/resume/dispose 驱动钩子，`ctx.agents` 也没有第三方 provider 槽，因此不能用该方法或该服务直接实现本产品。未来上游出现合适的外部生命周期契约后，再新增原生桥接层。

```text
DSH 主 agent 工具调用 ─┐
                      ├─ HostAdapter ─ StandbyService ─ AgentController
Desktop standby 面板 ──────┘      (Remote)          │                 │
                                         Repository          CodexTransport
                                               │                 │
                                        私有本地日志      ctx.subprocess 托管进程
                                               │                 │
                                          EventProjector ← JsonRpcLineTransport 事件
                                               │
                                      UI 订阅 / 按需结果查询
```

| 模块 | 责任 | 禁止承担的责任 |
| --- | --- | --- |
| `HostAdapter` | 实际宿主身份、工具注册、官方 seam 绑定、工作区权限、宿主生命周期 | 猜测父会话、绕过工具策略、注册 subagent provider |
| `StandbyService` | 业务命令、归属校验、请求去重、结果领取与归档；`@Remote` 暴露面 | 直接解析 stdout、拼装 UI |
| `AgentController` | 每个 standby 一个串行状态机、队列、进程容量、目录占用、恢复 | 修改 Codex 原生存储格式 |
| `CodexTransport` | 基于 `JsonRpcLineTransport` 的握手、方法调用、事件与 server request 解码 | 自写 framing/RPC 关联、决定业务是否完成、自动批准 |
| `Repository` | 日志追加、快照、映射、请求索引、游标和迁移 | 发起模型请求 |
| `EventProjector` | 协议事件转换为有序公开事件和可读快照 | 推断隐藏思维或伪造进度 |
| `ApprovalBroker` | 待处理请求绑定、用户答复、失效和审计 | 接受模型提供的用户身份 |
| `ClientPanel` | 经官方 seat 的列表、时间线、输入、队列、审批、断线恢复 | 直接访问 Codex 进程或凭证、导入其他插件运行时值 |

`HostAdapter` 的这些名称是内部抽象。具体 DSH 导出及签名在 G0.2、G0.3、G0.8 后记录在 `compatibility/host-0.2.0-rc.2.md`，其余模块不得依赖宿主私有实现。

### 4.2 进程模型

- 每个激活 standby 拥有独立 app-server 进程；standby 之间不共享可变 wire 状态。
- 使用包内固定 `@openai/codex@0.153.4` wrapper 和平台载荷，经 `ctx.subprocess.spawn()` 启动。`argv` 使用数组，禁止 `shell: true`；`stdio` 为 `{ stdin: 'pipe', stdout: 'pipe', stderr: 'pipe' }`。
- 子进程环境先经 seam 的凭证清洗（去除 `KEY`/`PASSWORD`/`SECRET`/`TOKEN` 形状及全部 `DSH_*` 变量），再叠加受信配置允许的显式 `env`；`undefined` 表示删除。
- stdio 承载协议；不开放 TCP/WebSocket 服务端口。
- `HOME`/`CODEX_HOME` 来自受信宿主配置，创建时记录其配置身份指纹；禁止在每条模型消息中改变。
- 默认最多 2 个存活 Codex 进程。空闲进程超时释放；容量不足时先回收空闲进程，再将待执行 turn 留在队列。
- 终止只使用托管句柄的 `terminate()`，随后 `waitForExit()`；终止梯级的 grace 由插件配置（`disposeGraceMs`）控制。禁止按进程名杀死其他 Codex、Node 或 Desktop 实例。

### 4.3 不注册 subagent provider

- 插件不调用 `ctx.subagents.registerProvider()`，不实现 `SubagentProvider`，也不使用 `NO_START_CAPABILITIES`、`settleRunResult`、`subprocessRunHandle`。
- 理由一：`SubagentRun` 是一次性委派，只有一个结果、不能 steer、不能恢复，用完必须 dispose 到进程停稳；`delivery_unknown`、`recovery_required` 等状态无法表达为 `SubagentResult.stopReason`。
- 理由二：`ctx.subagents.start()` 只能由父 agent 发起。面板直接追问没有父 agent，若同时保留 provider 路径，同一个 standby 会有两条执行路径，破坏第 5 节不变量 3。
- 理由三：注册后任何 `dsh-tool-subagent` 配置行都能指向该 provider，会多出 PRD 没有要求的一次性委派入口。
- 仍然复用的部分：`resolveChildCwd` 的目录校验语义、`ctx.subprocess` 托管进程、`JsonRpcLineTransport`。首次任务不复制父会话全文，这一点与官方 Codex provider 的 `inheritsParentContext: false` 相同。

## 5. 身份、数据模型与不变量

以下 TypeScript 为内部契约草案，wire 类型必须由固定版本 schema 生成。

```ts
type AgentId = string & { readonly __brand: 'AgentId' }
type MessageId = string & { readonly __brand: 'MessageId' }
type RequestId = string & { readonly __brand: 'RequestId' }

type ExecutionState =
  | 'idle' | 'queued' | 'starting' | 'running'
  | 'waiting_approval' | 'waiting_input' | 'stopping'
  | 'paused' | 'recovery_required' | 'unavailable'

type TurnOutcome = 'completed' | 'failed' | 'interrupted' | 'unknown'

interface StandbyRecord {
  schemaVersion: 1
  agentId: AgentId
  hostProfileId: string
  parentSessionId: string
  workspaceId: string
  cwdRealpath: string
  name: string
  codexThreadId: string | null
  codexHomeFingerprint: string
  runtimeVersion: string
  lifecycle: 'active' | 'archived'
  execution: ExecutionState
  queuePaused: boolean
  activeTurnId: string | null
  lastOutcome: TurnOutcome | null
  nextEventSeq: number
  revision: number
  createdAt: string
  updatedAt: string
}

interface MessageRecord {
  messageId: MessageId
  agentId: AgentId
  requestId: RequestId
  source: 'human' | 'parent_agent'
  deliveryMode: 'queue' | 'steer'
  text: string
  state: 'queued' | 'dispatch_prepared' | 'submitted'
    | 'steered' | 'completed' | 'failed' | 'cancelled'
    | 'delivery_unknown'
  codexTurnId: string | null
  enqueuedSeq: number
}
```

必须保持以下不变量：

1. `agentId` 为插件生成的不可猜测标识；与官方 `SubagentRunId`、DSH `SessionId`、`threadId`、`turnId`、Job id、PID 均不同，不复用官方品牌类型。
2. 一个 standby 只绑定一个原 thread；正常追问、空闲释放和重启恢复不重新分配 thread。
3. 同一 standby 最多一个活动 turn；所有变更通过其串行控制器执行。
4. 归属、cwd 和配置身份在创建时固定；模型参数不能覆盖受信上下文。
5. 创建回执只说明 standby 身份和初始消息已持久接收；只有线程握手完成才标为就绪。
6. turn 结果以匹配 thread/turn 的权威 terminal 为准；进程退出码 0、RPC 返回和最后一条文本均不能独立证明完成。
7. 每次进程启动拥有递增 generation；旧 generation 的延迟事件不得改变新状态。
8. 所有 side-effecting RPC 发出前写入 intent；结果不明确时不自动重放。
9. standby 已归档、父会话已归档或调用者身份与归属不匹配时，拒绝新执行。父会话失去访问权限的情形 v0.3 不单独处理，与官方一致。
10. 任何恢复路径都不得把部分答案或历史快照标为一次新任务成功。
11. standby 身份不得登记进官方 subagent 目录、原生 `list_agents` 结果或原生 continuation 归属图。

实际持久格式还应包含请求内容 hash、调度 intent、终态记录、待处理审批、通知状态和输出截断元数据，不把所有字段挤入单个共享可变对象。

## 6. 插件工具与客户端契约

### 6.1 模型工具

所有工具经 `defineTool` 定义、`ctx.tools.register()` 注册，走宿主正常策略链。`parentSessionId`、`workspaceId`、调用者身份由 `HostAdapter` 从实际调用上下文派生（`exec.agent`、`exec.signal`），禁止接收模型自报值。根插件提供全局业务服务与 Remote；工具作为独立 `dsh-codex-standby/tools` consumer 插件挂在 Agent Preset 行，只注册该 scope 的工具，不提供全局 service，符合固定版 preset activation audit。工具名前缀由该行配置，默认 `codex_standby_`。

| 工具 | 主要输入 | 返回语义 |
| --- | --- | --- |
| `codex_standby_create` | `request_id`, `name`, `prompt` | 稳定身份、初始消息回执、初始化状态 |
| `codex_standby_send` | `request_id`, `agent_id`, `message`, `delivery_mode`，可选 `resume_queue` | 持久接收回执及实际投递状态，不等待最终答案 |
| `codex_standby_list` | 可选 `cursor`, `limit`, `include_archived` | 当前父会话内可访问 standby 的分页摘要 |
| `codex_standby_status` | `agent_id` | 状态、队列、当前 turn、最近结果、待处理事项 |
| `codex_standby_output` | `agent_id`，可选 `turn_id`, `cursor`, `limit` | 指定轮次答案或公开进度分页；未结束明确标 partial |
| `codex_standby_interrupt` | `request_id`, `agent_id` | 停止请求已接受；等待 terminal 才确认停止 |
| `codex_standby_queue` | `request_id`, `agent_id`, `action: pause/resume/cancel`, 可选 `message_id` | 明确队列变更回执；cancel 只用于未提交消息 |

工具描述必须明确：该工具不是官方 `send_message`，只作用于本插件 standby；`delivery_mode` 的 `queue` 语义对应“后续 turn”，`steer` 语义对应“最近步骤边界尽力注入”，与官方词汇一致但实现独立。

归档、恢复归档、人工审批和投递未知后的强制重发操作仅在认证用户 UI 提供，v0.3 不暴露给主模型。`delivery_mode` 默认 `queue`；`resume_queue` 默认 `false`。

所有写命令要求 `request_id`。UI 在首次操作时生成 UUID，重试沿用；模型工具描述要求重试复用请求标识。去重键为 `(hostProfileId, parentSessionId, operation, requestId)`：相同 hash 返回原回执，不同 hash 返回 `REQUEST_ID_CONFLICT`。这只去重相同请求标识，不声称能识别模型用新标识表达的重复意图。

统一写回执至少包括 `requestId`、`agentId`、可选 `messageId`、`accepted`、`deliveryState`、`revision`。失败包括稳定错误码、可读说明和是否需要用户操作；禁止把 raw stderr 作为默认错误文本。

### 6.2 宿主服务与 Remote API

宿主侧业务 `StandbyService` 持有持久层和执行控制器；公开 `CodexStandby` facade 继承 `TypertRemoteService`，命名空间为 `codexStandby`，方法用 `@Remote` 标注。客户端经 `ctx.remote.codexStandby.<method>()` 调用，得到 `RemoteResult<T>`，按 `code` 分支而不是 `instanceof`。

暴露的方法族：

- 列表、standby 快照、事件分页及从游标订阅事件。
- 与工具同语义的创建、发送、停止和队列控制。
- 用户专属的名称修改、审批答复、待核对消息处置、归档与恢复。名称修改使用 request id 去重，仅更新显示名称，不改变归属和 thread。
- 按父会话权限过滤的待处理通知列表和结果领取。

约束：

- 查找参数（父会话/standby 标识）只能占顶层参数位；支持协作式取消的方法把 `signal: AbortSignal` 放最后一位。
- 失败经 `RemoteError` 代码表表达：`codexStandby/<reason>`；禁止自建错误类家族或退出映射函数。
- 输入在宿主边界执行运行时校验。分页默认 50、上限 200；文本消息默认上限 64 KiB UTF-8。游标必须绑定 standby 和存储世代，拒绝跨 standby 游标；读取接口同样需要鉴权。
- 网关已有的 `gateway/bad-request`、`gateway/cancelled`、`gateway/internal` 直接复用，不复制。

事件订阅：

- 用 `@Remote({ mode: 'stream' })` 暴露 `events(agentId, afterSeq, signal)`。首帧是 `ready`，携带当前高水位；随后回放 `seq > afterSeq` 的事件并持续跟随。首帧与订阅注册在同一个同步步骤内完成，回放和跟随之间不留缺口。
- 客户端用 `ctx.remote.$stream({ open, ended, carrierFailed })` 监督该流。载体丢失后由它在下一个连接世代重开，`open` 每次带上面板本地的最新 `seq`。通道本身不回放，续接完全由本插件的游标负责。
- 不使用 `ctx.remote.$on`：它的键是应用固定白名单，插件事件不会被转发，普通通知断线后也不回放。
- 客户端 `cancel` 会经 `signal` 到达宿主方法，方法必须据此释放订阅。

### 6.3 客户端面板挂载

- 包 `package.json` 声明 `dsh.client`：`platform: 'web'`，`inject` 至少包含 `@deepseek-ai/dsh-client-ui-slots`、`@deepseek-ai/dsh-api-gateway`、本插件 Remote 命名空间与所需 seat 服务。
- 浏览器产物必须是 `window.__ModuleLoader__.load({ id, factory(require) { ... } })` 形式的 loader factory，不是 ESM 导出；`exports["./client"]` 指向该产物。
- 只可 `require` 官方基线模块（`react`、`react/jsx-runtime`、`react-dom`、`@deepseek-ai/cordis`、`dsh-client-store`、`dsh-client-ui-slots`、`dsh-client-ui-primitives` 等）；其他模块必须在 `dsh.client.external` 声明，且禁止用它获取其他 feature 插件的值。
- 面板注册到 `main`（keyed root 面板，经 `ctx.layout.selectPanel` 激活）或 `sidebar.right.pane.tab`；不得导入官方 subagent UI 的组件，也不得假设存在 URL 路由注册表。
- 本插件的客户端入口自行 `ctx.remote.$mount()` 自己的 `/remote` 贡献，因为该命名空间不在应用的 `dsh-api-remotes` 装配内。贡献由 `@deepseek-ai/dsh-typert-generator` 的同版本输出提供，不手写描述符。
- 挂载后经 `ctx.remote.codexStandby.<method>()` 调用；断线经 `ctx.connection` 世代信号与 `connection/reset` 刷新。

### 6.4 结果与通知

以 `(agentId, turnId, terminalRevision)` 生成稳定 completion id，终态落盘时同步记录待领取通知。UI 通知从该记录投影，不依赖一次瞬时推送。

父模型自动通知使用实际公开且经验证的宿主投递接口。没有接口或父 agent 不可投递时，记录 `pending`，由 `status`/`output` 返回，不能伪造用户消息或修改父会话日志。原生 continuation manager 的结算通知只服务 continuable DSH 子 agent，本插件不得借用或伪造其来源类型。

投递请求成功只代表宿主接受，不代表父模型已读。通知发送后确认丢失时，不盲目重发；保留投递待核对状态和 completion id，用户仍能读取结果。跨两个持久系统不承诺 exactly-once。

## 7. 线程与 turn 生命周期

### 7.1 创建

1. 鉴权、解析工作区真实路径，获取 profile 单写者锁。
2. 持久保存 standby 身份、初始队列消息和请求去重记录，返回接收回执。
3. 等待进程容量与工作目录占用许可，经 `ctx.subprocess` 启动固定载荷并完成 `initialize`/`initialized` 握手。
4. 写入线程创建 intent；调用非临时 `thread/start`，`ephemeral` 明确为 `false` 或使用 schema 已确认的持久默认值。
5. 验证响应确为持久线程，将 `threadId` 与 standby 原子记录。
6. 准备首轮 intent，再提交 `turn/start`；收到已知 turn 事件和响应后建立关联。

线程创建响应丢失时，记录初始化需要核对，不能无条件再次 `thread/start`。必要时允许用户确认创建一个新的 standby；原创建记录保持可追溯。

### 7.2 追问与队列

- 所有消息先保存，再调度。已提交远端且结果未知的记录阻止 standby 继续派发队列。
- 空闲 standby 有有效进程时直接向原 thread 启动新 turn；无进程时先握手并 `thread/resume`。
- Queue 为 FIFO，一条队列消息对应一个新 turn；v0.3 不自动合并用户消息。
- 正常完成可以派发下一条；失败、中断、等待核对或宿主退出暂停队列。
- 暂停状态下的新消息默认仍入队。只有用户明确恢复或已授权调用携带 `resume_queue: true` 才恢复派发。
- 队列未满也不能绕过目录占用和容量控制；默认每个 standby 最多 100 条未处理消息，超限拒绝新接收。

### 7.3 Steer

在串行控制器内读取活动 `turnId`，将其作为目标绑定；如 wire schema 有 `expectedTurnId`，必须设置。等待输入或审批时，不允许 steer 冒充对 pending request 的答复。

| 情况 | 处理 |
| --- | --- |
| 没有活动 turn 且无暂停/未知操作 | 保存为下一轮队列，并返回实际 mode 为 queue |
| 活动 turn 接受 steer | 记录注入回执，关联同一 turn；后续结果归于该 turn |
| 已确定因 turn 结束而未接受 | 记录明确拒绝事实后转为 queue，不丢失原消息 |
| 服务明确拒绝其他原因 | 返回失败及可操作原因，不擅自改为 queue |
| 发出后连接断开或超时 | 记录 `delivery_unknown`，禁止自动转 queue 或重发 |

“已注入”表示协议接收输入，不证明 Codex 已按要求完成修改。若同一 turn 有多个已确认 steer，它们共享该 turn 终态，不生成多个虚假的独立结果。该语义与官方“运行中的目标在最近步骤边界接收、空闲目标启动新 turn”一致，但由本插件调度器实现。Codex 在最近步骤边界接收这一点已由产品确认；`turn/steer` 的 wire 字段和回执仍按 G0.5 取证。

### 7.4 中断

中断 intent 落盘后调用 `turn/interrupt`，立即暂停队列。RPC 成功只将状态保持为 `stopping`；匹配 terminal 后才能记为 `interrupted`。若在竞争中收到正常 completed，保留真实 completed 结果并保持队列暂停。暂停时保留未领取队列，这一点与官方 `interrupt` 的 `keepInbox` 相同。恢复条件不同且更严格：官方在下一次发送唤醒时即恢复 FIFO；本插件按 7.2 处理，只有用户明确恢复或调用携带 `resume_queue: true` 才恢复派发，普通新消息只入队。

默认 5 秒未确认则读取可核对状态；仍无权威结论时，经托管句柄 `terminate()` 终止该 standby 的进程范围并 `waitForExit()`。进程停止不等于远端 turn 已正常关闭，记为 `recovery_required`。不得在返回“停止成功”后仍留有未管理的自有后代进程。

### 7.5 空闲、归档与宿主退出

- 默认空闲 10 分钟可释放进程；仅在无活动 turn、无 pending request、无待发消息和无未知操作时释放。
- 归档是插件本地生命周期变化，保留原 Codex thread。v0.3 不自动调用上游递归 archive/delete，避免改变其他客户端历史。
- 归档前停止活动轮次并确认状态，明确取消或保留暂停队列；存在未知执行结果时拒绝完成归档。
- 插件停用、卸载、重载或 Desktop 退出时，先关闭接收，再持久暂停队列、尝试中断活动 turn、终止自有进程并刷新日志。不承诺任务跨插件重载存活。
- 主 agent 本轮结束与子任务生命周期分离；创建/发送操作返回后，其调用信号不继续拥有 standby 的整个生命周期。
- 调用信号在接收前取消则不得接受消息；接收后取消只停止等待回执，不撤销已持久任务。回执遗失可用原 request id 查询。
- 父会话归档后冻结其全部 standby 并停止正在执行的任务。standby 运行不阻止归档：插件不注册 `workspace/session-activity` 监听器。
- 归档有两条路径，都必须覆盖。带 `stopActivity` 的归档会派发 `workspace/session-stop`，插件收到后立即按 7.4 停止。默认归档在没有其他提供方报告活动时直接落盘，不派发 stop，注册表没有专用归档变更事件；底层公开 `domain/changed` 的存在不作为插件依赖。插件因此在每次派发 turn 前、每次接受写命令前读取 `ctx.workspaceRegistry.archivedSessionIds`，并在有活动 turn 时以独立定时器按 `archiveCheckIntervalMs` 核对，事件批次可额外触发检查。静默 turn 也必须受此时间界限约束。
- 归档触发的停止不等待 turn 收敛即冻结归属；后续 terminal 照常落盘。父会话取消归档后 standby 解冻，队列保持暂停，由用户明确恢复。
- 父会话失去访问权限的情形 v0.3 不单独处理，与官方一致。上述接口需在 G0.10 证实；不可用时按 G0 记录缺口并给出受控降级路径。

## 8. 状态机与资源调度

执行状态由持久事实推导，不能由 UI 自行标记成功。

| 当前状态 | 事件 | 下一状态及动作 |
| --- | --- | --- |
| idle | 接收 queue | queued；容量就绪后 starting |
| starting | thread 就绪且 turn 已接受 | running |
| running | 明确待审批/待输入请求 | waiting_approval / waiting_input |
| waiting_* | 用户答复被协议接收 | 回到活动执行状态，继续等待真实事件 |
| running / waiting_* | 请求停止 | stopping，queuePaused=true |
| 活动状态 | 匹配 completed terminal | 记录结果；无暂停则 idle 或 queued |
| 活动状态 | failed/interrupted terminal | paused，保留失败或中断结果 |
| 任意非归档状态 | wire 丢失、未知投递或存储不可靠 | recovery_required；停止派发 |
| paused | 明确恢复队列 | idle 或 queued |
| recovery_required | 核对完成且用户选择继续 | paused；后续显式恢复 |
| 任意状态 | 版本、认证或目录不可用 | unavailable，并保留原状态恢复依据 |

多个 pending requests 用独立集合记录；一个审批结束时不得掩盖仍在等待的另一个请求。`lastOutcome` 与执行状态正交，`idle` 不等于最近任务成功。

每个 profile 一个写宿主、每个 standby 一个串行 actor。目录占用键是经符号链接解析后的 cwd，permit 在 turn 真正静止及其托管执行后代清理后释放；权限等待期间仍占用。同目录各 standby 按可派发消息的全局接收序排队，避免长期占用饿死其他 standby。

插件无法强制 DSH 主 agent 或 IDE 遵守该占用锁。不得在说明中将插件内互斥宣传为整个工作区的写入隔离。

## 9. 协议、事件与实时展示

### 9.1 Wire 规则

- 使用 `@deepseek-ai/dsh-sdk-protocol` 的 `JsonRpcLineTransport` 承载 stdio；禁止自写 JSONL framing、分片重组和 RPC 关联。
- 传输层负责请求、响应、notification 和 server request 的分派；本插件只实现产品方法、线程/turn 关联、审批应答与终态选择。
- 每条可归属事件检查 thread/turn/item/generation；不相关事件不得更新其他 standby。
- `initialize` 成功后才能发送 `initialized` 和业务请求，避免握手竞争。
- 不设单帧上限，与官方 `JsonRpcLineTransport` 一致。Codex 产出的大文件直接写入工作区路径；事件、日志和缓存只保留路径、大小、摘要等元信息，保留限额见 9.3。传输层缓冲由单帧大小决定，G0.5 记录实际观测到的最大帧。
- 未识别 notification 记录脱敏诊断并忽略；未知 server request 返回协议兼容的 unsupported 错误或安全取消，并中止无法继续的 turn，禁止默认批准。
- 不修改或直接写入 Codex 原生 JSONL、SQLite、认证文件；历史和恢复通过受支持 RPC 完成。

### 9.2 公开事件模型

每条归一化事件包含 `eventId`、`agentId`、单调 `seq`、generation、可空的 thread/turn/item 关联、接收时间和类型。类型包括：

`message.accepted`、`message.delivery`、`agent.state`、`assistant.delta`、`assistant.completed`、`command.started`、`command.output`、`command.completed`、`tool.activity`、`file.changed`、`approval.pending`、`approval.resolved`、`turn.terminal`、`recovery.required`、`output.truncated`。

实际 wire 方法名由生成 schema 映射。事件中的公开消息不推导为隐藏 reasoning。文件事件只证明 Codex 报告了变更；独立 diff 属于 P1，不伪造改动验证。

### 9.3 持久、订阅与背压

- 事件先追加到日志，再发布给 UI；允许最多 200 ms 合并批次，批次确认后才推进可回放游标。
- 用户消息回执、发送 intent、身份映射、审批答复 intent 和 terminal 必须在返回成功或发出副作用前完成持久提交。
- 客户端携带 `afterSeq` 经 6.2 的流式 Remote 订阅。服务在同一一致性边界获取高水位、注册增量订阅并回放历史，避免快照与订阅之间丢事件。
- 客户端按 `(agentId, seq)` 去重；历史恢复事件标记 `recovered`，不伪装成原始实时事件。
- 每 item 输出默认保留 1 MiB、每 turn 展示输出默认 20 MiB，超出部分产生明确截断事件，事件携带原始大小和可用的定位信息（文件路径或 item 标识）。用户输入、最终答案和 terminal 单独保存，不因输出限额被丢弃。
- 慢客户端使用有界队列。超过预算则断开订阅并要求按游标重连，不阻塞 Codex 读取，也不无限增长内存。
- 前端时间线采用窗口渲染；Markdown 和代码输出转义，禁用原始 HTML 执行，文件跳转须经宿主路径校验。

### 9.4 结果选择

只有匹配的 `turn/completed` 决定终态。完成轮次优先采用 phase 为 final_answer 的完整 agent message；兼容版本缺少 phase 时按已验证的 fallback 选择（固定载荷的实际回退是 phase 为 `null` 的最新消息），并记录选择依据。

失败或中断保留部分答案但明确 `partial=true`。正常 completed 却无可用最终文本时保留原始完成事实，同时返回 `EMPTY_FINAL_OUTPUT`，不得制造答案或用上一轮答案填充。

## 10. 存储、一致性与恢复

### 10.1 存储位置和布局

使用实际 Profile 的私有插件数据目录；不在工作区存放凭证、调度数据库或用户执行历史。`0.2.0-rc.2` 公开 `ctx.profileContext.dir`，没有已证实的专用 plugin-data getter。本插件约定 `<profile-plugin-data> = join(ctx.profileContext.dir, 'plugin-data')`，最终存储为 `join(ctx.profileContext.dir, 'plugin-data', 'codex-standby')`；这是插件定义的派生路径，不是宿主既有 API。缺少实际 Profile context 时拒绝启用执行服务，不能回退硬编码用户目录。Profile 身份由实际 Profile 目录的 realpath 派生，绝对路径不进入客户端。

```text
<profile-plugin-data>/codex-standby/
  store-lock/
  agents/<agentId>/
    journal.jsonl
    snapshot.json
  recovery/
  migrations/
```

v0.3 优先使用 Node 文件能力和追加日志，不为该插件额外引入数据库服务。目录权限 POSIX 为 0700、私有文件为 0600；Windows 发布前补充等价 ACL 验证。

日志为权威来源，snapshot 为可重建缓存。一个写事务包含业务变更、对应请求去重结果及事件序列范围，写入为带版本和校验信息的一条完整记录；持久成功后才能返回回执。持久提交包含文件 fsync；首次创建文件或原子替换后同步所属目录，避免将仅在页缓存中的写入当作持久承诺。snapshot 使用同目录临时文件、flush 和 atomic rename，不能通过部分写入覆盖现行快照。

该存储独立于 DSH 会话存储和 Codex 原生存储；不得写入或改写 DSH session 格式来承载 standby 历史。

### 10.2 单写者约束

v0.3 仅支持一个宿主写入同一 Profile 插件存储。采用可验证的原子排他锁，记录宿主实例和存活身份；单纯时间过期不得抢走活跃锁。第二实例拒绝启用执行服务。

如需清理遗留锁，必须先证实原持有者已退出；无法证实时提示用户关闭另一个实例。文件锁不是跨机器分布式租约，v0.3 不支持网络共享存储并发。

### 10.3 崩溃点处理

| 崩溃位置 | 恢复行为 |
| --- | --- |
| 请求尚未持久提交 | 不承诺接受；相同 request id 可以重试 |
| 消息已保存，未写发送 intent | 保留排队；重启后仍暂停，待显式继续 |
| intent 已保存，无法证明是否发出 | 按可能已发送处理，进入 delivery_unknown |
| RPC 已发出，响应丢失 | 通过原 thread 读取核对；不自动重发 |
| turn 已确认，terminal 尚未本地保存 | 读取原 thread 已知 turn，合并可证实的终态 |
| terminal 已保存，通知未发送 | 恢复待领取结果，按通知状态处理 |
| 日志尾部部分写入 | 保留损坏尾部到 recovery，再截至最后完整已校验记录；不丢弃已确认事务 |
| 中间记录损坏或未知 schema | 冻结该 standby 并提示恢复；不跳过记录继续执行 |

读取核对优先使用已保存 threadId/turnId 和可证实的协议事件。仅凭消息文本相同或“看起来像同一任务”不能证明远端接受了该消息。`thread/read` 无法恢复的中间输出允许出现明确历史缺口，不声称完整回放。

线程创建响应遗失、steer 回执遗失等无法唯一核对的情况，需要用户决定是否创建新 standby 或重新发送。重新发送创建新的 request/message id，并关联旧未知记录；界面说明可能存在已发生的副作用。旧记录不得伪改为从未执行。

### 10.4 启动恢复

1. 验证存储与 schema、取得单写锁、重建索引。
2. 显示已保存列表，所有遗留队列置为暂停。
3. 将未清洁关闭的活动记录转为需要核对；不直接恢复推理。
4. 用户请求核对或继续时经 `ctx.subprocess` 启动受控进程，验证 Codex Home 指纹和原 cwd，再读取/恢复原 thread。
5. 缺少认证、thread 或目录时返回明确错误，保留映射。
6. 核对后的新工作只由明确发送或恢复操作触发，不由 UI 打开、状态轮询或通知点击触发。
7. 恢复过程不注册、不触发官方 continuation manager，也不把 standby 历史写入原生子 agent 目录。

schema 迁移必须带版本，先保存可恢复副本，完成校验后切换。新版本不得静默把旧数据解析为空列表；降级遇到新 schema 应保留文件并拒绝写入。

## 11. 权限、审批与敏感数据

### 11.1 权限来源

- 工具调用先经过 DSH 工具策略链（`tools/pre-execute` → guards → `tools/execute` → `tools/post-execute` → `finalizeContent`），再由插件验证归属与 workspace 授权。外部 Codex 采用其自身权限系统，不能声称自动继承 DSH Auto 审查。
- 显式配置工作区写入 sandbox、按需审批和人工 reviewer：固定 `0.153.4` schema 的 `thread/start` 与 `thread/resume` 使用 `sandbox: 'workspace-write'`、`approvalPolicy: 'on-request'`、`approvalsReviewer: 'user'`，并核对返回配置。省略 reviewer 可能继承原生 auto-review，不能保证审批交给用户。不得因原生配置较宽而省略边界，也不得沿用官方插件的 `never` / `dangerously-bypass-approvals-and-sandbox` 默认。
- cwd 必须来自已授权工作区并解析 realpath；检查符号链接、路径穿越和目录变动，执行前再次确认。
- 所有用户答复通过认证 UI Remote；宿主侧要求存在 `ctx.invocation` 且 `invocation.peer === ctx.connection.operator`，直接调用缺少 invocation 时拒绝。模型工具不暴露批准入口，也不接收 `approved=true` 或调用者提供的身份字段。operator 是宿主认证连接的 principal，不提供浏览器点击来源证明；可信的已安装插件不属于模型伪造审批的对抗边界。
- Codex 原生 skills/MCP 仅按其实际配置可用；不自动把 DSH 插件和连接器权限复制过去。

### 11.2 审批关联

`ApprovalBroker` 为每个请求保存 agentId、threadId、turnId、插件 request token、generation、对象范围、可用决定和状态。固定版 `JsonRpcLineTransport.onRequest` 只暴露 `(method, params)`，不公开 wire RPC id；插件为每个 handler 调用创建唯一 token，并绑定该调用唯一的待答复 Promise。wire id 关联和返回仍由官方 transport 完成，不读取内部字段或自行分帧。持久 token 只用于本地审批身份，不声明为 wire RPC id；重启后原 handler 已不存在，答复失效。批准必须匹配仍有效的请求及当前 generation，只允许该请求已给出的决定。

用户答复先写 intent，再回复对应 server request。重复点击返回原状态；结果不明确时核对，不默认第二次批准。turn 结束、进程断开或请求被清理后将其标为失效，旧 UI 答复拒绝执行。

命令/文件审批为 P0。其他 server request 按 G0 的 allowlist 处理；不支持的表单、URL 交互或权限请求返回明确取消/拒绝，不自动打开未验证 URL。审批等待无自动批准定时器，用户可停止任务。

审批通道完全由本插件承载：

- 请求作为 `approval.pending` 事件经 6.2 的事件流到达面板；答复经 `codexStandby` Remote 的用户专属方法回到 `ApprovalBroker`。
- 不调用 `ctx.approval.request()`，不监听也不应答 `approval/request`，不写 `approval/asked`、`approval/decided` 到任何 DSH 会话日志。
- 决定值使用固定 schema 的 Codex 原生选项，不折叠为 DSH 的四种结果。固定版 command/file 审批请求没有 `availableDecisions` 字段；面板依据对应响应联合类型列出 `accept`、`acceptForSession`、`decline`、`cancel`，amendment 仅在请求给出具体提案时提供。如未来或兼容请求显式给出 `availableDecisions`，只能取其与固定 schema 可用选项的交集，不从请求外构造额外权限。
- 父会话的 DSH 审批策略（`ask`/`never`）和 ACP 自动化应答者不作用于 standby 审批。
- 面板可以复用官方 UI primitives 的样式，但不复用官方审批运行时。

### 11.3 凭证与日志

- 认证使用 Codex 原生配置；插件不读取并展示 auth 文件，不把 token 作为工具参数、URL 或 argv 值。
- 子进程环境先经 `ctx.subprocess` 的凭证清洗，再叠加受信配置允许的环境项；认证所需配置由设置或原生登录提供。
- 日志仅记录版本、关联标识、阶段、稳定错误码和数值状态。raw stderr、协议 payload、命令内容及文件内容不进入默认诊断日志。
- 用户时间线可能包含私有源码和命令输出，应只保存在私有本地目录，并经过归属鉴权展示。自动进入父模型的内容限制为摘要及所请求结果。
- 保留错误 cause 供受限开发诊断，错误展示须脱敏并限制长度；不得以“便于调试”为由记录完整环境。

## 12. 默认配置与错误契约

### 12.1 默认配置

| 配置 | 默认值 | 约束 |
| --- | --- | --- |
| runtimeVersion | 0.153.4 | 精确固定，不随 latest 漂移 |
| toolPrefix | `codex_standby_` | 非空；同一 Profile 内不与其他工具实例冲突 |
| remoteNamespace | `codexStandby` | 与 `@Remote` 命名空间一致 |
| maxProcesses | 2 | 正整数，等待审批的进程也计数 |
| idleProcessTtlMs | 600000 | 空闲且可安全回收才生效 |
| maxPendingMessagesPerAgent | 100 | 达到上限拒绝接收 |
| maxMessageBytes | 65536 | 以 UTF-8 字节计数 |
| eventFlushIntervalMs | 200 | 身份、回执、intent 和 terminal 不能只等批次 |
| interruptGraceMs | 5000 | 超时进入核对/托管终止 |
| disposeGraceMs | 3000 | 托管终止梯级的 grace |
| archiveCheckIntervalMs | 1000 | 有活动 turn 时核对父会话归档集合的最长间隔 |
| rpcAckTimeoutMs | 30000 | 超时不代表远端未执行 |
| defaultDeliveryMode | queue | steer 需明确选择 |
| resumeQueueOnRestart | false | v0.3 固定，不提供自动重放选项 |

模型默认沿用 Codex 原生选择，也可由受信插件设置固定；界面只展示已确认的实际模型，不将配置期望冒充生效值。v0.3 不允许主模型在工具调用中改变模型、环境或 sandbox。

RPC ack timeout 只限制等待确认；没有固定的模型整轮完成超时。长任务保持可观察和可中断，连接空闲不自动判定失败。

### 12.2 稳定错误码

至少提供：`HOST_VERSION_UNSUPPORTED`、`PROTOCOL_UNSUPPORTED`、`RUNTIME_UNAVAILABLE`、`AUTH_REQUIRED`、`ACCESS_DENIED`、`WORKSPACE_UNAVAILABLE`、`QUEUE_FULL`、`REQUEST_ID_CONFLICT`、`THREAD_NOT_FOUND`、`DELIVERY_UNKNOWN`、`APPROVAL_EXPIRED`、`AGENT_ARCHIVED`、`STORE_LOCKED`、`STORE_WRITE_FAILED`、`STORE_CORRUPT`、`PROCESS_EXITED`、`EMPTY_FINAL_OUTPUT`。

Remote 失败使用 `<namespace>/<reason>` 代码，经 `RemoteError` 抛出，并合并进 `RemoteErrorDetailsMap`；网关载体码 `gateway/bad-request`、`gateway/cancelled`、`gateway/internal` 直接复用。错误对象应包含 code、stage、可读 message、可选 retryAfter/operationId 和 `requiresUserAction`；重试许可不等于允许重放有副作用的 RPC。

容量等待和同目录等待属于 queued 原因，不作为失败。

## 13. 代码规范

### 13.1 语言与工程

- 使用 TypeScript strict 和 ESM；客户端采用目标 Desktop 已有 React/组件依赖，避免再引入 UI 框架。
- 宿主依赖按 `0.2.0-rc.2` 的实际公开包和导出建立兼容范围，Codex 载荷精确固定。提交 lockfile，不使用未固定的 git master 依赖。
- 优先复用 Cordis、官方 subagent/子进程 seam、DSH 工具 DSL、客户端 slot 与 Remote API；新增依赖须解决已确认需求并记录理由。
- 不修改用户应用安装目录、原生认证配置和 DSH session 格式；本地其他版本源码只作参考。
- 只导入包公开 exports；生成的协议类型放独立目录，禁止手改生成文件。
- 浏览器产物必须构建为 loader factory 形式；不得产出 ESM `export`。

项目根目录即插件包根目录，目录名与插件名 `dsh-codex-standby` 一致。建议布局如下；源码文件名可因公开接口适配调整，但模块职责保持一致。

```text
README.md            英文项目介绍与快速上手
README.zh.md         中文项目介绍与快速上手
AGENTS.md            项目规则、文档结构与查询指针
log.md               中文开发日志：状态、验收进展、问题排查与解决记录
CLAUDE.md            指向 AGENTS.md 的软链
prd_v<版本>.md        现行需求文档
spec.md              现行技术规范
archive/             被取代的需求与规范版本
package.json         ESM 清单、固定依赖与公开 exports
pnpm-lock.yaml       固定依赖锁
tsconfig*.json        严格宿主/客户端/测试配置
.gitignore           忽略依赖与构建产物
scripts/             *.mjs 构建、生成、类型检查与检查脚本
locale/              en.json、zh.json 元信息
lib/                 构建及 Typert 生成产物（不手改）
src/
  types.ts           共享业务契约、事件和存储事实
  index.ts
  config.ts
  host/adapter.ts
  host/seams.ts
  service/standby-service.ts
  service/remote.ts
  service/agent-controller.ts
  service/scheduler.ts
  protocol/transport.ts
  protocol/adapter.ts
  protocol/generated/
  persistence/repository.ts
  persistence/journal.ts
  events/projector.ts
  approvals/broker.ts
  tools/index.ts
  client/index.tsx
  client/standby-panel.tsx
tests/
  unit/
  integration/
  desktop/
compatibility/       实验脚本与证据；desktop-probe/ 含 package.json、*.ts(x)、*.mjs、cordis.patch.yml；desktop-probe/generated-source/index.ts、types.ts 为生成器读取的探针服务与公开类型源；typert-generation/ 含生成器复现脚本
```

Web 实验复用同版本宿主，脚本放 `compatibility/web-probe/`（`package.json`、`*.mjs`、`cordis.patch.yml`）；宿主包装包不声明 `dsh.client`，生产客户端仅加载一次。结果按时间戳新增，Web 证据不替代 Desktop 专属验收。

Web 操作探针的私有运行记录放 `/Users/mac/.dsh/profiles/standby-dev/plugin-data/web-probe-claims/`，不作为公开实验产物：`action-host-claim-<runId>.json`、`action-claim-<runId>.json` 为稳定的一次性执行记录；`scene-<phase>-<runId>-<timestamp>.json` 保存本次合成 parent、standby、thread、turn、message 和 request ID，供后续只读诊断。目录 0700、文件 0600；校验目录 canonical realpath 后用 `wx` 和 fsync 写入，不覆盖、不重放、不保存 token，公开结果仍只含哈希。

Web 崩溃探针在同一私有目录使用 `crash-host-claim-<runId>.json`、`crash-claim-<runId>.json` 和 `crash-scene-<phase>-<runId>-<timestamp>.json`，沿用 canonical realpath、0700/0600、`wx` 和 fsync 规则；scene 仅保存本次合成对象、request ID、专用 cwd 和进程身份。每次只准备或执行 `before-send` 或 `ack-confirmed`；cwd 从 `/tmp/dsh-standby-crash-<case>-*` 新建并取 canonical realpath，现场保留、不删除或复用。公开结果为 `result-crash-{host,browser}-<timestamp>-<runId>.json`，只保存脱敏事实和哈希。宿主与受管浏览器之间仅通过 stdin/stdout 传递有界、阶段白名单控制消息及 request ID；初始认证 URL 仅走 stdin，不进入 argv、scene 或报告。这是实验控制通道，不解析或代理原生协议。进程枚举只沿本次隔离 Web 宿主的子进程关系进行，不读取全机进程参数；信号只用于核实 cwd、uid、启动身份和 argv 的唯一原生 app-server。业务动作仅走浏览器公开 facade，自有插件 journal 只读；不读取原生 Codex 数据、不添加生产钩子。发送后未确认及外部明确执行的重启验证仍待后续，单场景结果不得标记为 A08 全部通过；OS 已捕获进程退出证据与无法观测生产 `waitForExit()` 的限制分别报告。

### 13.2 类型、命名与边界

- 不使用 `any` 跨越协议和持久边界；接收 `unknown` 后校验，业务域使用判别联合。
- 区分 AgentId、ThreadId、TurnId、MessageId、RequestId 和 generation，避免都以无语义的 `id` 参数传递；不复用官方品牌类型表示插件身份。
- 函数名描述动作和完成语义，例如 `acceptMessage`、`requestInterrupt`、`confirmTerminal`；不要将停止请求命名为 `stopAndFinish`。
- 内部时间存 UTC ISO 字符串，展示使用客户端时区；排序以 seq 为准，不依赖壁钟单调。
- 业务状态变更必须生成日志事实，通过 reducer 投影，不允许多个模块直接覆盖 standby 状态。
- JSDoc 说明公共入口、所有权、取消边界和不变量；不逐行复述代码。

### 13.3 并发和资源

- 每个 standby 一个串行控制器；锁内不等待人工交互或整个模型 turn，仅执行短状态转移和提交动作。
- 每个 Promise 必须有明确 owner 和错误处理；禁止未观察的后台 Promise。
- spawn、timer、订阅、文件句柄和 pending RPC 均注册到可幂等 dispose 的资源范围；托管子进程句柄随范围释放。
- `AbortSignal` 明确区分请求接收、订阅和长期 standby 生命周期，不因父工具返回而误杀持久进程。
- dispose 顺序为停止接收、暂停派发、处置 pending request、尝试中断、`terminate()` 托管进程范围、`waitForExit()`、刷新持久状态、释放锁。
- 使用单调计时器处理时长，定时器必须在 dispose 清除；测试使用可控 clock。

### 13.4 错误处理与可观察性

- 禁止空 catch 吞掉执行或持久失败；允许忽略的清理失败必须保留脱敏诊断。
- 重试只用于可证明安全的读取或未发出的操作；有副作用请求超时统一进入核对路径。
- 日志包含 agentId、generation、operationId、stage，避免散落的 console 输出。
- 统计启动耗时、事件投影延迟、队列长度、进程数、恢复失败、截断和未知投递次数；不采集用户文本作为遥测。
- UI 不显示伪造百分比或无依据 ETA；用实际事件和等待原因解释状态。

### 13.5 Markdown 文档与版本

- 所有 blockquote 每条内容使用独立的 `> - ...`；多主题使用引用空行分组。
- 同用途替代版本出现时立即归档旧版；`prd_v0.3.md` 的替代版进入现行目录，旧版移入 `archive/` 并更新本文件引用。
- 更新同路径 `spec.md` 前保留带版本标识的旧副本，归档不覆盖已有文件。迁移相对链接并验证历史可访问。
- 不因实现细节改变而无故重写产品目标；需求和技术变更应同步维护对应编号及验收。
- 官方接口事实变更时必须同时更新第 2 节、第 16 节兼容记录清单和受影响门槛。

## 14. 测试与质量门槛

### 14.1 自动化验证

| 测试层 | 必测行为 | 对应验收 |
| --- | --- | --- |
| 状态机单测 | queue FIFO、steer 竞争、暂停恢复、重复 terminal、generation 隔离 | A03–A06、A14 |
| 协议单测 | 传输层分派、RPC 关联、乱序到达、未知请求、server request 分类、大帧不丢终态 | A04–A05、A15 |
| 持久故障注入 | 每个提交/发送边界崩溃、磁盘写失败、部分尾记录、schema 升降级 | A07–A08、A14–A15 |
| 安全单测 | 跨父会话、伪造用户、路径穿越、过期审批、请求 id 冲突、日志泄密 | A09、A12、N08 |
| 调度集成 | 同目录串行、不同目录容量、空闲回收、停止不影响其他 standby | A10、N04 |
| 生命周期集成 | 父 turn 结束仍继续；standby 运行不阻止父归档；带与不带 `stopActivity` 两条归档路径都停止并冻结；插件停用、卸载、重载停止任务；托管进程范围清理 | A06、A16 |
| UI 集成 | 历史分页、快照/订阅竞争、断线重连、输出截断、审批和直接输入 | A04–A05、A09、N01–N03 |
| 通知集成 | 终态去重、父不在线、投递确认丢失、待领取结果 | A07–A08、R07 |
| 官方 seam 契约测试 | `resolveChildCwd` 校验、`JsonRpcLineTransport` 分派与关闭、托管句柄 `terminate()`/`waitForExit()`、Remote 代码表、流式 Remote 按游标续接；确认未注册 subagent provider、未监听 `session-activity`、未调用 `ctx.approval` | A13、A17、N07–N09 |
| 客户端挂载测试 | loader factory 产物、seat 注册、`ctx.remote` 调用与错误分支、不导入其他插件值 | A18、N09 |

使用可脚本化的假 app-server 注入故障和 wire 顺序；假进程测试不能代替真实产品测试。存储和资源清理测试必须验证实际状态，不只验证某个函数被调用。

### 14.2 真实 Codex 与 Desktop 验证

- 使用临时测试工作区和用户原生认证，执行 A01–A18。可能消耗模型额度的测试只运行必要次数，不在无授权 CI 中循环使用个人账号。
- A02 使用每次随机生成的标记，证明同一 thread 有上下文；不能让客户端把正确答案再次写入追问。
- A07 必须真正重启应用或宿主进程，而不只是重挂载组件。
- A08 验证 side effect 发生次数与不确定回执，不以“最终拿到答案”代替幂等检查。
- A09 同时测试批准、拒绝、重复点击、断开后旧答复和模型伪造答复。
- A13 同时启用官方一次性插件与本插件，核对工具名、注册身份和 Remote 命名空间无冲突，且 `ctx.subagents` 的 provider 列表不包含本插件。
- A17 逐项核对兼容记录与实际依赖；发现与 2.1“必须采纳”项重复的自建机制即视为不通过。2.1 标为不采纳的接口须有理由记录；turn 级结算、队列、审批关联和恢复属于新增机制，不算重复自建。
- A18 在 GUI 启动且不依赖 shell PATH 的环境验收；确认面板经官方 seat 挂载、断线可重连、未导入其他插件运行时值。
- 记录 macOS 版本、Desktop/Profile/插件/Codex 版本、兼容 schema hash、命令及结果。没有 Windows 证据时不声明 Windows 支持。

### 14.3 发布完成定义

发布前必须通过类型检查、相关 lint、上述自动化测试、固定版本真实协议验证、Desktop 用户闭环、官方 seam 复用审计和 PRD 性能测量，并提供安装、启用、诊断、停用、数据保留和恢复说明。

日志或测试数据不得携带凭证与用户历史。只提交文档或假协议测试通过，不等于持久 Codex 产品已经完成。已通过的检查无需无依据反复运行；有新变更或具体疑点时才扩大验证。

## 15. 需求到实现追踪

| PRD | 主要实现章节 | 关键验证 |
| --- | --- | --- |
| R01–R02 | 5、6、7.1、7.2、10 | A01–A02、A07 |
| R03 | 6.1、7.2、7.3、8 | A03–A04、A14 |
| R04 | 6.3、9 | A05、N01、N03、N06、A18 |
| R05 | 7.4、8 | A06、A08 |
| R06 | 7.5、10 | A07–A08、A15、A16 |
| R07 | 6.2、6.4、11 | A12、A16 |
| R08 | 3、11 | A09、N08 |
| R09 | 4.2、8、11.1 | A10 |
| R10 | 7.5、10 | A11、A16 |
| R11 | 3、12、14 | A13、A15、N07 |
| R12 | 2、3、4.3、6.2、6.3 | A17、A18、N09 |

## 16. 依据与实现前核对清单

已确认的平台事实（访问日期 2026-10-09）：

- [DSH 0.2.0-rc.2 发布](https://github.com/deepseek-ai/deepseek-harness/releases/tag/dsh-v0.2.0-rc.2)：目标发布标签。
- [该版本 Codex 插件源码](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.0-rc.2/packages/subagent/subagent-codex/src/run.ts)：包内启动和一次性线程路径。
- [该版本 Codex 插件协议实现](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.0-rc.2/packages/subagent/subagent-codex/src/wire.ts)：非交互审批应答、方法集合与终态选择。
- [该版本 subagent 类型](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.0-rc.2/packages/subagent/subagent/src/types.ts)：`prepareContinuable` 的数据契约与生命周期所有权。
- [该版本 subagent 服务](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.0-rc.2/packages/subagent/subagent/src/index.ts)：`registerProvider`、continuable 操作与 Remote 接口。
- [该版本 subagent 子系统文档](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.0-rc.2/docs/subsystems/subagent.md)：provider 契约、激活、steer 与归档准入。
- [该版本控制工具](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.0-rc.2/packages/subagent/tool-subagent-control/README.md)：官方工具的接收回执、停止和归属语义。
- [该版本客户端模块文档](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.0-rc.2/docs/subsystems/client-modules.md)：`dsh.client` 扫描与 loader factory 产物。
- [该版本 Remote API 指南](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.0-rc.2/docs/cookbook/adding-a-remote-api.md)：宿主服务与客户端调用契约。
- [该版本 API Gateway 说明](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.0-rc.2/packages/api/gateway/README.md)：流式 Remote、`$stream`、`$mount`、`$on` 与重连行为。
- [该版本 API Remotes 说明](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.0-rc.2/packages/api/remotes/README.md)：转发事件白名单与不回放限制。
- [该版本用户审批子系统文档](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.0-rc.2/docs/subsystems/approval.md)：`approval/request` 的轮次要求、结果词汇与审计事件。
- [该版本工作区子系统文档](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.0-rc.2/docs/subsystems/workspace.md)：归档准入、`session-activity` 与 `session-stop` 的派发条件。
- [该版本传输层实现](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.0-rc.2/packages/sdk/protocol/src/transport.ts)：`JsonRpcLineTransport` 的分帧与缓冲行为。
- [OpenAI App Server 官方文档](https://learn.chatgpt.com/docs/app-server)：协议架构和线程/轮次模型；具体字段受本规范 G0.5 限制。
- 本机证据：Desktop `0.2.0-rc.2` 应用包内 `@deepseek-ai/dsh-subagent@0.2.0-rc.2`、`@deepseek-ai/dsh-agent@0.2.0-rc.2`、`@deepseek-ai/dsh-subprocess@0.2.0-rc.2`、`@deepseek-ai/dsh-client-ui-subagent@0.2.0-rc.2` 的运行时与 JSDoc；npm `@deepseek-ai/dsh-subagent-codex@0.2.0-rc.2` 包内容。
- 本机实验：[compatibility/host-0.2.0-rc.2.md](compatibility/host-0.2.0-rc.2.md) 的 Remote 推送最小实验（2026-10-10），8 项检查全部通过。

实施前必须产出下列兼容记录，它们是工程任务而不是等待用户选择的产品偏好：

1. 目标 Desktop Profile、插件安装入口（`dsh plugin --profile <name> add` 或等价 bundle patch）及公开客户端 seat 清单。
2. 固定 0.153.4 schema、方法 allowlist、审批请求字段和所有实验 opt-in。
3. 原 thread 持久恢复、实时输出、steer 竞争及托管进程验证。
4. `resolveChildCwd`、`JsonRpcLineTransport`、`ctx.subprocess` 的符号清单与行为假设；确认未注册 subagent provider。
5. `TypertRemoteService` + `@Remote` 命名空间、流式事件方法、客户端 `$mount` 与 `$stream` 调用点、Typert 生成产物和错误代码表。
6. `workspace/session-stop` 与 `ctx.workspaceRegistry.archivedSessionIds` 的可用性、两条归档路径的停止时延与降级路径；父 agent 通知接口不可用时按 6.4 待领取路径交付。
7. 私有存储目录、排他锁实现、版本迁移和可恢复卸载行为。

若 G0 发现 P0 无法由该版本公开扩展接口实现，应记录具体接口缺口及已验证替代路径，再调整设计；禁止在文档外悄悄修改应用包或把缺失功能称为已完成。
