# 宿主兼容记录：DeepSeek Harness Desktop 0.2.0-rc.2

| 项目 | 内容 |
| --- | --- |
| 对应规范 | [../spec.md](../spec.md) 第 2、3 节 |
| 对应需求 | [../prd_v0.3.md](../prd_v0.3.md) R12 |
| 状态 | G0.1–10 最小接口闭环取证完成，M1 验收进行中；A01 公开模型调用、A02/A06 场景、A04 公开 RPC、A11 两轮综合场景及 A14 通过；A12 合成跨父场景通过、完整范围待完成，A07 仅 prepared；工具 output 缺首段仍待定位，其余边界见[当前状态](#current-m1-evidence) |
| 最近更新 | 2026-10-11 |

本文件登记 spec 第 3 节各 G0 门槛的证据。每条记录写明：验证对象、方法、结果、未覆盖范围。没有记录的门槛一律视为未证实。

## 目录约定

- `host-0.2.0-rc.2.md`：本文件，按 G0 编号追加记录。
- `<实验名>/`：一次实验的可重跑脚本和带日期的原始结果，例如 `remote-push/`。
- 结果文件命名为 `result-<YYYY-MM-DD>.json`；重跑时新增文件，不覆盖旧结果。
- 证据不得包含真实凭证、私有源码或用户历史。

## G0.9 Remote 通道：宿主到客户端的事件推送（初步证实）

**要回答的问题**：第三方插件自己的 `@Remote` 命名空间，能否把宿主事件实时推给客户端，并在断线后按 `afterSeq` 游标续接。

**结论**：能。流式 Remote（`@Remote({ mode: 'stream' })`）加客户端 `ctx.remote.$stream` 可以承载按游标续接的事件流；`ctx.remote.$on` 转发事件不能用于插件事件。

### 方法

- 运行时：从本机已安装应用包 `app.asar` 的 `dsh/node_modules` 解出的官方包，版本均为 `0.2.0-rc.2`（`dsh-api-gateway`、`dsh-api-remotes`、`dsh-typert-protocol`、`dsh-client-connection`）。
- 组合方式：照官方 `packages/api/remotes/tests/built-lib.e2e.ts` 的做法，在一个 Node 进程里起真实宿主（WebServer、Connection、Typert Registry、Gateway、api-remotes）和真实客户端 bundle（loader factory 产物），两者之间走真实 HTTP 与 `/api/remote.mux` WebSocket。
- 被测服务：一个纯 JS 写的 `codexColleagues` 服务（实验时的命名空间；2026-10-11 起所有名称改为与 standby 对齐，正式命名空间为 `codexStandby`。脚本和结果是当时的运行证据，保留原名不改写），继承 `TypertRemoteService`，含一元方法 `append` 和流式方法 `events(agentId, afterSeq, signal)`。宿主侧没有任何 Typert 生成产物（SRC 模式）。
- 脚本与结果：[remote-push/remote-push-exp.mjs](remote-push/remote-push-exp.mjs)、[remote-push/result-2026-10-10.json](remote-push/result-2026-10-10.json)。
- 环境：macOS 26.6.2，Node v25.8.1（系统 Node；应用内置 Node 包装脚本需要宿主环境变量，未使用）。

### 结果

| 编号 | 检查项 | 结果 |
| --- | --- | --- |
| 1 | 进程内载体：方法仍在运行时，条目逐条到达 | 通过 |
| 2a | WebSocket 载体：宿主每产生一条事件即推到客户端 | 通过；20 条，延迟 0.23–0.81 ms，p95 0.79 ms |
| 2b | 断开物理连接后带 `afterSeq` 重开：只回放缺失条目，再继续跟随 | 通过；`afterSeq=20` 得到 21、22、23、24 |
| 2c | 客户端 `cancel` 帧能停止宿主侧生成器 | 通过；无残留订阅 |
| 3 | 插件自定义 Cordis 事件不会经 `$events` 转发 | 通过；只转发了白名单内的 `schedule/changed`，白名单共 27 项且为应用内固定常量 |
| 4a | 客户端插件运行时 `ctx.remote.$mount()` 自己的命名空间 | 通过；该命名空间不在应用的 `dsh-api-remotes` 装配内 |
| 4b | 一元调用返回 `RemoteResult`，插件错误码原样过线 | 通过；`codexColleagues/bad-message` |
| 4c | `ctx.remote.$stream` 在载体丢失后自动重开，按域游标续接 | 通过；seq 1–10 无缺口无重复，跨 2 个连接世代 |

延迟数字是本机回环、单进程下测得的，只说明通道本身不构成 N01（1 秒内可见）的瓶颈，不能当作产品性能结论。

### 对设计的约束

- 事件订阅必须用流式 Remote，由本插件自己维护 seq 游标和首帧基线；通道本身不回放。
- 不使用 `ctx.remote.$on`：它的合法键是应用编译期固定的白名单，插件无法追加，且普通通知断线后不回放。
- 客户端贡献需由本插件的客户端入口自行 `$mount`。

### 未覆盖范围（仍需在 G0 取证）

- 没有经过真实 Desktop 的插件加载路径：Profile 安装、`dsh.client` 扫描、浏览器页面内运行均未验证。
- 客户端贡献是手写的描述符，形状照抄生成产物。正式实现应使用 `@deepseek-ai/dsh-typert-generator@0.2.0-rc.2`（npm 上存在该版本）的输出，其在第三方包上的可用性尚未验证。
- 宿主侧只验证了 SRC 模式；strict 模式（注册生成的宿主描述符）未验证。
- 未测试慢客户端背压、大条目和多个并发流。

## G0.4/5/6 固定 Codex 载荷、协议与真实恢复（2026-10-10）

### 方法与来源

固定 `@openai/codex@0.153.4` 安装到会话临时目录；macOS arm64 平台依赖是 npm alias `@openai/codex@0.153.4-darwin-arm64`，wrapper 使用包内二进制。官方 `JsonRpcLineTransport`、subprocess/subprocess-local 均来自应用 app.asar 中 `0.2.0-rc.2` 的公开包入口，Cordis 为 `4.0.4`。补充签名源码只用官方 `dsh-v0.2.0-rc.2` tag。没有回退全局 CLI，没有自写 framing、RPC 关联或终止梯级。

实验是在独立 Cordis Context 内装官方 subprocess service，是真实 Codex 但**不是实际 Desktop 插件启动路径**。G0.4 仍待 GUI-managed 同类实验，不能据此签收。复现命令、固定来源和覆盖范围见 [codex-protocol/REPORT.md](codex-protocol/REPORT.md)。

### 结果

| 门槛 / 分支 | 证据 | 结论与边界 |
| --- | --- | --- |
| G0.4 包内载荷 / 环境 | [生成清单](codex-protocol/schema-hashes.json)、[协议及环境证据](codex-protocol/protocol-evidence.json) | wrapper 0.153.4、四组生成退出 0；合成 ambient KEY/PASSWORD/SECRET/TOKEN 与 DSH_* 清洗通过，普通变量保留；真实 GUI 路径待验证 |
| G0.5 TS/Schema | [生成脚本](codex-protocol/generate.mjs)、[协议提取脚本](codex-protocol/inspect.mjs)、[allowlist](codex-protocol/allowlist.json) | 稳定及 experimental TS/schema 共 2,253 文件；7 客户端方法、5 通知、5 server request 保存精确类型与必需键；实验差异明确 |
| G0.5 错误分支 | [恢复结果](codex-protocol/result-2026-10-10-194005.json) | missing thread/read、idle steer、completed interrupt 返回 -32600；连接 experimentalApi false |
| G0.5 active 控制 | [控制结果](codex-protocol/result-controls-2026-10-10-194409.json) | active steer 返回原 turnId；interrupt 返回空对象，终态 interrupted；同份记录的审批部分失败，不能整体标为通过 |
| G0.5 命令与文件审批 | [显式 user 拒绝结果](codex-protocol/result-controls-2026-10-10-194608.json) | 两类 request 实到，均返回 decline；serverRequest/resolved 可见、turn 完成、文件未创建；仅协议拒绝，不是真人 UI 通道 |
| G0.6 真实恢复 | [成功结果](codex-protocol/result-2026-10-10-194005.json)、[恢复脚本](codex-protocol/recovery.mjs) | 持久首轮完成，终止自有进程并 waitForExit，新进程 read 含原 turn、resume 同 thread；未重发随机标记的追问精确召回 |

四组生成文件有逐文件 SHA-256，排序清单总 hash 是 `7abc0bc29553b900bedcfb41938f6938eabcbe026271a1efc5e4db97258969da`。生成 TS 暂存于 `/tmp/dsh-standby-dev/generated`，没有创建产品 src/tests。结果只保存合成文本、thread/turn 的 hash、参数键、投影元数据和错误码；不写凭证、原始私有历史或原始 stderr。

### 安全字段与产品约束

固定稳定 `ApprovalsReviewer` 类型包含 `user | auto_review | guardian_subagent`。本机只传 `approvalPolicy:'on-request'` 的初次探针出现 autoApprovalReview/guardian 事件、没有客户端请求，临时合成文件实际创建；[失败结果](codex-protocol/result-controls-2026-10-10-194409.json) 保留。**人工审批必须显式传 `approvalsReviewer:'user'`，并验证 start/resume 响应仍为 user**；不能假设原生默认配置是人工 reviewer。补测显式 user 后真实命令和文件 request 都到达，脚本只拒绝，没有自动批准。

`thread/start` 的 `ephemeral:false`、`thread/resume` 的 `threadId`、`thread/read` 的 `includeTurns`、`turn/steer` 的 `expectedTurnId` 均在稳定类型中。恢复只按 threadId，不用 experimental UNSTABLE history/path。initialize capabilities 明确为 experimentalApi false、requestAttestation false；直接追问用新 turn，无需主动 user-input 能力。

五类 server request 按兼容表处理：command/file 可支持人工通道（拒绝分支已测）；permissions 明确拒绝授予；tool user input 先失败关闭（稳定生成中仍标 EXPERIMENTAL）；MCP elicitation 取消。其余未知 request 失败关闭，不自动批准。后面三类未触发实际请求，只有固定 schema 证据。

官方 handle terminate/done/waitForExit 只证明托管范围退出；macOS 官方 containment 对逃离进程组/direct-parent 树的后代有弱边界。通知重新序列化 envelope 最大 825 bytes，**原始最大帧未测**，不把该数值当作 raw frame 限制。

### 未覆盖与 Desktop 后续

- G0.4 真实 GUI 宿主启动与清洗仍待最小 Desktop probe；[desktop-recovery.mjs](codex-protocol/desktop-recovery.mjs) 提供 `run(ctx,options)` 直接复用真实 plugin Context，不装子 Context。
- 父任务已确认最小 Desktop probe loaded；面板双向/流事件/真人审批闭环尚未通过，G0.7 不签收。
- Typert generator 与 strict 模式尚未验证；G0.9 原有实验的范围没有扩大到生成器。
- [首个恢复失败结果](codex-protocol/result-2026-10-10-193923.json) 为已完成 turn interrupt 的错误假设保留；修正后成功。核心协议实验共 8 个真实 turn，含所有失败尝试；不自动重发结果不明的有副作用操作。

## G0.6 实际 Desktop 托管进程的持久线程恢复

[实际结果](codex-protocol/result-desktop-2026-10-10-200335.json) 经已安装 Desktop `0.2.0-rc.2` 的插件 Context、`ctx.subprocess` 和公开 `JsonRpcLineTransport` 运行；11 项检查通过。首进程创建持久 thread 并保存随机合成标记，托管范围停稳后第二进程读取原 turn、恢复相同 thread；追问没有再次发送标记，模型准确返回标记。两次 `waitForExit` 都通过，共两个真实 turn。

本次证明进程释放后的原线程恢复；**尚未证明整个 Desktop 重启后的插件存储与队列恢复**。为仅验证文本记忆，实验使用 `approvalPolicy:'never'`、`sandbox:'read-only'`、`approvalsReviewer:'user'`，禁止工具；产品权限仍按 spec 显式 `on-request` / `workspace-write` / `user`，真实审批单独验证。

## G0.9 / G0.7 实际 Desktop 生成产物、strict Remote 与面板

[结果](desktop-probe/result-remote-2026-10-10-2005.json) 由实际 GUI `http://127.0.0.1:19387` 的 headless Chrome 产生。Host 使用 `ctx.typert.register(TYPERT)` 注册同版本生成的描述符，客户端以 loader factory 加载，经 `ctx.remote.$mount(TYPERT_REMOTE)` 后注入自有 Remote 服务。一元 ping 返回 `RemoteResult`；流式 ticks 直接产出 seq 1、2，带游标 2 重开产出 3、4；认证 operator invocation 下的合成 decline 成功。主面板关闭重开、页面刷新后再次进入均通过，无浏览器错误。

[生成器复现](typert-generation/run.mjs) 与 [干净重跑结果](typert-generation/result-2026-10-11.json) 使用 `@deepseek-ai/dsh-typert-generator@0.2.0-rc.2`、固定 tag protocol 源码和公开 Agent/Session 声明的 build-only projects，生成四份 artifacts。Host / consumer strict 检查、运行时导入通过；依赖声明使用 `skipLibCheck`，插件代码仍 strict。

实验中发现：生成客户端贡献依赖 `zod`，外部浏览器包必须将它 bundle，除非已在浏览器 module table 注册。外部 symlink probe 对宿主公开依赖的 Node 解析也需要固定；实验通过公开 package exports 解析同版本 runtime 后绑定真实应用包。macOS `/tmp` 的 canonical root 是 `/private/tmp`，路径映射必须完整使用 realpath，不能做部分字符串替换。正式发布包需正常声明宿主 peer dependencies，不采用本机绝对构建路径。

上述合成结果不单独证明真实审批。后续 [真实审批结果](desktop-probe/result-approval-2026-10-10-200845.json) 已通过 7 项检查：实际 Desktop `ctx.subprocess` 的 Codex 发出命令与文件审批，浏览器面板按钮通过生成 Remote 的 operator invocation 校验，将绑定 thread/turn/request 的 decline intent 写入磁盘后才应答。两个 turn 权威终态均 completed，拒绝的文件不存在，进程 `waitForExit` 成功。仅支持 decline 的实验没有授予任何额外权限；正式产品完整 choices、过期答复、重复点击和 generation 隔离仍需实现验收。实验使用 read-only 来稳定触发文件审批。

审批服务源现保存在 [generated-source](desktop-probe/generated-source/index.ts)，[干净生成复现结果](typert-generation/result-2026-10-11-approval-bridge.json) 覆盖六个方法及 strict consumer；[方法级负测](typert-generation/approval-guard-check.mjs) 证明缺失 invocation 或 foreign peer 会在 handler 前失败，synthetic 路由不会进入 live handler。此前本文件的“生成器/strict/UI 未覆盖”只描述较早单进程实验，本节扩大其已验证范围。

## G0.3/8 原生工具、身份、cwd 与 profile 公开 seam（部分证实）

### 方法与结果

[取证脚本](codex-protocol/native-seams.mjs) 按官方 tag 下载公开源码并保存 SHA-256、关键行号、导出表；从应用解包运行时通过公开包根导入 `resolveChildCwd`、`defineTool`、`ToolRuntime`。独立 Context 挂载官方 SystemPrompt 和 tools service，合成工具注册、schema 可见、返回的精确 disposer 撤销均通过；DSL 正常输入与错误输入校验、父 cwd 缺失/相对/不存在的拒绝分支也通过。[完整结果](codex-protocol/result-native-seams-2026-10-10-195755.json) 共 12 项检查，**没有新增真实 Codex turn**。较早的 [9 项结果](codex-protocol/result-native-seams-2026-10-10-195528.json) 只覆盖 DSL 与路径，没有注册撤销检查。

本实验是固定源码与独立运行时取证，不是实际 Desktop 模型工具调用。第一次扩展注册试验在清理时错误调用 `ctx.dispose()`，返回 TypeError；Cordis Context 没有该方法，修正为每个 plugin Fiber 的 `dispose()` 后通过。实际 `exec.agent` 注入、父会话归档 hooks 与 actual array 的 Desktop 证据由 Desktop probe 单独记录。

### 精确公开签名与实现约束

| seam | 固定签名 / 字段 | 官方来源与边界 |
| --- | --- | --- |
| cwd 解析 | `resolveChildCwd(prefix: string, configured: string \| undefined, parentCwd: string \| undefined): string` | [out-of-process.ts:147](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.0-rc.2/packages/subagent/subagent/src/out-of-process.ts#L147)，经 [包根 re-export:84](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.0-rc.2/packages/subagent/subagent/src/index.ts#L84) 公开；configured 假定已在加载时验证，缺失 parentCwd 必须失败，不回退进程 cwd |
| configured cwd | `validateConfiguredCwd(prefix: string, cwd: string \| undefined): string \| undefined` | [out-of-process.ts:126](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.0-rc.2/packages/subagent/subagent/src/out-of-process.ts#L126)：拒绝空字符串，将相对配置按启动目录解析，再验证存在且可进入 |
| 工具注册 | `ctx.tools.register(definition: ToolDefinition): () => void` | [tools/index.ts:1063](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.0-rc.2/packages/core/tools/src/index.ts#L1063)：全局或调用 agent scope 注册，返回精确 disposer；output schema/render 必需 |
| typed DSL | `defineTool<const S extends ParameterSchemaSpec, const O extends ValueSchemaSpec>(options: DefineToolOptions<S, O>): ToolDefinition` | [schema.ts:554](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.0-rc.2/packages/core/tools/src/schema.ts#L554)，[包根公开导出:66](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.0-rc.2/packages/core/tools/src/index.ts#L66) |
| 参数 / 输出 | `parameters: S`；`output: { schema: O; render(args, value): ContentBlock[] }`；`execute(args: InferArgs<S>, exec: ToolRunContext): Promise<InferValue<NoInfer<O>>>` | [DefineToolOptions:483](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.0-rc.2/packages/core/tools/src/schema.ts#L483)：参数是隐式开放对象的 property map，各项 `required: true`；嵌套/输出 object 要写 `additionalProperties`，不使用 Schemastery schema 代替工具 DSL |
| 工具实际调用者 | `ToolRunContext extends ToolExecution`；继承 `readonly agent?: Agent` 与 `readonly signal: AbortSignal` | [tools/index.ts:326](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.0-rc.2/packages/core/tools/src/index.ts#L326)、[ToolRunContext:418](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.0-rc.2/packages/core/tools/src/index.ts#L418)：无 Agent 时失败关闭；所属父会话不能取自模型提供的 ID |
| 宿主 session 身份 | `agent.id: SessionId`；`agent.session: Session`；`agent.session.header.id: SessionId` | [Agent types:15](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.0-rc.2/packages/core/agent/src/types.ts#L15)、[runtime augmentation:163](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.0-rc.2/packages/core/agent/src/runtime-types.ts#L163)、[SessionHeader:94](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.0-rc.2/packages/core/session/src/types.ts#L94)：**不是 `agent.sessionId`**；CreateAgentOptions 的 `sessionId` 是创建参数 |
| 宿主 working directory | `agent.session.header.cwd?: string` | [SessionHeader:105](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.0-rc.2/packages/core/session/src/types.ts#L105)；官方 [Codex provider:74](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.0-rc.2/packages/subagent/subagent-codex/src/index.ts#L74) 同样从父 session header 取目录 |
| profile 路径事实 | `ctx.profileContext: ProfileContext`；`readonly dir: string`、`cwd: string`、`home: string` | [profile-context.ts:15](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.0-rc.2/packages/boot/app-boot/src/profile-context.ts#L15)、[Context augmentation:32](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.0-rc.2/packages/boot/app-boot/src/profile-context.ts#L32)；类型经 [app-boot 根入口:20](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.0-rc.2/packages/boot/app-boot/src/index.ts#L20) 公开；仅 dsh profile 启动时存在 |

### 未覆盖范围

- `<profile-plugin-data>` 没有已证明的官方专用 getter；spec §10.1 已明确插件派生约定 `join(ctx.profileContext.dir, 'plugin-data')`。真实 Desktop getter 和目录仍待 probe 验证；不以 `process.cwd()` 或固定 home 猜测。
- 脚本直接调用工具定义验证 DSL，并在独立 Context 验证 register/lookup/dispose；没有模拟 Agent 注入来宣称真实模型调用通过，也没有调用用户审批或注册 subagent provider。
- 上述范围只描述独立实验；下节补充实际 Desktop 证据。

## G0.2/3/8 真实工具调用与 G0.10 两条归档路径

[工具上下文结果](desktop-probe/result-tool-context-2026-10-10-201717.json) 使用真实客户端公开 session summary 中唯一 `retainedBy.mainView > 0` 的父会话，经顶层 Agent lookup Remote 解析真实 Agent；服务注册临时只读工具，经 `ctx.tools.execute` 正常调用。`pre → around → body → post → result` 全部观察到，执行体的 Agent、session/header 身份、cwd 可用性及 signal 均为 true；测试不提供策略 override、不伪造 parent token、不修改 preset。关闭重开和刷新后再次成功，工具与监听器在每次调用后撤销。该证据验证真实宿主执行链，并不新增模型推理 turn。

[实际归档结果](desktop-probe/result-actual-lifecycle-2026-10-10T20-17-17-285Z-cb06ce9d.json) 在同一 Desktop Context 中通过公开 SessionPersistence 创建两条全新 header-only 合成父会话，18 项检查通过。默认 archive 不触发 stop hook；100 ms 独立 timer 在持久归档完成后 68.76 ms 发现变化，冻结队列并停止静默的真实托管 Node worker。`stopActivity:true` 的 hook 观察到 getter 和公开 storage domain 已提交；两个托管范围 `waitForExit` 均 true。unarchive 不恢复派发，清理仅留下两个归档的测试记录。

此归档证据包含真实宿主、真实持久化和真实托管范围，但 worker 是合成 Node 进程，父会话没有模型 turn；产品 Codex 控制器和整个宿主重启仍需正式验收。未操作现有用户会话。运行方法为实际插件 runner 的 attempt16，脚本 [actual-lifecycle.mjs](desktop-probe/actual-lifecycle.mjs)。

实际 probe 同时确认 `ctx.profileContext.dir` 存在，以及私有目录可从它派生；无官方专用 plugin-data getter 的结论保持不变。

## G0.4/7 UI 直发与 GUI 环境清洗：M1 入口

[直发真实协议证据](desktop-probe/result-direct-c4c39875-d2fa-47cf-b596-fba0f06a6e9d.json) 与 [浏览器证据](desktop-probe/result-direct-ui-2026-10-10-202032.json) 来自 attempt17。浏览器生成合成随机标记，在面板输入并点击发送，经生成 `directSend` 和 operator guard 到真实托管 Codex。第二次点击只发固定 recall 指令，不携带标记；14 项检查全部通过，两个 completed turn 属于同一 thread，召回 hash 匹配，stderr 为零，托管范围已停止。只用了两轮合成推理，无用户会话内容进入实验。

[环境结果](desktop-probe/result-environment-2026-10-10T20-24-07-815Z-484b46ff.json) 来自 attempt18，两次无害 Node 子进程、18 项检查通过：ambient 合成 KEY/TOKEN/PASSWORD/SECRET 与混合大小写 DSH 前缀被清除，普通 placeholder 保留；显式可信 env 可在清洗后合并。没有读取或修改真实凭证，没有新增推理。源码 hash、固定 tag URL 和实际 `waitForExit` 都在结果中。

G0 最小接口门槛据此通过；进入 M1。该结论限于已记录的小型实验：产品存储锁/迁移、调度器、审批竞争、官方插件共存和完整宿主重启须在 A01–A18 单独验证，不能用 probe 结果替代产品签收。

## M1 公开 transport 审批关联边界

固定版 [RequestHandler 定义](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.0-rc.2/packages/sdk/protocol/src/transport.ts#L14) 仅传入 `method`、`params`；[实际 handler 调用](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.0-rc.2/packages/sdk/protocol/src/transport.ts#L226) 不向插件提供 wire RPC id。产品为每次 handler 调用生成唯一 `requestToken`，将审批记录和该调用唯一的待答复 Promise 关联，官方 transport 继续负责 wire id 与响应分帧。token 是本地身份，不能声称是 Codex RPC id；重启、连接断开和 generation 更替后原 Promise 不复用。

固定 `0.153.4` command/file 审批请求未定义 `availableDecisions`。产品从原生响应联合类型列出四个稳定字符串决定；command 的 execpolicy/network 对象决定仅在该请求提出对应 amendment 时提供，逐项核对原生提案，不扩大前缀或 host/action 范围。文件审批仅使用四个字符串决定。公开 transport 没有 server-request 响应 flush 确认；本地答复完成只记 `reply_prepared`，不伪称服务器已确认。后续终态或连接失效收束旧请求。

## M1 构建完成与产品加载待验收

[生产准备记录](desktop-probe/result-product-readiness-2026-10-10.json)记录完整检查退出码 0：严格宿主、测试、客户端类型检查通过，112/112 自动测试通过，15 项生成 Remote 契约及宿主/工具/客户端产物已建立。根入口移除了未使用的 `tools` 必需注入，随后重建通过。固定版本开发 tarball 已核验所有公开 exports 目标存在，排除开发依赖文件、源码和实验；这不是发布或 Desktop 产品验收结论。

真实 `desktop` Profile 已链接生产开发包，并准备生产根行与只读浏览器验收行。旧基础 probe 和实际 v16 probe 均显式禁用，保留其余用户配置。现有宿主未观察到补丁更新或模块重建后的新执行记录；插件存储目录和认证浏览器子进程均未出现。未取得 live Loader 状态，原因未知，不能记为 HMR 自等死锁或产品初始化失败。

[未认证浏览器尝试](desktop-probe/result-product-browser-2026-10-10T21-04-10-721Z-60420364-36ad-480c-a76f-fcd602dc80c3.json)使用托管的无凭证 origin，挂载超时；它没有通过现有 GUI 认证，因而不能裁决产品激活。下一次正常 Desktop 启动会通过官方 `ctx.connection.authenticatedUrl` 给只读 runner 的 stdin 提供访问地址，地址不进入 argv、日志或结果。当时 agent 会话就在该宿主内，未主动终止或替换它。上述记录描述重启前状态；重启后的真实加载证据见下节，A01–A18 仍须分别验收。

## M1 正常 Desktop 重启后的生产根加载（2026-10-11）

用户完成正常 Desktop 重启后，同一 GUI origin 的监听宿主由 PID 17293 更换为 PID 54549。生产插件建立了 `desktop/plugin-data/codex-standby/` 下的 agents、migrations、recovery 与 store-lock 目录。[公开 Loader 观察结果](desktop-probe/result-product-loader-2026-10-11T03-30-27-561Z.json)确认生产根 `dsh-codex-standby` 未禁用、fiber state 为 2、无缺失依赖或错误；旧 probe 已禁用。目录为空时 glob 不返回目录，先前无文件匹配不能作为未激活的证据。

[首次认证浏览器结果](desktop-probe/result-product-browser-2026-10-11T03-27-05-048Z-476dc191-c56c-4def-b17c-ee3287d438d6.json)观察到生产面板 DOM，但脚本未捕获生产 Context。官方 client module system 从 queue 切到 live 时重新赋值 `load`，覆盖旧观察 wrapper；只读 runner 已修正为跟随赋值并保留生产导出的属性描述符。[修正后的首次重跑](desktop-probe/result-product-browser-2026-10-11T03-30-27-750Z-dc1d54eb-21a7-41c8-b5ae-27d68143a902.json)仍在 mount 阶段失败，认证失败布尔值为 false，具体读取问题继续诊断。仅此证据不能认定 Remote 调用成功、A07 已通过或完整产品签收。

[注入边界失败结果](desktop-probe/result-product-browser-2026-10-11T03-35-14-733Z-2e5b7d2d-2f25-4c26-bad8-ba88996bba1f.json)确认根客户端 Context 未注入 `remote.codexStandby`；runner 改为观察生产插件自己注册的面板 child Context，保留原注入和注册行为，观察钩子随后恢复。[授权拒绝结果](desktop-probe/result-product-browser-2026-10-11T03-39-26-708Z-ffba0ea2-eb15-4f63-8a90-b7bb23f568ff.json)进一步确认真实列表 RPC 返回 `codexStandby/ACCESS_DENIED`。之前 runner 错读失败 envelope 的 `code`；固定版契约实际为 `{ok:false,error:RemoteFailure}`。生产面板也修正相同的错误解包。

产品授权适配器曾捕获启动根 Context，读取不到 Gateway 派生的 invocation。修复后 Remote 显式传递当前 `this.ctx`，审批业务层也保留使用同一 invocation 的二次授权检查。[真实成功结果](desktop-probe/result-product-browser-2026-10-11T03-44-12-279Z-eea10de2-e19c-498a-a843-16649cd58883.json)确认生产面板挂载、唯一主会话和真实生成 `list` RPC 均通过，返回合法空列表。没有创建 standby 或读取既有历史；该结果只证明入口可用。

开发更新通过固定版正式 HMR 路径生效：生产 `lib/` 加入 root 后触发已加载模块 change；仅更新插件配置不会清模块缓存，曾继续调用旧 callback。对应官方包实现为 `@deepseek-ai/dsh-hmr@0.2.0-rc.2` 的 `lib/index.js`（change/loadCache、partialReload 和模块替换），以及 `@deepseek-ai/cordis-plugin-loader@0.2.0-rc.2` 的 `lib/index.js`（同 fiber 配置 update）。实际列表成功证明新宿主代码已应用；客户端构建通过新浏览器加载验证。

[修复后完整检查](desktop-probe/result-product-check-2026-10-11.json)退出码 0：生成、严格宿主/测试/客户端类型检查、114/114 自动测试与生产构建全部通过。新增两项真实 Cordis Context 回归检查覆盖根 Context、缺失 caller、其他 peer 的拒绝，以及 traceable Remote 将 invocation 传入列表与审批二次授权。首次完整检查发现测试中必需参数和服务可空类型错误，修正后重跑全部通过；没有放宽生产授权。

操作验收 helper 后续未产生新执行记录，当前不能定位为 HMR 自等待死锁。源码检查表明事务上下文通常会传入清理并跳过自身队列等待；还存在 watcher close/ready、Loader 生命周期等等待点，未取得能区分它们的 live 证据。曾尝试在绝对插件路径后附加 query，这会被 Profile 转换为文件名中的 `%3F`，已撤回；没有把该失败记为产品行为。已撤回 query 路径与扩大 root 的尝试。后续准备阶段将旧 helper 禁用，单独登记真实 RPC 验收入口；UI 入口保留禁用，避免重启后两个测试同时运行。下一次入口执行仍待验证。现有 HTTP origin 仍响应认证门禁，不等于 Loader reload 正常。

[官方包安装记录](desktop-probe/result-official-install-2026-10-11.json)确认通过正式 Desktop CLI 安装 `@deepseek-ai/dsh-subagent-codex@0.2.0-rc.2` 退出码 0，Profile manifest 已加入精确依赖和 bundle；其自身解析的 `@openai/codex` 为 `0.153.4`，darwin-arm64 官方载荷存在。真实 provider 注册、独立 preset 的 one-shot 工具调用和与 standby 同时工作仍待验证；A13 不因此通过。

### 后续验收入口准备

本节保留当时“尚未运行”的历史状态；随后真实执行结果及当前签收边界以[最新追加记录](#current-m1-evidence)为准。

[隔离与重复请求宿主入口](desktop-probe/product-rpc.mjs)和[浏览器 runner](desktop-probe/product-rpc-browser.mjs)已通过语法检查，尚未 live 运行。它们保留生产 client factory 的实际 apply，通过公开 Cordis 子 Context 注入获得真实生成 Remote；只创建两条 server-minted 空白父会话及自己的 standby。A14 检查 create/send 原回执重放、改变内容的冲突、消息和 turn 精确数量；A12 检查跨父读取、发送、停止与 unknown synthetic approval id 的拒绝，审计操作相关持久事实，revision 只作观察信息。真实 pending approval 与伪造 Agent 身份仍需独立验证。结果不明时保留现场，不自动重试；清理只处理本轮合成资源。

[重启宿主入口](desktop-probe/product-restart.mjs)和[两阶段浏览器 runner](desktop-probe/product-restart-browser.mjs)已通过语法检查，尚未运行。prepare 用真实合成父会话创建 standby，完成随机标记首轮、确认 thread 并暂停队列；verify 在正常 Desktop 重启后先只读核对身份、历史和 thread，再发送不含标记的召回消息。私有检查点在系统临时目录，副作用提交前保存意图；不确定结果停止，不能反复 verify 或新建替代 thread。不同 PID 本身不能证明正常退出；A07 必须结合正常退出/重开证据与实际召回结果。

[真实工具宿主入口](desktop-probe/product-tools.mjs)和[模型调度浏览器 runner](desktop-probe/product-tools-browser.mjs)已准备，语法检查及仅导入宿主模块通过；没有调用 apply，也没有发起推理。宿主延后执行，通过公开 Agent Preset 文档与官方 YAML schema 复制完整声明，再注册独立临时 preset；不修改已有 preset，不注册 provider。浏览器创建真实父会话，观察 `tool/call` 与相关 `tool/result`，验证 standby create 回执、无害命令输出与官方 one-shot 调用；只有官方调用时间落在 standby 命令执行期间才报告该轮重叠。A03 可显式尝试真实工具与人类 Remote 排队，但时序不足不能通过。Loader 动态依赖解析、所用 preset 匹配、实际模型调度仍待 live 验证；工具脚本未加入当前启用配置。

验收宿主现只保存 stdout/stderr 指纹和经过允许名单筛选的摘要，不落原始进程输出。认证 URL 仅经 stdin 传入浏览器。当前[开发包记录](desktop-probe/result-product-package-2026-10-11.json)对应通过 114 项检查的授权修复产物；它未发布，也不代表 A01–A18 全部通过。

<a id="current-m1-evidence"></a>

## M1 真实 RPC、生命周期、重启准备与工具输出边界（2026-10-11）

本节是同宿主版本的追加修订，取代上节“尚未 live 运行”的当前状态描述，保留原结果和历史经过。结果文件名时间为 UTC；以下只签收各轮实际覆盖范围。

### RPC：A14 通过，A12 部分通过

[05:31:20 RPC 结果](desktop-probe/result-product-rpc-2026-10-11T05-31-20-203Z-5252e869-ed25-41c7-9a5a-697a42f58659.json)为 `pass:true`，[宿主摘要](desktop-probe/result-product-rpc-host-2026-10-11T05-31-01-238Z-d07e3cb1-3e8d-41d4-8598-60be56998cbb.json)确认退出码 0、26 项检查。A14 的 create/send 相同 requestId 重放返回相同回执，改变 payload 返回 `codexStandby/REQUEST_ID_CONFLICT`；实际只有两条不同消息、两个 turn，并保持原 thread。该轮 A14 通过。

A12 只部分通过：两个真实不同父会话之间的 status、output、send、stop、approve 五项均返回 `codexStandby/ACCESS_DENIED`；关键 execution、queue、messages、approvals、outcomes 及 output/events 不变，foreign request 未接纳，外父列表为空。approve 使用未知的合成 approval id；没有测试真实 pending approval、伪造 Agent 身份或完整 A12。该轮 standby 和 parent A/B 的归档均通过，只代表该轮合成资源的清理。

[05:29:58 历史失败](desktop-probe/result-product-rpc-2026-10-11T05-29-58-788Z-35ea389c-dd1d-41e8-8c69-05c5d56b6697.json)在 `synthetic-turns-no-tools-observed` 断言失败，之前 A14 和五项跨父拒绝已有证据，本轮三项归档均通过。原因是 runner 把含 `userMessage` 的 `tool.activity` 也算成工具执行；[当前 runner](desktop-probe/product-rpc-browser.mjs)已排除 `userMessage`、`plan`、`contextCompaction`，仍检查 command/file/approval 和其余工具活动。此处是验收断言修订，不能据旧失败声称发生了工具执行。

[05:20:38 历史失败](desktop-probe/result-product-rpc-2026-10-11T05-20-38-505Z-d98251b7-ec2c-4a51-9e3d-accbcbcbf4d6.json)原先只有 A14 证据，后续 Remote 失败且清理未确认，资源当时保留。[05:36:35 续验](desktop-probe/result-product-rpc-2026-10-11T05-36-35-822Z-a088b3a8-8508-43ca-9bd6-34356c205257.json)为 `pass:true`，`continuation.sourceRunId` 指向该旧轮且 `createSendReplayed:false`；核对原两轮完成、闲置及身份后完成 A12 部分验证，并成功归档原 standby、parent A/B。续验结果中的 A14 文字继承旧轮证据，本轮没有新建资源、没有 create/send 重放，不能把它算作一次新的 A14 重放验证。

[05:37:02 重复激活](desktop-probe/result-product-rpc-2026-10-11T05-37-02-029Z-8bcf1d79-13f4-4455-b146-9aab5ad54508.json)找到了同一旧 standby，但它已经归档，未满足 `continuation-two-completed-turns-safe-idle`，以 `CHECK_FAILED` 停止；`createSendReplayed:false`，没有新推理，不能签收新增 A14。父进程随后报告两个 RPC 入口均已 disabled，避免继续激活；此前的通过与失败结果均保留。

### A07：prepare 完成，尚未正常重启 verify

[05:31:53 prepare 结果](desktop-probe/result-product-restart-prepare-2026-10-11T05-31-53-674Z-f9221d0c-a7ba-430d-bfd9-fcf98be7bf31.json)的七项检查通过，[宿主结果](desktop-probe/result-product-restart-host-2026-10-11T05-31-39-613Z.json)退出码 0。真实合成父会话和 standby 已完成无工具的首轮随机标记回复，确认原 thread，并暂停队列；私有检查点已准备，`phase:prepared`、`mutationUncertain:false`，资源保留供 verify。

A07 尚未通过：仍须记录正常 Desktop 退出/重开，再只读核对原身份、历史和 thread，随后验证原上下文召回。不同 PID 本身不能证明正常退出。该入口只覆盖已完成且闲置的 thread，不覆盖崩溃恢复、审批竞争或全部重启场景。

### 工具：provider 注册有证据，模型调度尚未签收

[05:31:44 工具结果](desktop-probe/result-product-tools-2026-10-11T05-31-44-757Z-9c8f3501-d96f-40dd-a89e-ebef5d29ba71.json)只有五项前置检查通过，随后 `REMOTE_FAILURE`，`evidence:{}`、`standbySha256:null`，清理记为 `UNCERTAIN_MUTATION_CLEANUP_SKIPPED`。[宿主结果](desktop-probe/result-product-tools-host-2026-10-11T05-31-39-612Z-9c8f3501-d96f-40dd-a89e-ebef5d29ba71.json)确认 provider roster 前后均为 `codex`、`spawn`、`fork`，完整复制源 preset 的 19 条声明并新增两条，子进程退出码 1；临时 preset 定义保留至 helper disposal。这证明官方 provider 注册和独立 preset 准备已发生，不能证明官方 one-shot 工具已执行或与 standby 重叠。A01/A13 不完整，A03 未执行；该轮不自动重发，也不声称现场清理完成。

只读检查精确安装的 `@deepseek-ai/dsh-api-session-controller@0.2.0-rc.2`：`lib/typert.remote-client.js` prompt request schema、`lib/typert.host.js` 的 `SessionPromptRequest` 都只接受 `mode:'queue'|'steer'`；当时 runner 发送 `followup`，违反输入契约。`content:[{type:'text',text}]` 合法，prompt 无 model 参数。精确安装的 `@deepseek-ai/dsh-api-gateway@0.2.0-rc.2` 中，`lib/types/index.js` 的 `prepareInvocation` 在调用业务实现前解码参数，`decode` 把 schema 拒绝转换为 `gateway/input-invalid`。这是源码路径结论；该历史结果只保存 runner 的 `REMOTE_FAILURE`，丢弃原始 Remote code，不能声称这次实测保留了 `gateway/input-invalid`。后续 runner 的 mode 修订和错误码保留不改变历史结果，也不构成新一轮工具通过。

同版 session-controller 的 `lib/types/agent.js` 选择顺序是 Session 待用选择、历史 request header、全局默认模型；新建父会话及复制 preset 不等于复制当前主会话模型，空 `modelSelection` projection 也不能证明没有默认模型。只读公开 `session.modelCatalog()` 可读默认模型和可用 catalog；`session.projections()` 与 `session.page()` 可限定为该 synthetic parent 读取 inbox 和接纳/turn 元数据，均不激活 Agent。`initializeDefaultModel`/`selectModel` 会保存默认选择，不属于只读诊断。有效 `queue` 调用内部 `followup` 入下一轮队列；`steer` 入下一 step，已有 active turn 本身不自动拒绝。实现来源分别为 session-controller 的 `lib/types/commands.js` 和同版 agent-loop 的 `lib/index.js`。

[05:36:28 首次只读诊断](desktop-probe/result-product-tools-2026-10-11T05-36-28-984Z-44e4db42-e516-499a-a0d2-80b97d74ba28.json)因当前 main preset 与源/default preset 不同，止于 `copied-source-matches-current-parent-preset`；它没有创建 parent/standby 或发起推理，不能据此裁决旧 synthetic parent。此为早期诊断状态；随后成功的只读证据见下段。

[05:44:07 成功只读诊断](desktop-probe/result-product-tools-2026-10-11T05-44-07-067Z-9de03a30-ea32-444e-8de1-69a98bf3fb35.json)为 `pass:true`、六项检查通过，[宿主摘要](desktop-probe/result-product-tools-diagnostic-host-9de03a30-ea32-444e-8de1-69a98bf3fb35.json)退出码 0。目标 SHA 与原失败轮 parent 一致，preset 也匹配；目标此时恰为浏览器 main（`distinctFromMain:false`）。在 `asOfSeq:3` 的日志只有四条初始化 policy 事件：`permission/preset`、`sandbox/mode`、`approval/policy`、`subagent/model-selection-policy`，各一条；没有 prompt admission、用户消息、turn 或工具调用，standby 列表为空。`defaultModelPresent:true` 只说明 catalog 默认选择存在，不证明当前 provider/model 可成功执行。该轮 `readOnly:true`、`diagnostic:true`、`cleanup:[]`，无 mutation 或清理；前几次身份前置条件失败也未进入目标日志读取或 mutation。

父进程已启用[带守卫的 continuation](desktop-probe/product-tools-browser.mjs)：复用上述 parent，合法 `queue` 提交前再次核对目标 SHA、preset、完整日志无接纳与 standby 列表为空；不新建 parent。当前目标为 main，清理保留该 parent，仅在安全完成时归档 standby。成功诊断只确认原 prompt 未被接纳；不能用本轮 `pass:true` 签收模型工具或 A01/A03/A13。后续工具执行结果见下段。

[05:47:07 continuation 结果](desktop-probe/result-product-tools-2026-10-11T05-47-07-203Z-25fd1215-5b6b-4fd6-88dd-0f86c51ae980.json)为 `pass:false`，[宿主摘要](desktop-probe/result-product-tools-diagnostic-host-25fd1215-5b6b-4fd6-88dd-0f86c51ae980.json)退出码 1。17 项检查通过：模型实际调用一次 `codex_standby_create` 和一次官方 `subagent_codex`，均有按 callId 与 sourceEventSeq 链接的成功工具结果；创建回执匹配 generated Remote record，初始消息来源 `parent_agent`，真实 standby thread 首轮完成且回复匹配标记，官方 foreground 调用无 route override 且返回预期标记。第 18 项 `standby-real-command-result-with-eight-progress-lines` 失败；当前证据无法确定是实际执行或 output 表示/断言的问题，需要只读查看精确本轮已归档 standby 的 output/events，不重放工具。队列提交没有触发，也没有运行重叠证据；A01/A13 保持 incomplete，A03 未执行。

本轮清理 `synthetic-standbys-archive-current-parent-retained` 成功：归档 standby，保留已成为 main 的复用父会话。父进程报告 continuation 已 disabled，防止重复提交。随后守卫修订的只读审查确认：未通过 continuation guard 时跳过清理；清理 active standby 前核对初始 requestId 属于本轮且来源 `parent_agent`；复用 parent 的 `ownsParent:false` 始终保留，新建 parent 清理前也重新检查当前 mainRows。该修订不改变本轮失败结果，也不能把日志快照守卫解释为原子独占或完整产品验收。

四个浏览器入口的 61 个 Remote 调用已完成精确 rc.2 参数数量审计，未发现 arity 不匹配；它只验证签名参数数量，不能替代 mode 等字段的输入校验或任何产品场景。此次文档修订未变更代码、Profile、构建产物或任何运行资源。

### 2026-10-11 工具 output 四次只读核对

随后对同一个已归档 synthetic standby 做了四次只读 generated Remote 检查：[d198](desktop-probe/result-product-tools-2026-10-11T05-50-32-298Z-d198381e-b70b-49fc-a730-a46a55aab0e3.json)、[ed287](desktop-probe/result-product-tools-2026-10-11T05-51-33-246Z-ed287047-e5e2-471a-9b5f-444047fb9482.json)、[9174](desktop-probe/result-product-tools-2026-10-11T05-51-53-948Z-9174e7e7-7e73-4d70-a25b-64bea06d863d.json)、[24c3](desktop-probe/result-product-tools-2026-10-11T05-52-45-672Z-24c30fa4-48e0-438f-b62c-0cf26152a55a.json)。四次均为 `readOnly:true`、六项检查通过、`cleanup:[]`；这里的 `pass:true` 只表示检查对象和读取成立，不改写此前工具 continuation 的 `pass:false`，也不签收 A01/A03/A13。

四次均观察到同一个 completed command item：343 bytes、退出码 0、缺首标记而含末标记，item/text 指纹一致。事件计数均为一次 `command.started`、七次 `command.output`、一次 `command.completed`；后续事件检查也未见首标记。[24c3](desktop-probe/result-product-tools-2026-10-11T05-52-45-672Z-24c30fa4-48e0-438f-b62c-0cf26152a55a.json)进一步记录 `observedMarkerNumbers:[2,3,4,5,6,7,8]` 和 `commandMatchesRequested:false`。命令字符串未落原文，后者不能单独区分 shell 包装与实际命令改变；也不能据此断言是 runner、真实执行、协议输出还是 projector 丢失首段。

实际持久历史不是单条初始消息：四次快照都有三条 completed 消息，来源依次为 `parent_agent`、`human`、`parent_agent`，以及三个 completed outcome、三个 `turn.terminal`。这更正了对该资源历史数量的认识，但不能仅凭终态数组证明消息是在活跃 turn 中按预期时序排队，因此 A03 仍未签收；实时输出完整性和 A05 也仍待验证。

当前真实 output 缺首段根因仍未知。另行发现的纯内存 projector 缺陷已在源码修复，新增五项有意义的回归测试；本轮实施报告确认严格类型检查和 119/119 自动测试通过，托管构建退出码 0，Typert 生成及宿主/客户端生产构建通过。仍需 live 确认根代码 reload 与真实 output 行为，尚不能说修复已在线生效。这些自动检查也不能将该缺陷认定为历史真实缺首段的根因；此前失败结果完整保留。

### 2026-10-11 A02/A06 与 A11 空闲归档恢复真实场景

[浏览器结果 b8518](desktop-probe/result-product-lifecycle-2026-10-11T05-58-01-689Z-b8518b51-e991-483b-9584-0d9613f68fb9.json)为 `pass:true`，29 项检查全部通过、`stage:complete`、无 browser error、无人类阻塞或 mutation uncertainty；[宿主结果](desktop-probe/result-product-lifecycle-host-2026-10-11T05-58-01-697Z-7b8bdb54-ac22-4962-8081-f262cf851540.json)确认退出码 0、`exited:true`、未取消。生产 client loader 被观察到注册、执行 apply 并提供真实 Remote Context；本轮只使用新建的 server-minted 空白父会话和自己的 standby。

- **A02 场景通过**：首轮约定随机标记并真实完成；第二轮不重新提供标记，保持同一个 standby 和 Codex thread，另一个真实 completed turn 正确召回上下文。
- **A06 场景通过**：观察到真实 `sleep 90` 命令仍在运行，并先接纳后续 queued 消息；stop 后原 turn 出现唯一 `interrupted` terminal，`activeTurnId:null`、execution paused、queuePaused true，后续消息仍 queued 且未绑定新 turn。短暂等待后队列继续暂停，显式 queue resume 后原 thread 正确召回标记。确认依据是公开终态及队列状态；status 未公开私有 interrupt intent/ACK。后续实施者的只读进程观察发现一个 PPID 1 的 `sleep 90` 子进程，因此本轮只签收 turn 中断、队列暂停与原 thread 继续；OS 子进程清理不能签收，进程关联及退出仍需进一步取证。
- **A11 空闲归档/恢复通过，完整 A11 待完成**：归档后默认列表隐藏、includeArchived 列表保留唯一对象；恢复后身份、原 thread 及暂停队列保留，真实召回再次成功。比较了 messages、outcomes、notifications、全部分页 outputs 和 events，归档及恢复的 history 指纹一致；不包含 approvals 和 record 易变字段。运行中直接归档拒绝没有执行。
- **本轮清理确认**：只归档本轮 receipt 所有的 standby 和新建父会话，两项 cleanup 均为 `pass:true`，父归档返回集合包含本轮 parent。

history 由多个公开 RPC 读取，并非原子快照；本轮在终态、无待审批的受控 synthetic 场景中比较成立。parent 清理前检查浏览器 mainView，然后调用 Host archive，这两个步骤也不原子；runner 不传 `stopActivity`，且只处理自己的新建 parent。这些限制不否定本轮场景结果，但不能解释为对并发切换 current main 的原子保护。失败路径停止新增清理及重试，无法撤销已经发出的 mutation 或已经完成的归档。

本轮 A02/A06 的上述完整场景已通过；当时 A11 仅空闲路径。后续运行中归档拒绝、A04 和 A12 合成跨父结果见下一节；A01/A03/A05/A07/A13、完整 A12 和 A01–A18 整体验收仍待完成。此追加记录只更新文档，未修改 src、脚本、Profile 或构建产物。

### 2026-10-11 A04 公开 steer、A11 运行中归档拒绝及 A12 合成跨父场景

[浏览器结果 2348](desktop-probe/result-product-steer-2026-10-11T06-04-55-579Z-2348c50b-ad66-4a26-a3b9-c9ccac765703.json)为 `pass:true`，39 项检查全部通过、`stage:complete`，无 browser error、humanBlocked 或 mutation uncertainty；[宿主结果](desktop-probe/result-product-steer-host-2026-10-11T06-04-55-588Z-6b99a4fe-6dcf-4e2d-a854-140b01cf26b6.json)确认退出码 0、`exited:true`、未取消。生产 loader 的注册、apply 和 child Context 均被观察到；本轮新建两个 server-minted 空白 parent，仅创建自己的 standby。

- **A04 公开 RPC 场景通过**：真实命令运行时，以人类 Remote invocation 提交 `deliveryMode:steer`，初始 receipt 为 `queued`；随后公开 message 状态 `steered`、human 来源、精确 requestId 与原 active turn 绑定均通过。在同一 thread、同一原 turn 上完成唯一 completed terminal，并返回新增指令中的随机标记。此证据证明公开确认与实际消费补充要求，不覆盖完整 UI 操作、私有 ACK 或竞争/未知结果分支。
- **A11 运行中归档拒绝通过**：归档前真实命令仍在运行，archive 明确返回 `codexStandby/DELIVERY_UNKNOWN`；前后公开状态不变量、revision 及 event history 检查通过，生命周期仍 active。这是明确的拒绝结果，不是 mutation timeout。结合 [b8518 空闲归档/恢复](desktop-probe/result-product-lifecycle-2026-10-11T05-58-01-689Z-b8518b51-e991-483b-9584-0d9613f68fb9.json)的历史保留与原 thread 恢复，A11 要求的两条路径已综合通过；两轮使用不同合成资源。
- **A12 合成跨父场景通过，完整范围仍待完成**：新建 foreign parent 对同一个 standby 的 status、output、events、queue、send、stop、approve 七项均返回 `codexStandby/ACCESS_DENIED`；每项之后核对完整 settled snapshot 和全部分页 history 均不变。foreign list 在 includeArchived false/true 两种设置下均为空，这是父会话过滤，不是列表抛 ACCESS_DENIED。approve 只使用未知 synthetic approval ID，没有真实 pending approval，也没有冒用真实主 Agent 身份；这些分支不因此通过。
- **本轮清理通过**：自己的 standby 和两个 synthetic parent 均确认归档，三项 cleanup 均为 `pass:true`。

实施者报告：本次执行加载的是仍包含 `critical` helper 的脚本版本，结果没有 ReferenceError。该 helper 当时仅用于 A11：比较身份、thread、activeTurn、lifecycle、execution、queuePaused、generation、parentFrozen，以及 messages、approvals、outcomes、notifications、waitingReason，并另查 revision 和 events；未比较 record 的所有配置与时间字段。A12 当次已经直接比较完整 settled snapshot 和分页 history。执行后发现磁盘 A11 调用缺 helper，随后将 A11 比较修订为完整 snapshot；这项更严格的执行后修订尚无新一轮 live 结果，不能追溯扩大当次 A11 的字段覆盖。历史通过/失败文件均保留。

当时已确认的自动检查基线为 projector 修复后 119/119，controller 后续修复结果在下一节追加。119 的来源为本轮实施报告，没有专门结果 JSON，不借用此前 114 项的历史日志。此处更新仅涉及文档。

<a id="current-source-regressions"></a>

### 2026-10-11 历史源码回归基线：122/122 与托管构建通过（当前 130/130 见后文）

实施者已收集严格类型检查和全量自动测试退出码 0，122/122 通过；后续托管构建也退出 0，契约生成、客户端编译、宿主声明及宿主/客户端 bundle 均通过。此基线没有单独结果 JSON，依据本轮已收集的命令报告，不将旧 114 或 119 项日志作为 122 项证据。

- [projector 源码](../src/events/projector.ts)与[projector 回归](../tests/unit/projector.test.ts)：保留早到 delta、处理迟到 started 聚合及完成 snapshot 的前缀/后缀；所属终态可补全 completed command 的兼容输出和缺失 metadata，同时保留既有结果、隔离 generation/thread/turn、拒绝冲突身份和不兼容 output，并遵守 UTF-8 预算。此前五项回归之后新增绑定原 active turn 的 `projectRead` completed command 补全与 recovered terminal 用例；此次 projector 源码未再次修改。这些是内存协议测试，不能证明历史真实首段在哪一层缺失。
- [controller 源码](../src/service/agent-controller.ts)与[controller 回归](../tests/unit/controller.test.ts)：ACK 持久绑定与 notification 使用同一串行队列，绑定提交期间的通知保持顺序；新增成功测试分别覆盖首 delta 在 ACK 前到达和在绑定提交阻塞期间到达，两种变体均保留 first/second 输出及唯一完成。另一新增用例注入绑定提交失败，验证排队的 turn/started、输出和 terminal 不可重绑成功：message/intent 保持 unknown、queue paused、execution recovery_required，没有 outcome 或 item。源码的失败处理先设置这一屏障，再恢复排队回调。

根代码已按 200 ms event flush 设置重载，当时加强后的真实 tools 轮尚待确认（后续结果见下方 4f255 记录）：新建 parent、只读命令/metadata、八行间隔输出并增加初始等待，同时观察实际 parent/human FIFO 及官方 native 路径。这改变了实验条件，不能预先签收，也不能用后续成功追溯认定旧缺首段根因。官方 stop 的 OS 清理审计另待固定版本来源取证；本记录不声称所有后代进程均被清理。

### 2026-10-11 独立 G0 native output 观察提前停止

[独立协议观察 ab24](desktop-probe/result-product-protocol-output-2026-10-11T06-10-59-721Z-ab24e38f-b9e5-4437-8529-f9f190500943.json)明确为 `productPass:false`，`outcome:command-scope-mismatch`。仅记录一条 `turn/started`，没有 command output、标记或 completed turn；实施者报告命令范围守卫在记录 output 前停止实验，因此不能据此说 native output 丢失首段。该实验使用独立 thread，没有重放原任务、改变 native 配置、回答审批或归档 native thread。

结果记录 `managedRangeExited:true`、`processExitCode:0`、`disposed:false`；进程退出不把本次提前停止转成产品通过，也不证明所有后代进程退出。失败证据保留，实施者报告 helper 已停用。当时加强后的 product tools 轮尚未确认 startup/result，服务名或 import cache 仅是待核查假设；后续真实结果见下一节，未证实该假设。

### 2026-10-11 新建 tools 轮 4f255：A01 公开调用场景通过，A03/A13 保留边界

[浏览器结果 4f255](desktop-probe/result-product-tools-2026-10-11T06-13-29-220Z-4f255fdb-2a16-4b53-a3bf-0e5be11f1b3e.json)为 `pass:true`，18 项检查全部通过、无 browser error，合成资源归档 cleanup 为 `pass:true`；[Host 结果](desktop-probe/result-product-tools-host-2026-10-11T06-12-17-857Z-4f255fdb-2a16-4b53-a3bf-0e5be11f1b3e.json)确认子进程退出码 0、未取消，provider roster 前后均为 `codex`、`spawn`、`fork`。本轮使用新建 synthetic parent 和复制的 preset，19 条声明保留并新增两条；没有重放此前失败资源。

- **A01 公开模型工具调用场景通过，完整 UI 待验证**：真实父 Agent 发出 `codex_standby_create`，call/result 关联且 receipt 匹配 generated Remote record；初始消息为 parent_agent 来源，真实 persistent thread 上完成初始 turn。命令读取公开项目 metadata，结果为八条精确按序、无重复的进度输出，退出码 0，绑定初始 turn 的答复完成。本轮命令新增 public metadata 读取与初始 stdout 等待 2 秒；`historicalMissingFirstLineCauseResolved:false`，不能据新条件下成功认定旧缺首段的根因，完整 UI 发起仍未执行。
- **A03 有新增排队证据，完整场景未通过**：human receipt accepted/matches、parent receipt/args 和 dispatch 关联均 true；两条后续消息均在原 initial turn 活跃期间接纳，`chronologicalDelivery:true`、`terminalEventsBoundToOneThread:true`。最终快照有三条 completed 消息、三个不同 turn 的 completed outcome，但更严格的 `distinctCompletedTurns:false`、`observedPass:false`，尚未完整证明要求的绑定答复文本/outcome 条件。不能用终态数量或有序接纳替代该失败条件；严格单 thread 并发及完整 UI 排队仍未覆盖。当时实施者安排只读核对，不为补证创建新任务；后续 918b 证据准确定位为父答复严格文本不匹配，见下一节。
- **A13 两项真实调度通过，完整共存待验证**：`codex_standby_create` 和 `subagent_codex` 的真实 model call/result 均关联并返回，官方前台调用无 route override、no-tools 答复返回父会话。但 `officialDispatchDuringStandbyCommand:false`、`nativeExecutionOverlapObserved:false`，没有运行重叠或完整 native 共存证据；roster 不变只证明注册列表不变。

本轮 pass 仅覆盖上述限定场景及清理，A01–A18 整体验收未完成。此前 continuation false、四次缺首段只读证据以及独立 G0 native 失败均完整保留；源码修复的自动回归与这次真实输出成功分别成立，历史根因仍 unknown。

### 2026-10-11 A03 只读队列核对 918b：三 turn 有序，父答复严格文本不匹配

[只读浏览器结果](desktop-probe/result-product-tools-queue-inspection-2026-10-11T06-19-21-745Z-918b3336-4b33-4f9d-9fdd-24078cc7f0a9.json)的六项诊断采集检查通过、无 browser error，明确 `passMeaning` 不升级产品验收，`cleanup:[]`；[Host 结果](desktop-probe/result-product-tools-queue-inspection-host-918b3336-4b33-4f9d-9fdd-24078cc7f0a9.json)退出码 0，stdout/stderr 均为空摘要。读取的 standby 已归档、idle、无 active turn；没有新建或重发任务。

- `actualDistinctTurns:true`，三个不同 message/turn 和三个 outcome 一一唯一对应；入队次序及 outcome 索引顺序均 true，同一 thread 的三个 completed terminal 各出现一次，seq 为 24、32、40。每条消息 source/request/agent/mode/text 匹配要求，均为 completed。
- 三个 outcome 均 completed、`partial:false`、errorCode null，并选取 final answer；initial 与 human 答复的原严格文本谓词通过。parent 答复为 60 字节，预期 59 字节；包含完整预期 marker，但 exact 和 trimmed exact 比较均 false，原 outcome 谓词 false，因此整体 `outcomeBound:false`。额外字节的字符尚未确认，不标为句点；没有证据证明产品输出丢失。
- 原 4f255 JSON 的 `distinctCompletedTurns:false` 是含 outcome 文本约束的复合字段，名称容易误导，不能解释为实际 turn 不同数不足。当前[runner](desktop-probe/product-tools-browser.mjs)已分别暴露 `actualDistinctTurns` 与 `outcomeBound`，严格 predicate 和 observedPass 条件未放宽；原 JSON 未改写。A03 严格结果仍 false，严格单 thread 并发和完整 UI 场景仍未覆盖。

另发现[spec 父会话取消归档规则](../spec.md#74-中断)要求 standby 解冻、队列继续暂停、用户明确恢复。当时实施者报告解冻行为缺失并交由另一 agent 修复；后来源码修复及 130/130 检查见后文，此处保留当时已确认的 122/122 基线。本次文档工作不触发构建或重载，避免干扰进行中的实际 UI prepare 轮。

### 2026-10-11 A17 源码复用审查：06:22 UTC 历史快照通过，修复后重跑见后文

[最终审计结果 b60c](desktop-probe/result-official-reuse-2026-10-11T06-22-18-772Z-b60c2055-ed13-43c5-ba49-2e31982c6f62.json)为 `pass:true`、`findings:[]`、`snapshotStableThroughChecks:true`。固定宿主 `0.2.0-rc.2`/tag `dsh-v0.2.0-rc.2`、Codex `0.153.4`，全部声明依赖与已安装版本精确匹配。结果保存审计脚本、package manifest、依赖 manifest、公开 types/runtime 入口及逐源码 SHA；只证明该时点快照。当时父会话解冻修复正在改变生产源码；修复后新增 d9d1 结果见后文，不能将旧快照写成当前最终源码永久通过。

[审计脚本](desktop-probe/official-reuse-audit.mjs)使用 TypeScript AST/type checker 检查 726 份 `.ts`/`.tsx`（20 手写、706 generated）、1739 个静态 import/reexport、42 个外部 import site、17 个官方公开入口。解析已安装 package exports、公开命名符号和 seam member 的 declaration origins；十类必需复用均记录实际源码位置：cwd 解析、stdio framing/RPC 关联、托管进程、tool DSL/policy、Remote service、client mount、client stream、client seat、session-stop、archive collection。另逐项登记未采用/缺少接口的理由和已有替代路径，结合列明的人工语义审阅支持 A17 源码审查；不启动 Codex、推理或 Desktop 行为，不修改 generated 产物或访问 Profile。

自有 journal 的 JSONL 是插件持久化数据；`process.kill(pid, 0)` 是 writer lock 存活探测，非终止子进程；官方公开 `RemoteStreamCarrierError` 是合法客户端 transport 契约，非私有 UI 导入。metadata 中定位 Codex manifest-declared bin 也已列明例外，不表示审计执行 Codex。这些结论仅覆盖结果列明的源码语义与 SHA，不证明全程序 alias/dataflow、间接或 computed/dynamic 运行路径，也不是形式化无重复实现证明。已安装 exports/types 与精确版本不等于重新抓取 tag 或逐字节核对所有上游实现；生成协议 provenance、真实 policy/Gateway、slot、重连、托管退出和归档时序仍依赖各自证据。A18 与整体产品验收未签收。

[历史首轮 1cbc false](desktop-probe/result-official-reuse-2026-10-11T06-18-07-124Z-1cbcfaf2-2540-4e41-baaf-2471bde4c195.json)保留：两项 `react:default` 被旧脚本误报 unresolved，四项插件 domain record 的 `.approval` 被误认宿主 approval service。当前脚本通过 public export-equals/synthetic-default 检查，以及 Context owner 类型/表达式识别修正这两类误报；没有据此自动允许 `ctx.approval`。本节的通过依据为最新 b60c 的完整范围，不能借旧结果充当最终快照。

### 2026-10-11 保留 preset 只读核对 dd761：内容与完整树验证，未持久交接

[只读核对结果](desktop-probe/result-product-tools-retained-preset-inspect-dd7615ca-9e21-4375-a766-84f98584dd00.json)为 `pass:true`、`RETAINED_PRESET_INSPECT_COMPLETE`。[方法](desktop-probe/product-tools-retained-preset.mjs)的 inspect 分支通过公开 `agentPresets.readDocument` 读取源/目标文档，记录 `sourceDocumentSha256` 和 `presetDocumentSha256`，它们是 content hash，与 `sourceIdSha256`/`presetIdSha256` 的身份 hash 分别保存，不能混用。

公开 parser 解析 19 行来源与 21 行目标，剔除两条新增行后对完整树序列化 hash 比较；新增 standby 和官方 codex 行也逐项对完整配置序列化比较，另保存原 19 行 config hash 与完整 parsed tree hash。因此验证覆盖完整声明/配置，不是只看行名或数量；inspect 分支没有推理、执行工具或创建资源。当时持久 retain/handover 尚未执行；后续仅 staging 成功，见下一节。A07 仍为 prepare 完成、等待正常重启与 verify。自动检查基线仍为已确认的 122/122。

### 2026-10-11 持久 preset staging acecc：禁用声明追加成功，handover 未执行

[stage-profile 回执](desktop-probe/result-product-tools-stage-preset-acecc696-d013-4654-bc40-6baa31b57935.json)为 `pass:true`、`STAGE_PRESET_DISABLED_DECLARATION_APPENDED`。公开 preset 文档 content SHA 与 parsed tree SHA 均匹配 dd761 的已知快照，声明树 21 行；[staging 方法](desktop-probe/product-tools-stage-preset.mjs)重新核对完整内容、解析树及序列化输出，向持久 Profile 追加一条 `disabled:true` 的官方 `@deepseek-ai/dsh-agent-preset` 声明，而非处置当前 live owner。

原 Profile 为 16 个 patch item，追加一个后为 17 个；读前 SHA 与预期相同，追加后内容及禁用声明重读验证通过。结果保存 before `6f15c31b9db46b7f16bae6bf9ed24169790fa3be8c8f4abaa4c5c87ee4849245`、after `a624ce330d4234adb26a3f4573c42e223d7b131a5ec1b2a11f3f6b58f3c598fd` 及 suffix SHA，仅记录摘要，不粘贴 Profile 内容。脚本在写前二次核对内容和文件身份，写后验证完整结果；read/compare/append 不是文件系统 CAS，不能据此证明排除了所有外部并发写。

实施者报告收到成功回执后已禁用 staging helper，原 live owner 保持运行。正常退出/重开、官方声明接管以及跨重启持久 handover 尚未执行；禁用声明存在不证明已接管或重启恢复。A07 继续保持 prepare 状态；当时已确认的自动检查基线为 122/122，随后源码修复检查见下一节。

### 2026-10-11 父会话解冻修复：独立语义审阅、130/130 检查及 06:33 UTC A17 快照

本次文档 agent 独立阅读[service](../src/service/standby-service.ts)、[controller](../src/service/agent-controller.ts)、[projector](../src/events/projector.ts)的变更路径，并对照[controller 回归](../tests/unit/controller.test.ts)与[service 集成测试](../tests/integration/service.test.ts)的断言；没有将 A17 脚本已有的人工审阅文字自动视为对新修复的语义审阅。

- service 的 write ingress 在 ownership 检查后解冻并再查实时 archive membership；restore 也在处置 owner 前后复查归档状态。独立 scanner 对未归档 parent 调用 thaw；启动 recover 从当前 archive registry 重建 frozen 状态，将队列保持暂停，脏 intent/active turn 进入 recovery，既有 unavailable/recovery 不被抹去。这些路径不隐式启动推理。
- controller 的 freeze/thaw 与 terminal 共用 notification 排序；native interrupt 等待在独立 actor 操作内，因此不会阻塞解冻和 terminal 投影。thaw 双查实时 membership，仅解除 `parentFrozen` 并维持 `queuePaused:true`，不连接、调度、恢复或重发；start ACK 晚到时保留 stopping。`settleInterrupt` 持久确认 intent，仅在无 active turn、其他未收敛 intent/message 且 execution stopping 时转 paused。
- projector 的迟到 terminal 仍持久绑定原 turn/outcome，保留 recovery/unavailable；unknown intent 导向 recovery，prepared stop intent 保留 stopping，队列暂停不被完成事件撤销。测试以 gated start/interrupt、晚 terminal、无写入 scanner、启动 frozen 状态及显式 resume 检查这些竞态；FIFO 首条恢复沿用原 thread，不新建线程。测试使用 fake connection，不代替真实 Desktop 验证。

实施者收集严格 typecheck 通过以及最终两轮全量 `130/130` 测试通过（包括 bash104 的官方完整命令，无 skip）。此前 128 项阶段的一次时序测试失败保留为历史：断言抢在 stop intent durable settlement 前检查状态；等待明确 intent settlement 后用最终 130 项两次通过验证稳定性，不以固定 event-loop tick 数掩盖竞争。该轮命令报告尚无独立结果 JSON，不借旧 122 项日志证明 130 项通过。当时最新生产源码尚未完成最终 production build；后续实施者收集 bash137 最终托管构建实际退出码 0：按固定官方 metadata 生成、宿主声明与严格客户端编译完成，host/client/tools loader 输出分别约 772.6/651.3/540.1 kB。这是首次包含最终父会话解冻修复及 130 项回归对应源码的生产构建，旧 122 项构建仍保留为历史。文档 agent 在该构建后独立核对 A17 d9d1 全部 726 份源码 SHA，零差异；不必因未改源码的构建重新声称一次 AST 审查。当时真实 Desktop A16 尚未运行；随后 7db65 仅通过两个部分场景，详见下节。A07 正常重启/verify 仍待验证。

修复经 parent review 后新增[06:33:37 UTC A17 d9d1 结果](desktop-probe/result-official-reuse-2026-10-11T06-33-37-815Z-d9d1048a-655c-435a-8499-544857eaac2b.json)，实施者收集实际退出码 0，`pass:true`、`findings:[]`、`snapshotStableThroughChecks:true`；726 TS（20 手写/706 generated）、1739 import/reexport、42 external site、17 官方公开入口及十项 required seam 与依赖精确匹配范围维持。新增结果绑定修复后的源码 SHA，配合上述独立审阅支持本快照 A17；AST 脚本重跑本身不自动复做人工语义审查。最终生成/构建若改变被审计源码或依赖/脚本需新快照，否则按摘要确认原范围仍适用。真实 Desktop parent archive/unarchive、A18 和整体验收仍未签收；A01–A18 不因源码修复与自动测试而升级。

<a id="latest-isolation-and-ui-evidence"></a>

### 2026-10-11 A10 真实失败、只读收敛及自有资源清理

[06:26 A10 原轮 35335](desktop-probe/result-product-isolation-2026-10-11T06-26-14-227Z-35335dba-705c-458c-ae11-a4b8d89673bf.json)为 `pass:false`、`A10:incomplete`；八项前置检查通过，A/B create 有回执且公开 resolver 确认相同 cwd，C create 返回 `codexStandby/WORKSPACE_UNAVAILABLE`。[Host 回执](desktop-probe/result-product-isolation-host-2026-10-11T06-26-14-234Z-35335dba-705c-458c-ae11-a4b8d89673bf.json)为 exit 1、`exited:true`、stderr 0；当时 cleanup `UNKNOWN_OR_DEADLINE_RETAINED`，资源保留。后续 reconcile 核实 C 无注册 workspace，拒绝发生在 service entry 前；没有注册 C 或重试原 create。原 failed JSON 保留，不改为部分通过。

[06:33 只读 inspect 0d4014ff](desktop-probe/result-product-isolation-reconcile-2026-10-11T06-33-23-210Z-0d4014ff-0c34-4997-bccd-10ce153f2ed7.json)为 `pass:true`，25 项检查通过，[Host](desktop-probe/result-product-isolation-reconcile-host-2026-10-11T06-33-23-217Z-0d4014ff-0c34-4997-bccd-10ce153f2ed7.json)实际 exit 0。A/B 各有一条 human 来源 completed 消息及一个 completed outcome，消息的 Codex turn 绑定 outcome；完整未分页 events/output 各含一个 command 与一个 terminal。两者 `commandsMatchSleep30:false`，不能据原 prompt 把实际 command 写成精确执行 `sleep 30`。C 仍未注册且无 standby；三个自有 parent 均无 inbox、仅初始化事件；main view 未变。观察通过不证明调度顺序、跨 cwd 并发或 OS process quiescence。

[06:36:40 cleanup a278](desktop-probe/result-product-isolation-reconcile-2026-10-11T06-36-40-272Z-a2789cde-18f0-402c-b2f6-fc1c26ef2956.json)实际 76 项检查通过，[Host 回执](desktop-probe/result-product-isolation-reconcile-host-2026-10-11T06-36-40-278Z-a2789cde-18f0-402c-b2f6-fc1c26ef2956.json)exit 0、`exited:true`、stderr 0、`retainedForHuman:false`。公开 generated RPC 先归档两个已完成 standby，再归档 A/B/C 三个自有合成 parent；每次写前复查归属、带 original-run nonce 的 receipt/message/name、非 main、空 inbox 与仅初始化历史，C 写前仍未注册，最终 main view 未变。[方法](desktop-probe/product-isolation-reconcile-browser.mjs)使用当前浏览器范围的 main guard，不是全局原子锁；未重放任务或应答审批。清理完成只关闭本失败轮资源，A10 仍为 `incomplete; reconciliation adds no scheduling acceptance`；当时需新建、正确注册不同 cwd 的 C 后单独运行调度并发场景；后续独立新轮结果见下节。

### 2026-10-11 A10 新注册 workspace 轮：命令串行、跨 cwd 重叠及公开 stop 隔离通过，完整 A10 仍 partial

[06:46:29 新轮 2ac580](desktop-probe/result-product-isolation2-2026-10-11T06-46-29-496Z-2ac580c1-9f4a-41c7-a135-2b1b2363260d.json)为 `pass:true`，273 条检查记录全部通过；其中包含轮询守卫，61 个不同检查名，不是 273 项独立测试。[Host 回执](desktop-probe/result-product-isolation2-host-2026-10-11T06-46-29-502Z-2ac580c1-9f4a-41c7-a135-2b1b2363260d.json)实际 exit 0、`exited:true`、stderr 0、`emptyCwdRemoved:true`。该轮新建并注册自有 workspace/cwd，将新 parent C 加入；A/B 属于同 cwd、C 属于不同 cwd，三条 create 回执及公开 resolver 匹配。没有重试旧 C 的 failed create。

真实快照观察到同 cwd 排队与无重叠；turn 绑定的完整公开 command/terminal 历史确认 B command.started 在 A turn.terminal 后约 11187 ms，A/C command 区间重叠约 466 ms。三条真实命令均为已知 native display form 1；[方法](desktop-probe/product-isolation2-browser.mjs)精确识别 `/bin/zsh -lc 'sleep 30'`，不是把 shell display 当作 literal `sleep 30` 完全相等。对 A 的公开 stop 后，A 消息 cancelled、turn interrupted；其 command item `completed:false`、`exitCode:null`，不能写成命令退出或 OS sleep 已被杀死。B/C 保留原 thread、消息与 outcome completed、command completed/exit 0，支持这次公开 interruption isolation。

写前重查自有归属、非 main、空 inbox、仅初始化 parent history；三个 standby 和三个 parent 分别有 archive 回执且清理确认，自有 workspace 注册删除完成、host 清除已空 cwd，main view 保持不变，`retainedForHuman:false`。这些 API/目录清理事实不证明 OS 后代 quiescence 或终止。三个 standby 跨两个 cwd 不使默认 capacity 2 饱和；公开 stop 不等于 process-crash fault，且公开 events 无 turn-start，因此 scheduling 只在快照与 command/terminal 已记录范围成立。结果原样保持 `A10:partial`；原 35335 fail 与 a278 cleanup 不被追溯改判。

### 2026-10-11 UI progress 真实失败：已创建并进入 running，首 command output 等待超时

早期[06:24 UI 3ac67](desktop-probe/result-product-ui-progress-2026-10-11T06-24-28-895Z-3ac67f24-d1fb-4380-8e8d-3f4acffad709.json)在初始 main synthetic identity 检查失败；无 receipt、无已确认 parent/standby、`mutationUncertain:false`，在任何 domain mutation 前退出。[06:25 UI ff214](desktop-probe/result-product-ui-progress-2026-10-11T06-25-05-538Z-ff214c7b-0b57-4043-871c-8dcd3c8e8632.json)通过初始 identity，但 parent create 路径失败后保守记录 `mutationUncertain:true`；无 receipt 或可确认归属。该历史副作用未知未解决，后续轮没有重试或暗中对账该 create；缺少历史 preflight flag 或 host module cache 不足以认定源码根因。

最新[06:34:49 UI 0b134](desktop-probe/result-product-ui-progress-2026-10-11T06-34-49-181Z-0b134e75-5f6c-47ea-b04d-407754447ae2.json)为 `mode:progress`，不是 preflight-only。六项检查通过，包括真实 production panel context/navigation、已知初始 main、写前 operations namespace callable 以及自有 main guard。其公开 preflight 快照显示 production-panel child 的 `remote.session.create` 为 `missing-injection`，operations child 的 `remote.session.create` 与 `remote.workspace.archiveSession` 均可调用；这是记录中实际 getter/method 解析事实，不推断历史失败原因。preflight 内 `callable-resolved-no-invocation` 是写前快照，不能以其中旧 `invocationAttempted:false` 否认随后已完成的 create。

该轮 UI create 有 `accepted:true`、queued revision 1 回执，确认自有 parent/standby，并记录 running 状态下 thread/turn 的 SHA。[runner](desktop-probe/product-ui-progress-browser.mjs)在记录 thread/turn 后等待同一 active turn 的首个 `command.output` 标记（318 行）；随后关闭/重开、刷新、watch ready/replay 断言位于其后。结果在 `ui-progress-reopen-refresh` 阶段以 `RUNNER_FAILURE`、browser `deadlineReached:true`、175007 ms 失败，没有 progress 检查或 stream generation 成功记录；据此定位为首 command output 等待阶段未完成，不能认定真实输出在哪一层缺失。[最新 Host a38](desktop-probe/result-product-ui-progress-host-2026-10-11T06-31-54-024Z-a38b2f49-6e4d-4c15-8acc-85dcdb5b7783.json)实际 exit 1、`exited:true`、stderr 0、Host `deadlineReached:false`；browser 自身预算先到与 Host 180 秒上限未到同时成立。

结果明确 `mutationUncertain:false`、`ownsConfirmedParent:true`、`ownsConfirmedStandby:true`、`progressCompleted:false`、`humanApprovalRequired:false`；自有资源保留供后续只读查看与收敛，没有 cleanup 成功回执、重试任务或审批应答证明。A05 本次验证尝试失败、关闭/重开及刷新未执行；结果 acceptance 仍写 `A05:not exercised`、`A18:not exercised`，不将方法声明的 partial A18 范围当成实际通过。既有 production mount 事实仍保留，但本轮未新增 A18 stream/reconnect 验收；A09 也未验证。正常退出/重开、持久 preset handover 与 A07 verify 仍未执行，禁用 staged declaration 与 live owner 保持此前记录状态。

### 2026-10-11 UI progress 后续公开只读：完成的原任务、七条增量事件及首行缺失

中间[只读 helper 22abc](desktop-probe/result-product-ui-progress-reconcile-22abc9e8-206f-40cf-a039-6ca8d63dc469.json)为 `pass:false`、833 ms、`reads:[]`、`noDomainWrites:true`，两种 argv flag 实际为 readOnly true/progress false；[Host](desktop-probe/result-product-ui-progress-reconcile-host-2db00068-d558-4275-a545-36a620a95bbc.json)正常 exit 1、stderr 空摘要。实施者定位 helper 使用三个 positional 参数调用实际 arity 4 的公开 `list`，缺 `include_archived`；修正的是只读实验方法，不是产品错误，也不是原 175 秒 progress 失败的原因。

修正后[只读 174c](desktop-probe/result-product-ui-progress-reconcile-174c35f6-63f9-411c-96d3-1733954e30d4.json)通过，[Host c034](desktop-probe/result-product-ui-progress-reconcile-host-c034ddbb-2064-460c-8e00-45015327c443.json)exit 0、无 deadline、stderr 空摘要。精确核对原 0b134 record、human prompt/message 与 turn，不新建或重发；保存态 execution idle、revision 24、无 active turn、无审批；一条 human 消息 completed、一个同 turn outcome completed，最终答复精确为 `STANDBY_UI_DONE`。一个 commandExecution completed、exit 0，但 `exactCommand:false`、`exactEightLines:false`；命令 display SHA `6c744e…` 与 prompt literal SHA `e8a610…` 不同不能单独解释缺首行。公开历史已有七条 `command.output`（seq 8–14），均 `containsFirstProgressLine:false`，因此不能写成原任务没有增量事件。

进一步[只读诊断 576a](desktop-probe/result-product-ui-progress-reconcile-576a5496-4d53-46c2-83f0-b18a79d8653d.json)通过，[Host 0cb8](desktop-probe/result-product-ui-progress-reconcile-host-0cb81aef-d7c0-4740-bc71-5f648007928f.json)exit 0、无 deadline、stderr 空摘要；全部公开 list/status/output/events 参数数量为 4/2/5/4，`noDomainWrites:true`、readOnly true/progress false。该次真实 snapshot 已为 paused revision 26、无 active turn，最终复读不变；仍只有原一条 completed human 消息与 completed outcome、无审批。仅记录两次读取的实际状态变化，不根据只读 helper 自身推断 paused 的成因。

576a 从精确原 prompt 还原的 literal command SHA 为 `e8a610…`，`equalsReconstructedCommand:true`、expected prefix 存在；native command display 含相同 nonce 的全部标记 1–8、八个 printf 和七次 bounded sleep 3。公开 product output 的允许名单 synthetic 文本仅含标记 2–8（364 字符），不是 nonce 不匹配；七条增量事件也均不含首个标记。原任务成功完成与产品投影首行缺失同时成立，原 318 行等待 first-prefix 谓词未满足有了保存态证据；尚不能判定首行是在 Codex/native 通知边界、adapter 或 projector 路径哪处丢失，也不借已有源码回归修复认定根因。source review 正在单独诊断，未新增原生边界取证。

上述 pass 只表示原资源的公开保存态读取与诊断成功，不追溯改判原 progress 轮的 175 秒失败。A05 关闭/重开、刷新未取证，A18 watch ready/replay/reconnect 与真实审批仍未验证；当时原资源没有归档清理成功回执，completed outcome 的 notification 仍 pending。后续只清理该轮自有资源，见下节。最终 production build 已通过与这些 Desktop 未完成场景分别记录；后续 A16 部分实测也不代替 A07 或整体签收。

### 2026-10-11 A16 两个真实父会话生命周期场景：28 条检查通过，完整 A16 仍 partial

[06:52:24 7db65 结果](desktop-probe/result-product-parent-lifecycle-2026-10-11T06-52-24-548Z-7db65f1d-16be-4bb6-87bc-f6e64adec4a7.json)为 `pass:true`，28 条检查全部通过，`passMeaning` 明确限定 public-RPC 部分场景。[Host 回执](desktop-probe/result-product-parent-lifecycle-host-2026-10-11T06-51-07-075Z-7db65f1d-16be-4bb6-87bc-f6e64adec4a7.json)实际 exit 0、`exited:true`、stderr 0、未取消；从当前 preset 完整复制 19 行、追加 0 行，来源及合成 preset 均有 SHA。production panel namespace 的公开 getter 已正常注入；loader 记录 productionRegistrations 1、childApplied、namespaceServicesReady、publicMethodsReady 均为 true，不等于通过面板重开 UI。

场景 1 新建自有 parent/standby，standby 已执行真实有界 `sleep 15` + printf nonce；父会话随后接受一个独立、无工具的真实 text prompt。公开父 history 核对一条指定 RPC 来源 user/message、一组绑定 turn/start 与 turn/end、model 来源 assistant/message，父 turn completed，答复 trim 后精确匹配 marker。父 turn 结束时原 child command/turn 尚未 terminal；随后原 child turn completed 一次、单个 command started/completed、exit 0、输出与答复 trim 后匹配本轮 nonce，证明这次父 turn 结束不会终止已接受的子任务。它不证明 parent panel 关闭/重开后的 UI 恢复。结果只存身份与内容摘要，不写私有会话 ID。

场景 2 在真实 child command running 且一个 followup 已接纳为 queued、尚未投递时调用默认 parent archive（没有 stopActivity）。归档正常接纳，原 turn interrupted；记录 `parentFrozen:true`、`queuePaused:true`、无 active turn、execution paused，原 thread 与 queued followup 保留。再次观测仍冻结/暂停，无自动重发、outcome 仍一条；结果 `archiveToStoppedObservedMs:2051` 是包含后续观察窗口的测量值，不能当作精确停止延迟或 SLA。公开取消归档后 `parentFrozen:false`，execution paused/queuePaused 与 queued followup 保持不变；只有显式 `queue(..., 'resume', undefined)` 才完成 followup，原 thread 不变，总 outcome 两条（原 interrupted 和 followup completed），没有重发原命令。[方法](desktop-probe/product-parent-lifecycle-browser.mjs)实际 queue 使用五个 positional 参数，已在执行前经 parent review 修正。

两个场景分别验证自有 standby archived 与 parent archive confirmed，cleanup 两项完成。[宿主方法](desktop-probe/product-parent-lifecycle.mjs)仅在成功 helper disposal 时解除 runtime synthetic preset；协调者另收集 helper disabled true、合成定义已解除，属于后续管理操作报告，原 Host JSON 仅记录其保留至 disposal，不能把卸载状态误写为 JSON 原有字段。该轮生产构建上的真实解冻行为已有证据，但 A16 仍 `partial`：panel reopen、stopActivity archive、全局 plugin disable/reload 路径没有执行，源码 fake connection 回归也不代替这些场景。

### 2026-10-11 原 UI 0b134 自有资源清理：两个归档写入完成，历史失败与首行边界结论保留

[cleanup 629ab](desktop-probe/result-product-ui-progress-cleanup-629ab1ff-0b8f-4f37-8174-5bf68b34289e.json)为 `pass:true`，1033 ms、`noInference:true`、`mutationCount:2`、`navigationCount:1`、`pendingCount:0`、`uncertain:false`、`retainedForHuman:false`。[Host 6249fb](desktop-probe/result-product-ui-progress-cleanup-host-6249fb19-0df2-444c-bb7b-251c68209e42.json)实际 exit 0、`exited:true`、未达到 deadline、stderr 空摘要；配置明确 expectedRevision 26、expectedExecution paused，以及只选已知合成 main 的守卫。

自有浏览器 context 初始 main 恰为待清理 parent，按明确已知 synthetic restart main SHA 切换一次后，最终 main 与 selected main 相同。两轮写前公开核对原 standby 的 exact ownership、原 human completed 消息/绑定 terminal outcome、无 active turn、零审批、paused revision 26；同时复查 parent inbox 为空、history 仅初始化且无 native activity。`directIntentInspectionAvailable:false` 明确表示公开 API 无法直接检查私有 intent；这里使用公开保存态守卫，不能声称已读私有 intent 或由此证明其不存在。

两个真实写入为 `codexStandby.archive` 和 `workspace.archiveSession`，均收到 envelope，standby archive 后 revision 27 且已确认 archived，随后 parent archive 确认。没有 resume、新推理、任务重发或审批应答；原 0b134 自有资源已归档，不再写为仍 retained。归档清理不追溯改变原 175 秒失败、仅标记 2–8 的产品投影，或 first-line native boundary 未知的结论；A05/A18 仍未签收，早期 ff214 的 mutation uncertainty 也未被这次不同原轮的清理解决。

### 2026-10-11 更新 UI b21ad 失败：真实关闭/重开与公开进度通过，watch ready/replay 超时

[06:59:48 UI b21ad](desktop-probe/result-product-ui-progress-2026-10-11T06-59-48-644Z-b21adfdd-7c40-441d-a190-80e139cf7720.json)为 `pass:false`，八条检查通过；[Host 0b6e](desktop-probe/result-product-ui-progress-host-2026-10-11T06-56-53-499Z-0b6e9ac4-8379-463d-bfe3-f4193eaec503.json)实际 exit 1、`exited:true`、stderr 0、`deadlineReached:false`、未取消。Host 的 argv progress 与 authorizeProgressWrites 均 true、preflightOnly false，config mode progress/authorization true，结果浏览器 argv 也匹配；这是真实授权 UI progress 轮。browser 自身 175007 ms deadline 与 Host 180 秒上限未到同时成立，不是 preflight-only 或 Host kill 的证据。

公开 create `accepted:true`、delivery queued、revision 1，确认本轮自有 parent/standby 与原 thread/turn；结果 `mutationUncertain:false`、`humanApprovalRequired:false`。与旧 0b134 首标记等待条件不同，本轮[方法](desktop-probe/product-ui-progress-browser.mjs)在同一 running turn 的任一真实预期增量标记到达后进入窗口，最终仍要求八行精确输出；`enteredOnRealOutputDelta:true`、`firstLineSeenAtEntry:false` 只描述进入时刻，不据此认定本轮最终也缺首行。

`real-command-ui-and-public-progress-running` 通过，随后真实点击 Back to conversation，等待面板 hidden/unmount，再打开面板并选择原 standby；`reopen-same-running-standby-thread-turn` 通过，原 agent/thread/active turn 与 running 一致。关闭/重开没有新推理或额外 domain 写入；公开 `command.output` 进一步从 beforeCloseSeq 8 推进至 afterReopenSeq 9、`sameRunningTurn:true`。这是 A05 关闭/重开的有限实际进展，不能按顶层 acceptance 仍为 `A05:not exercised` 抹去逐项已通过事实，也不能因此签收完整 A05。

真实失败发生在 runner 367 行等待新 watch ready/events 谓词，370 行 page reload 在其后，因此刷新步骤尚未到达；failure.phase 保留旧 `await-real-incremental-command-output` 字符串，不把残留标签误读为首个公开增量从未到达。初始流观察快照含 53 个 stream，before-close 含 474 个，latest-output-wait 含 471 个；每份快照所有 stream 均 disposed、identityMatches true，ready 与 events 均空。它们是分别采样的流记录，不相加为独立检查或 consumer 数量。公开事件 seq 推进与这些 watch consumer 无 ready/replay 同时成立；A18 stream liveness 未通过，已有 production root/child mount 事实不因此消失。

原 JSON 的 A05/A18 顶层 acceptance 仍写 not exercised、`progressCompleted:false`；资源以 ownsConfirmedParent/Standby true 保留，尚无本轮 cleanup 回执。当时独立公开只读终态核对待收集；随后 d65ea 确认 completed，但保存输出八行断言仍失败，native first-line 边界未知，详见下节。客户端 API identity 与 effect restart 正在独立源码审查中，未把候选原因写成已证根因；后续修复、构建与重新运行必须另有实际回执，历史本轮 fail 不覆盖。

### 2026-10-11 A03 7a356 只读诊断与独立语义复核：顺序与回执可追溯，native 并发仍缺证据

[07:04:37 7a356 诊断](desktop-probe/result-product-queue-reconcile-2026-10-11T07-04-37-576Z-7a35662f21d1aaf7.json)为 `pass:true`，七项只读 ownership/binding/archived-quiescent/three-distinct-turn 守卫通过，`mutationCalls:0`、browserErrors 空；`passMeaning` 明确不是完整 A03 签收。[Host a919](desktop-probe/result-product-queue-reconcile-host-a919c5fc-1ec9-4e6d-852e-657eab42e874.json) exit 0、`exited:true`、未取消、stdout/stderr 均为空摘要。协调者收集该只读 helper 已 disabled；它仅回收自己的 context，没有新推理、队列操作或资源写入。

三条消息各有一条 accepted、一条 completed terminal 与唯一 completed outcome，source/request/文本请求匹配；create 与 parent send 各一组唯一模型 tool-call/result，result success、exactArguments、receiptBound、receiptAcceptedUnique 均 true，各在一条 completed enclosing parent turn 内。两条后续 human/parent 消息均在原 turn 工作期间接纳，accepted event 接纳序与 completed terminal 序有序，原 thread 上三条不同 turn 身份可追溯。PRD A03 没有额外精确答复字节要求；诊断 `acceptedWhileOriginalTurnWorking:true`、`receptionAndCompletionOrder:true` 可作为有限证据，不代替 native 单 turn 并发签收。

原诊断 `dualSourceTraceability:false` 与初始消息 `acceptedSeqMatches:false` 原样保留，不修改历史 JSON。独立语义复核发现该组合谓词把 initial create 的 `enqueuedSeq:0` 当成应等于 accepted event 的 seq 1：[service](../src/service/standby-service.ts)创建 record 时 nextEventSeq 1，newMessage 初始 ordinal 0，create 没有覆盖它；后续 send 才将 ordinal 写为 nextEventSeq（本轮 2、12）。[repository](../src/persistence/repository.ts)给实际 accepted event 分配 seq 1。因而首条序号不等不能直接否定已经独立核实的 tool/request/source/receipt 绑定；后续 helper 拟修正 initial ordinal 假设，仅为未运行的方法修订，不声称原诊断 false 已经重跑成 true。

三条消息 `submittedProjectionCount:0`、三个 `firstSubmittedSeq:null`，`submittedIntervalsOrdered:false`；[controller](../src/service/agent-controller.ts)的内部 commit 只写 facts，没有附 projected events，ACK 与 turn/started 的 submitted 绑定为内部 delivery facts。公开终态与 history 不能提供 native start/ACK 区间，结果 `nativeStartStored:false`、nativeStartAcknowledgementsCovered false、strictSingleThreadConcurrencyCovered false，`strictNoConcurrentNativeTurns:false` 仍是缺覆盖，不能解释为已观测到原生双 turn 并发。完整 UI flow 也未覆盖。

第三条答复 actual 60 字节、expected 59、expectedIncluded true、whitespaceCharacterCount 0、trim/whitespaceRemovedExact false、trailingWhitespaceOnly false。独立离线复核用本轮预期 marker 加字面句号 `.` 得到 SHA `314d5c952bceab9796162fa0ad4d83313034da00515e1a4111e5979e73fbf60b`，精确等于已保存 actualSha256，确认差异是句号而非换行。历史文本断言 false 保留，不能把答复句号当成 FIFO 或产品输出丢失证据；完整 A03 仍因 native concurrency/ACK 区间等覆盖不足为 partial。

### 2026-10-11 UI b21ad 的 d65ea 只读终态：任务完成但八行保存断言失败，客户端修复待重新取证

[只读 d65ea](desktop-probe/result-product-ui-progress2-reconcile-d65eac31-84bd-4fe7-bdc0-728a01103f0f.json)为 `pass:true`，969 ms、mode read-only、`noDomainWrites:true`；[Host 42833](desktop-probe/result-product-ui-progress2-reconcile-host-42833e9a-a400-4e54-9a2b-713e9e49cf32.json)实际 exit 0、`exited:true`、deadline false、stderr 空摘要。公开 list/status/output/events 与 parent projections/page 精确核对原 parent/standby/prompt/thread/turn，无导航、main selection unchanged。起止均 idle、active lifecycle、revision 24、无 active turn，唯一 human message/outcome completed，最终答复精确；queued 0、approvals 空。completed outcome 的 notification 仍 pending。

本轮 prompt literal 等于重构原命令，nonce 匹配；native command 展示精确匹配 `/bin/zsh:double` 格式，八次 printf、七个有界 sleep 3，所有八个标记在 native command display 中。唯一 command.started/completed，completed exit 0、未 truncated；保存 command text 只有七行，首标记 count 0、标记 2–8 各 count 1。同一 turn 的七个 command.output delta 为 seq 8–14、每条分别含标记 2–8。`savedEightLineCompletion:false` 是实际保存态失败，不能因 inspection pass 改写为八行通过，也不能把 native command display 的八个字面标记当成原生输出确有八行的证明。该轮首行不在产品投影的事实成立，native notification/终端聚合边界与源码原因仍未知。

parentEmpty verified、inbox empty、仅初始化、asOfSeq 3、四条记录、无更多；`directIntentInspectionAvailable:false`，不声称读过私有 intent。该检查没有归档、resume、推理、重放或审批应答，原 b21ad owned resources 仍保留，后续 cleanup 待单独回执。只读结果不改原 progress 175 秒 failure；A05 已完成的 running close/reopen 有限事实保留，完整 A05 的刷新与八行保存尚未通过，A18 ready/replay liveness 仍待重新运行。

协调者随后报告客户端 watch 修复已修改源码（两处 API memo 与稳定 carrier），严格 typecheck 与全量 `132/132` 测试通过，含两项真实 React/Cordis 回归，renderer devDependency 固定 `19.2.0`。这是实施者收集的自动检查报告，尚无独立结果 JSON，不冒用旧 130 项日志证明 132 项，亦未把候选源码原因写成 Desktop 根因已解决；当时该修复尚未 production build 或真实 Desktop 重跑；随后 bash184 构建与 30ed 源码审计已收集，详见下节，仍无 Desktop watch 场景通过回执。之前 bash137 构建后与 A17 d9d1 的 726 SHA 零差异只适用于当时源码，后续客户端修改后不能再称当前全部摘要匹配；待新构建后重新做官方复用审计。计划中的新 UI 轮拟加入开头有界 sleep 3 等待订阅窗口，最终八行精确要求不变；目前未运行，不预记 pass，也不将改变命令条件作为历史首行损失已修复的证据。

### 2026-10-11 客户端 watch 修复的生产构建与 A17 30ed 快照

协调者收集 bash184 托管生产构建实际 exit 0：固定 `dsh-v0.2.0-rc.2` 官方 metadata 生成、严格声明/客户端编译及三个生产 loader 成功，host/tools/client 约 772.6/540.1/651.4 kB；严格 typecheck、132 项自动测试仍采用上节实施者实际命令报告，不假称有独立测试 JSON。[07:13:03 UTC A17 30ed](desktop-probe/result-official-reuse-2026-10-11T07-13-03-688Z-30ed364f-0d1a-4a1b-9b61-cd216317ff57.json) `pass:true`、findings 空、snapshotStableThroughChecks true；726 TS（20 手写/706 generated）、1739 import/reexport、42 external sites、17 官方 public entries、十类必需 seam，28 条 dependencyInventory 全 exactVersionsMatch。manifest SHA `67b0adc139122e592553f0613c1be63a6e141c27f16d2014418f6efc01824358`；client index/panel/projector 快照分别 `c5748d…`、`e5f3d0…`、`1e6acd…`。

文档 agent 随后独立核对全部 726 SHA 与 manifest：manifest 及客户端修复文件匹配，但当时正在编辑的 `src/protocol/transport.ts` 和 `src/service/agent-controller.ts` 已与 30ed 不同。因此本结果仅绑定 07:13 源码快照，不声称当前全部源码匹配，后续修改收敛并构建后仍需新审计；本轮 AST rerun 不自动复做所有人工语义检查，也不代表 Desktop watch/native first-line/A18 已验收。旧 d9d1 与 bash137 的 130 项对应源码仍作为历史保留。

### 2026-10-11 UI b21ad 清理：两次守卫失败保留，standby 与 parent 最终归档

[858507cc 首次清理](desktop-probe/result-product-ui-progress2-cleanup-858507cc-d2b9-4b74-9544-50ff5ee85a93.json) 960 ms、pass false；[Host 6255](desktop-probe/result-product-ui-progress2-cleanup-host-6255d5aa-6651-44f2-b3aa-3fb60458aaaa.json) exit 1、无 deadline、stderr 空。11 项守卫通过，最后 queue-empty-and-command-literal-bound false，mutationCount 0、navigationCount 1、pending 0、uncertain false；仅把已确认 main 366d6f… 切到已知合成 main 33973a…。协调者代码复核归因为 helper 重构命令的 `\n`/`\\n` 字面转义不匹配，未触及产品写入；修正 helper 不覆盖原 false 回执。

[第二次 b2fd](desktop-probe/result-product-ui-progress2-cleanup-b2fd73b4-5c6f-4ed9-aaf4-0b5669536f30.json) 1081 ms、pass false；[Host 2b8a](desktop-probe/result-product-ui-progress2-cleanup-host-2b8a5395-aa9e-4a87-974b-c0bb5a2202dd.json) exit 1、无 deadline、stderr 空。原 ownership/revision24/binding/completed-command/七行保存守卫通过，执行唯一 standby archive、确认 archivedRevision 25；随后父归档前 exact-idle-binding-and-revision 守卫失败，未发送父 archive，mutationCount 1、pending 0、uncertain false。协调者只读定位为正常异步 dispose 后变 paused/revision26，而 helper 仍预期 25；[controller dispose](../src/service/agent-controller.ts)等待队列、关闭进程及 projector flush 后提交 paused、queuePaused true facts。不能因整体 fail 抹去已确认的 standby archive，也不自动重发同一写入。

[父归档专用 8917323d](desktop-probe/result-product-ui-progress2-parent-cleanup-8917323d-86a4-4015-bdcc-e2bd5ee2d1fd.json)最终 pass true、989 ms；[Host 9705](desktop-probe/result-product-ui-progress2-parent-cleanup-host-9705ae32-3c65-4ec6-9a0c-197e411b4c79.json) exit 0、exited true、无 deadline、stderr 空。两次严格公开只读核对 archived standby revision26、原 thread/prompt/turn、completed message/outcome、零审批/队列、唯一 exit0 命令及七行历史，父 inbox 空、asOfSeq3、仅四条初始化记录；随后唯一 `workspace.archiveSession` accepted 确认，`standbyArchiveNotInvoked:true`、mutationCount 1、navigationCount 1、pending 0、uncertain false、retainedForHuman false。main 366d6f… 切到授权已知 33973a…，final 等于 selected main；协调者收集 helper disabled。整个清理保留原 thread 绑定与保存历史，没有 resume/推理/重放/审批应答；workspace 和共享资源未改动，directIntentInspectionAvailable false，不冒称读过私有 intent。A05/A18 历史失败与七行保存断言保持。

### 2026-10-11 UI 621f 初始 main 守卫失败：create 未调用，不新增产品覆盖

[07:16:30 621f](desktop-probe/result-product-ui-progress-2026-10-11T07-16-30-207Z-621f37dc-9d50-4031-98f2-49b3ab834193.json) pass false、984 ms，production root/child 与公开导航上下文已观察，但 initial-context-main-is-known-synthetic false：启动恢复原 main 366d6f…，而 helper 预期已知 main 33973a…。parentCreate.invocationAttempted false、productionCreateAttempted false、receipts 空、pendingUiWrites 0、uiWriteUncertain false；没有资源创建或推理。A05/A18/A09 均 not exercised，这次初始化失败不能判定客户端修复效果。随后父资源清理完成后的 UI 重跑仍待独立回执，不预记通过。

### 2026-10-11 固定 Codex 源码的首行候选路径与剩余故障场景

协调者收集 `rust-v0.153.4` 的 annotated tag `042fb41b7c813ac7999105e886b2b7aa715b5081` 指向 commit `3d2ee51ca2d5db578f328aa75e20aa22c0197c9a`；[固定 tag API](https://api.github.com/repos/openai/codex/git/tags/042fb41b7c813ac7999105e886b2b7aa715b5081)在本次文档独立读取时返回 GitHub rate-limit 403，映射采用协调者已收集记录。下列 commit 固定源码由文档 agent 独立读取成功：[process](https://github.com/openai/codex/blob/3d2ee51ca2d5db578f328aa75e20aa22c0197c9a/codex-rs/core/src/unified_exec/process.rs#L350-L393)先启动 output task 并经历 150 ms early-exit grace，output task 把 chunk 写入独立 buffer 后 broadcast；[process manager](https://github.com/openai/codex/blob/3d2ee51ca2d5db578f328aa75e20aa22c0197c9a/codex-rs/core/src/unified_exec/process_manager.rs#L493-L556)等待已启动进程的 open_session、发 Begin，再 start_streaming_output；[async watcher](https://github.com/openai/codex/blob/3d2ee51ca2d5db578f328aa75e20aa22c0197c9a/codex-rs/core/src/unified_exec/async_watcher.rs#L59-L64)订阅新 receiver，没有回放先前独立 buffer，[聚合输出选择](https://github.com/openai/codex/blob/3d2ee51ca2d5db578f328aa75e20aa22c0197c9a/codex-rs/core/src/unified_exec/async_watcher.rs#L457-L466)在 transcript 非空时使用 transcript，只有空时用 fallback。

这个顺序允许启动早期 chunk 留在 tool response buffer，而未进入后注册 receiver 的 command-output transcript；若 transcript 后续已有标记 2–8，非空聚合路径也可能无法补回首行。这只是固定源码可发生的机制，尚无 b21ad backend/native 通知追踪证明本轮走了该路径。开头增加有界 sleep 3 是新命令场景的订阅窗口缓解，不等于修改 native 竞态或修复历史证据；产品 projector 也不能凭空补不存在的 native facts，A05 首行基线缺口仍保留，即使新的暖启动场景通过也需按覆盖范围签收。

A08/A15 的 P0 验收继续保留：PRD 要求发送前/发送后未确认/已确认各阶段崩溃，以及日志写失败/原 thread 缺失。目前公开 owned 操作缺少可控 crash-stage barriers，normal stop 不代替 crash；原 thread 删除或 permission loss 无相应产品 API，不能通过修改共享 Codex native 存储伪造；真实 Profile 的隔离 store-I/O fault 注入也尚不可用。现有自动回归与局部公开场景不能替代这些真实 Desktop 场景，不将 P0 降为后续版本。

### 2026-10-11 UI 2dfa9：新增开头等待场景的有限 A05 通过，A18 有 ready/replay 但无故障重连

[07:19:40 2dfa9](desktop-probe/result-product-ui-progress-2026-10-11T07-19-40-630Z-2dfa94ae-0ded-420b-af4e-25b93e05c321.json)实际 `pass:true`、17 条检查全 true、44795 ms；[Host e47d](desktop-probe/result-product-ui-progress-host-2026-10-11T07-18-54-317Z-e47d37aa-4499-473a-9e76-df90c4cf7ddb.json) exit 0、exited true、deadline/cancelled false、stderrBytes 0。协调者收集实际客户端为 bash184 构建的 memo API/稳定 carrier 修复；该真实 Desktop 结果与两项 React/Cordis 自动回归分别取证，不由模拟测试替代。

真实 human command prompt 新增开头 bounded sleep 3，仍要求八次 printf、七个行间 sleep 3，最终八行严格完全相等；commandMetadata 的 expectedLiteralSha256 `4b4af82d8d34b90773eb05c41b63871c20cecb526393c87b98402e5d44a664bb`，native display SHA `dcfdb4…`，匹配允许的有限 `/bin/zsh:double` 形式。真实增量首行在 seq8 到达，enteredOnRealOutputDelta/firstLineSeenAtEntry true；同一 running standby/thread/turn 真实关闭/重开，公开 seq8→9，随后真实 page refresh 保留 context、selection、thread 与历史。唯一执行的实际保存 command aggregate 八行精确，UI 命令历史无重复 terminal；不把命令 display 含 marker 的事实当输出验证，使用实际 aggregate 断言。

生产 root/child 挂载、真实 generated watch ready、dense replay 与 cursor 身份核对通过。cursorBehavior.componentRemountReplaysFromZero 3，identityAndTimelineCursorVerified true；这是组件重挂载和页面刷新后的回放，`transportFailureReconnect:"not exercised"`，不声称已模拟真实断网或完成全部 A18。A09 未执行、没有 native approval 签收。

本轮 create accepted/revision1，结束后自有 standby archive accepted/revision26、自有 parent archive 清理通过，关闭本轮 view 恢复原已知 main 33973a…；协调者收集 helper disabled。有限暖启动 A05 场景通过、修复后面板 ready/replay/refresh 工作已被真实观察；旧 0b134/b21ad 无开头等待场景的保存首行缺失、621f 初始化失败、清理两次 false 回执均保留。新增等待改变 native 输出时序，不能由本轮通过推断历史首行根因解决；A05 旧基线缺口与 A18 故障重连仍待验证，A07 正常重启/verify 另行取证。

### 2026-10-11 最终缺失线程分类、141 项检查、生产构建与 A17 f6bdd

协调者收集实施者最终 strict typecheck exit 0；全量 `141/141`、fail/skip/cancel 均 0、13592 ms。相比客户端修复的 132 项新增九项回归：两个固定 native 错误正例及逐个改变 method/version/code/data/ID/UUID/message 的拒绝匹配反例（两个原生方法各 21 个变体），另覆盖恢复 identity 与不确定投递。[transport](../src/protocol/transport.ts) 在初始化 userAgent 匹配固定 `0.153.4` 后，只有 `thread/read` 或 `thread/resume` 的确切无 data、`-32600`、严格 lowercase UUID 与精确原生 missing-thread message 才转换为 `THREAD_NOT_FOUND`；其他 definite numeric 错误保留类型并消除原生文本。[controller](../src/service/agent-controller.ts) 将返回不同 thread ID 视为 `PROTOCOL_UNSUPPORTED`，真实 missing-thread 错误保留 `THREAD_NOT_FOUND` 诊断、原绑定与暂停队列；若有未确认 intent 或 active turn，仍为 recovery_required，不把缺失线程伪报为可安全重发，不创建替代 thread、不自动 send。

这些是源码与固定 wire fixtures 自动回归，未对真实 Desktop 删除/损坏原 thread 或制造日志写失败；A15 的真实失效验收、A08 crash-stage 取证仍待完成，不由 141 项通过替代。客户端两项真实 React/Cordis 回归保留，2dfa9 的真实面板验证仍绑定其实际运行场景。

协调者实际收集 bash216 托管生产构建 exit 0，固定 `dsh-v0.2.0-rc.2` 官方 metadata、generated contracts、宿主声明与严格客户端编译成功；host/tools/client loader 约 773.5/540.1/651.4 kB。[07:26:02 UTC A17 f6bdd](desktop-probe/result-official-reuse-2026-10-11T07-26-02-270Z-f6bdd5f6-f6f1-4f98-9d1e-5e6d3c4750cc.json) pass true、findings 空、snapshotStableThroughChecks true：726 TS（20 手写、706 generated）、1740 import/reexport（比 30ed 多一处）、42 external sites、17 official public entries、十类必需 seam，28 条依赖 exactVersionsMatch 全 true。manifest SHA `67b0adc139122e592553f0613c1be63a6e141c27f16d2014418f6efc01824358`，audit script SHA `36d1427b2b5345112a9d67ac11b4107c16d1f7aa922d3520eea124829eede60e`。

文档 agent 在源码修改收敛后独立重算全部 726 SHA、manifest 与审计脚本，均零差异；因此 f6bdd 可以绑定本次最终源码核对时点，区别于 30ed 当时已被并发编辑的两份 source。该 AST/依赖快照不声称重新完成全部人工语义审阅或新增 Desktop 接口覆盖。旧 130/132 构建与审计、首次 UI 和清理失败保持历史可追溯；A07 正常重启恢复尚未完成，不由本轮 build/audit 声称产品目标完成。

### 2026-10-11 A07 正常退出失败关闭：未重开、未交接，恢复验收仍待完成

[正常退出监督回执](desktop-probe/result-product-restart-normal-quit-2026-10-11T07-36-52-276Z.json)由协调者的私有原始 JSON 按 schema 1 字段白名单独立读取、类型/摘要核验后用 exclusive create 保存，不覆盖历史；无 session/thread ID、用户历史或凭证，仅状态、时间、进程 PID 与 SHA。startedAt 07:36:52.276 UTC、finishedAt 07:37:47.763 UTC，含 preQuitDelayMs 10000；preflightPassed true、normalQuitRequested/Accepted true，但 Desktop PID 65600 与 backend PID 65628 在退出等待 45 秒内均未退出。status failed-closed、errorCode `NORMAL_QUIT_NOT_COMPLETED`，`profileWritten:false`、`reopened:false`、`httpResponded:false`、`rpcOrAcceptanceVerified:false`；没有监督器 Profile 写入或应用 open。CLI PID 25392 标记为 untouched，未强杀、未重发 quit。

原 prepare 检查点及已记录暂停队列保持，checkpoint SHA `d0c6527b3192193318284cbdf7c6090802e65aba5b1eb68b1395c75be4e84273`；未完成交接或恢复 verify，不升级 A07。receipt 的 beforeProfileSha256 `6d0d70…` 与 afterProfileSha256 `7919cb…` 分别为原始内容和计划交接内容的摘要，after 是计划值，非已写入/读回值。协调者随后在 07:40–07:41 UTC 独立只读核对当前 Profile SHA，实际仍为 `6d0d700c830e088478ce8c694cabfe2bff7f2eae569e23f123066c3fcc25f6cd`，与原始摘要相同；因此原内容在该核对时点保持，计划交接未发生。

协调者固定 Desktop 源码审阅指出 finishQuit 等待 backend.close 后才 app.quit。初始公开 System Events/AX 窗口列表为空，但后续按精确 PID 的两次 CoreGraphics 只读元数据查询均观察到两个 onscreen 窗口，尺寸 260×202 与 2486×1410，无法取得标题；前者不能证明没有对话框，后者尺寸也不能确定窗口内容。没有截图、窗口文本或交互，不推断确认框或 self-wait，具体未退出根因仍未知。关停原因调查仍只读，未执行第二次 terminate。当时 A18、A09 与 native missing-thread 探针仅准备；后续 A18 与 native 协议证明的实际通过见下文，A09 真人审批尚未执行，A15 实际线程/日志失效仍未验收。141 项测试、bash216 build 与 f6bdd 源码快照状态保持，不能替代这些真实 Desktop 场景。

<a id="latest-a18-transport-evidence"></a>

### 2026-10-11 A18 85368：真实单次物理传输故障、同一 stream owner 从非零 cursor 恢复通过

[浏览器 85368 回执](desktop-probe/result-product-ui-transport-2026-10-11T07-47-10-976Z-85368e5d-95c9-46cd-8b44-d45a19a0fad5.json)实际 pass true、21 项检查全 true、49621 ms；SHA `8e33fa526b0c81d447a2f0312ecf3d2b452a2948277ca8c0611ecf2b15d2cf10`。[Host 2116 回执](desktop-probe/result-product-ui-transport-host-2026-10-11T07-46-21-136Z-2116ace8-e314-4ba1-aa96-457209af534c.json)实际 exit 0、exited true、stderrBytes 0、deadline/cancelled false，SHA `b35077abbfc46b922785e770f25b1df5b0a70d294fc5414a725ccc34bfc538ae`；host/browser 固定 helper 摘要 `1594ee…`/`8a21d9…` 与协调者执行前冻结记录相符。文档 agent 独立核对回执 SHA、检查与恢复字段，不由自动测试替代真实产品运行。

真实生产 root/child 挂载，仍为本轮浏览器的同一面板 DOM、同一 stream owner 1；通过公开 Playwright `WebSocketRoute.connectToServer/close` 在 documented `/api/remote.mux` 仅执行一次 close 4001，默认转发 frames、framesModified 0。共观察两个 route、两个物理 socket、一次 closure，componentRemountsDuringFault 0；故障前 beforeCursor 8、carrierGeneration 1，原 owner SDK 自动恢复后的 afterSeq 8、carrierGeneration 2，native generation 保持 1。ready highWater 8 后接 seq9，至终态 seq20；独立核对 seq1–20 连续、event ID 唯一，同一 standby/thread/turn、完整八条真实 command.output、一次 command.started 与一次 command.completed，无重复事件。检查同时确认实际八行精确 aggregate、原面板可见历史、一个 completed message/outcome、零审批与零 file change。

本轮命令保留开头 3 秒等待，故障发生在真实首行已经到达后；有限 A05 八行输出场景通过，不解释或抹去旧无开头等待场景的首行缺失。浏览器记录一条 warning，message SHA `80531154a57d06aa19126c940c48a98d717a45247d06bf4e6ddd4ee202d1759b`，不声称 console clean。create accepted revision1、自有 standby archive accepted revision26、恢复原已知 main 与自有 parent archive 的检查/清理均通过；helper 禁用仍待独立确认，不预记完成。

A18 在本轮实际有限产品挂载与物理传输恢复场景通过，更新当前剩余项；旧 b21ad ready 超时与 2dfa9 未触发传输故障的历史回执均保留。浏览器 carrier 故障不等于 A08 native crash/ACK 阶段崩溃，也未测 N01 延迟百分位；A07 正常退出失败及恢复未验证、A09 真人审批未执行、A15 真实失效未验收状态保持。没有本轮源码修改，141 项检查、bash216 build、f6bdd A17 不变。

<a id="native-missing-thread-protocol-evidence"></a>

### 2026-10-11 native fb173：真实缺失线程协议证明通过，未执行产品 A15

[07:50:36 fb173 回执](desktop-probe/result-native-missing-thread-2026-10-11T07-50-36-638Z-fb173a5c-d644-4c37-86b2-8a4efa896744.json)实际 pass true、13/13 checks；独立文件 SHA `7b392e9c78ab72a52f5b11bcf46811f7e4823a41dddac50fa85632d71846155f`。真实 Desktop `ctx.subprocess` 管理独立 native app-server，经官方公开 `JsonRpcLineTransport`，握手确认为 `0.153.4`，只发送 initialize、thread/read、thread/resume 三个请求。对随机缺失 UUID 的两个方法均观察官方 ResponseError、code -32600、data absent、exact canonical native message 匹配；结果只留布尔事实与摘要，不输出原始 UUID/错误文本。零 server request、一个 notification；doneSettled、managedRangeExited 均 true，实际 outcome exit 0、signal null、streamFailed false。

无推理、create/delete 请求，未访问 native 存储或认证文件、无故意 native 存储修改、无 Profile 修改；初始化可能执行其正常 housekeeping，不声称完全没有 native 内部写入。协调者冻结 helper SHA `cb0dcb8fa669eb05e27dd15deffa440925cc9d9c463a30a70a4788913505c1ee`，结束后仅禁用本轮自有 helper 声明，Profile 后置 SHA `266ec2995d9589c4f6c513ae5e0d01051577253e4766e6ecf03c65817c692804`，此前内容完整保留、已禁用 A18 行未改；不混淆探针无 Profile 写入与协调者后续自有行清理。

`installedProductClassifierExercised:false`、`actualA15Completed:false` 明示：真实协议证明补充了固定源码和 fixtures，但没有让已安装产品的原映射恢复路径失效，也未删除真实 thread 或注入 journal 写失败。A15 的实际产品故障验收仍待完成，不能升级通过。

协调者另行只读复核 A08 的阶段障碍：当前公开 seam 尚未提供精确 write/ACK barrier；[controller prepare](../src/service/agent-controller.ts#L140) 的 dispatch_prepared 在 start request 之前已提交，wrapper 收到生产 request 时已越过 prepared 边界；SDK 双层中转不能保持完整 ID/错误语义，flush 也不证明 durable commit；submitted 既可由 [turn/started](../src/service/agent-controller.ts#L236) 提前写入，也可由 [ACK 路径](../src/service/agent-controller.ts#L153)写入，不能仅凭 submitted 证明 ACK 持久提交。当前尚未取得三处精确 crash-stage barrier，normal stop/浏览器断连都不能替代 A08；保留 P0 待验，不扩充或降低范围。当时 A09 真人审批仍仅准备；随后准备 helper 的首次实际失败见下节，真人审批仍未执行。A07 最新退出失败与 verify 待完成状态不变。

<a id="latest-a09-preparation-evidence"></a>

### 2026-10-11 A09 准备：首轮零场景失败，后续已创建 ready 场景但守卫失败、真人未审批

[07:57:09 c4fb 浏览器回执](desktop-probe/result-product-human-approval-2026-10-11T07-57-09-801Z-c4fb2a62-e1a9-4119-b92b-9ac4410506f5.json)实际 pass false、phase initial、checks/observations 均空，failure `BROWSER_RUN_FAILED`，humanUiPositive/readyForManualHuman/approvalAnswerAttempted/mutationUncertain 均 false、identity 摘要均 null；SHA `acd63d51937fa7de709c47b4761012476b789a159ba30c7027f45be3563ef731`。[对应 Host 回执](desktop-probe/result-product-human-approval-host-2026-10-11T07-57-09-808Z-c4fb2a62-e1a9-4119-b92b-9ac4410506f5.json)实际 exit 1、exited true、signal null、cancelled false、stderrBytes 0、summary phase initial，syntheticResourcesRetained false；SHA `3c96e278e6e9f2b325dbd583c25af2d7aeb4d8e185484a1f201336dbc6e9bcb2`。首轮约 10.6 秒，在 preflight 日志与场景创建前结束；文档 agent 独立核对引用 checkpoint 不存在，无审批提示或真人 UI 操作。浏览器 resourcesRetained true 是通用失败标记，与 Host false、空身份和不存在 checkpoint 不一致，原回执保留，不据该标记声称创建或保留了资源。失败原因仍在只读诊断，不预先归因 module loader。

[公开 preset 只读 d2fbd 回执](desktop-probe/result-product-approval-preset-readonly-d2fbd23a-6c8e-42a6-aa37-fe9f7baeb730.json)另行实际 pass true、sceneMutations 0、asOfSeq 3，已知 main 的 actual/default preset SHA 均 `fe6d3468cf5c74d8ec2a95b40f2e05338c37a4202f8fad692d2b64a9cf9b468a`、actualEqualsDefault true；文件 SHA `7a9d6bcf80b568feb71940791f5db3cf49a42fce31b4ca8b5b3884c205cfb674`。协调者通过公开 sessionProjections 的 agentPreset 只读取证；范围限已知 live session，生产浏览器仍须独立核对当前 mainView。此证明不代表审批场景已创建或 ready，也不能替代真人审批正例及其余负例。

[08:05:09 9baea 浏览器回执](desktop-probe/result-product-human-approval-2026-10-11T08-05-09-265Z-9baea172-ebae-495b-9607-d6aafa9fdaca.json)后续实际 pass false、phase ready、stage manual_scene_observe，16 项检查中 15 项通过，唯一失败项 `no-parent-approval-log-events`、failure CHECK_FAILED；SHA `6915f7dab37a46dbd1a7b9cb0f3ffd31b02303a3444e9fea2b7743705092e34a`。同一 owned parent 的一次真实 create、精确参数/消息回执、原 thread、两端 terminal/空队列/零审批、初始 ready turn 无 command/file/approval、父会话无额外 turn 的检查均通过；readyForManualHuman true、resourcesRetained true、mutationUncertain false，humanUiPositive 与 approvalAnswerAttempted 仍 false、approval 摘要 null。真人尚未发送下一轮审批提示，native approval 尚未触发；ready 是准备状态，不能覆盖整体失败或升级 A09。

[对应 9baea Host 回执](desktop-probe/result-product-human-approval-host-2026-10-11T08-05-09-274Z-9baea172-ebae-495b-9607-d6aafa9fdaca.json)实际 exit 1、exited true、cancelled false、stderrBytes 0、summary phase ready；SHA `2d1fc72975adfa42d416310f7b6a4199fad35e6cbb64053c9177a357c3f6f3de`。保留 19 条源 preset 顶层声明、新增一条工具声明，七项 standby 模型工具可见、modelApprovalEntryAbsent true；syntheticResourcesRetained 与 keepHelperPresetAndProductionPluginAliveUntilManualReview 均 true，未归档场景、未重复 create、未自动批准。协调者冻结 Host/browser helper SHA `4aba23765d7bd51647e1eeae6dccf73526fac4362618a9d91d12dabae2ea4395`/`ec4c7a180083e61fcbb410f59c1615ba69a1600dfe887fd003865c93298c3d6d`。本轮 loaderDiagnostic 观察 loadReassignments 1、registrations 1、factoryMaterialized/applyInvoked/observerRegistered/observerApplied 全 true；协调者针对 loader 重设初始化机制修正实验 observer，首轮失败原回执保留。父审批日志守卫失败涉及的实际事件类型与数量尚未独立确认，不将普通 policy 事件确定为根因；独立只读 monitor 已准备但未运行，不预记通过；标题调整的后续实际通过见下段。私有 ready checkpoint 不复制至项目，不输出原始 session/thread 身份或提示 nonce。

[08:11:09 7edd 自有 parent 标题调整回执](desktop-probe/result-product-human-approval-rename-7edd8f70-3643-4725-aca5-c556067adb70.json)实际 pass true、六项检查全 true、renameAttempted true、renameUncertain false、acceptedSeq 26，公开标题及投影匹配 `A09 审批测试 · 9baea172`；文件 SHA `8d71a65af1c0026903036cc9ae014a8ac830eecce30f406d6204213057f40bfc`。协调者仅执行一次公开 metadata rename，无 agent turn/send/approval、sceneMutations 0；本轮 rename helper 声明随后禁用，原 A09 prepare helper 与复制 preset 为真人测试保留，private ready checkpoint 未改。该标题便于选择同一自有场景，不代表真人审批已发生。

最新 A09 状态为已保留 ready 场景但准备检查未全通过，真人 native approval 未执行、验收待完成；不得自动批准。新实验 helper 不属于 f6bdd 的产品 TS 审计快照，产品源码未改，141 项自动检查、bash216 build 与 A17 状态保持。文档 agent 未进行生产打包或产品操作。

<a id="latest-a01-a04-ui-evidence"></a>

### 2026-10-11 A01/A04 b2d620 UI 实际局部证据：一次创建、读取输出通过，steer 前失败

[08:07:42 b2d620 浏览器回执](desktop-probe/result-product-ui-action-2026-10-11T08-07-42-756Z-b2d620eb-78aa-4d0f-9e42-c7306d46ce58.json)实际 pass false，八项已记录检查全 true、phase one-real-ui-create、failure RUNNER_FAILURE，durationMs 29375；独立 SHA `61e8063880dc4f42dec31db611e492d3f7eee2ef3682f26066c071965b621be3`。[对应 af246 Host 回执](desktop-probe/result-product-ui-action-host-2026-10-11T08-06-57-097Z-af246375-d61a-44fc-acac-77e0bd00c6f5.json)实际 exit 1、exited true、signal null、stderrBytes 0、deadline/cancelled false；SHA `90922dc44c93fc75889e6f5617b35f51beea0bed99d9f4607dae1287d000eb96`。两端 host helper SHA `e276ad55d5bc26c1fd1c2d740b373761e18b1e629b7fd830f3d301e0e05ab548` 匹配，browser helper SHA `272fa43b83ac8dc3ed6473a62bedebe7c7e6f9e5cfbc7644075b64ecb5993cf1` 与冻结记录一致。command 只读取本项目公开 manifest，其 file SHA 与已记录 `67b0ad…` 相符，不读取认证/环境或私有文件。

DOM 真实 createClicks 1、sendClicks 0；保存公开 human MessageRecord 的 request/message 摘要，acceptedFeedbackVisible true，精确 prompt 与 UI 接纳回执检查通过。public operations child 的 session.create 已解析可调用且 envelope 收到，生产 panel child 本身该 namespace 未注入的事实保留，不由另一个 child 冒充。协调者观察一次 command.started 与 stdout 的 manifest 三行和 BEGIN 标记，real-file-read-output-before-ui-steer 检查通过。末次记录 nativeGeneration 1、execution running、revision14、原 thread/turn、一个 submitted human message、approvals/outcomes 均空；没有 terminal 或 command exit 0 证据。

随后动态 DOM locator 阶段失败，回执仅留 sanitized message SHA，尚不足以确定具体 selector/调用根因；未触发 send/steer，未重放 create。receipt 将 A01 标成 not exercised；本段仅记录实际创建/读取的局部 UI 证据，不将完整 A01 UI 升级通过。A04 UI 成功 native steer 未执行，先前公开 RPC 场景通过状态保留。cleanup 明确保留已确认自有 parent/standby，actionsCompleted false、mutationUncertain/humanApprovalRequired false，未归档；协调者确认 managed process exit 1 后仅禁用本轮自有 helper 声明。A03 排队、A09 审批、A08 crash 与 A18 故障重连均非本轮验收内容。

产品源码未改，141 项自动检查、bash216 build、f6bdd A17 快照状态保持；本轮 helper 的八项局部检查不能替代完整产品 UI 验收。后续只读终态核对在初始 main 守卫失败，未补充终态证据，见下段。

[08:20:37 5886 只读诊断回执](desktop-probe/result-product-ui-action-readonly-diagnostic-2026-10-11T08-20-37-113Z-5886ec26-3f37-480e-b23b-9e2b45620edd.json)实际 pass false、836 ms；production root/child 检查 true、known-initial-main false、failure CHECK_FAILED。文件 SHA `9c0fd7dceed3dc495c476a540b49100644a056e1dbbca21439def7f13344e9d4`；[对应 3bbbb Host 回执](desktop-probe/result-product-ui-action-readonly-diagnostic-host-2026-10-11T08-20-36-096Z-3bbbb7af-2a89-45d9-89aa-4692d3c93f6e.json)实际 exit 1、exited true、signal null、stderrBytes 0、deadline/cancelled false，SHA `f83f4b00aedda443148f3246c046f52b65d8b82f9dba07717672976ee664e5b0`。两端 noDomainWrites true，helper Host/browser SHA `7f8dc6808ce9e9ada3a4cffca5d4de5d2ac9580c74cd808aff90e8eafb4a4b78`/`d69ce7fe07ee3cd54bab511a9e4c83478442b6602cbebb1490a0c14a5e8fff07` 与冻结记录相符。尚未选择自有 parent、读取 standby list/status/output/events 或执行 DOM diagnostic，无 native 写入；不据 root/child 可用推断已有终态。回执未记录实际 main 的摘要或数量，不能确定是选择状态还是 context readiness 所致，也不把静态 wait 条件疑点升级为实际根因。协调者在 managed exit 后仅禁用本轮 helper，A09 原 ready 场景、准备 helper 与标题保持；旧 b2d620 局部证据和完整 A01/A04 UI 待验状态不变。

<a id="desktop-incident-and-web-isolation"></a>

### 2026-10-11 Desktop 验收配置事故、用户配置恢复与独立 Web 迁移

**事故已确认，完整产品验收仍未完成。** [08:31:45 宿主崩溃日志](</Users/mac/Library/Logs/DeepSeek Harness/crash-2026-10-11T08-31-45-548Z-host.log#L12-L20>)与后续 [08:31:49 日志](</Users/mac/Library/Logs/DeepSeek Harness/crash-2026-10-11T08-31-49-582Z-host.log#L12-L20>)记录 required `modules` 激活失败：同一个 `dsh-codex-standby-desktop-probe` 包解析到同时启用的 restart、tools、human-approval 三个验收入口。[同版本客户端模块实现](</tmp/dsh-standby-dev/runtime/node_modules/@deepseek-ai/dsh-client-modules/lib/index.js#L833-L876>)在一个包存在多个 active source 时抛错；[探针清单](desktop-probe/package.json)声明了 `dsh.client`，因此这些入口并非可任意同时挂载的独立纯宿主 helper。责任是验收配置未隔离和未清理，不是已证明的生产插件故障。热加载曾成功不能证明冷启动时这些入口可以共存；恢复这组入口仍会重现风险，不能称为自行消失的临时错误。正式[包清单](../package.json)的发布范围不包含这些验收脚本。

故障前完整 Profile 备份为 25,995 字节，SHA `f5a6d676eb651ffbb7e05689552172692ce65ee452c54b0ace89d32b0fdb7537`，与验收结束时配置一致，保留在本机私有位置，未复制其内容到仓库。之后生效配置被精简、bundle 列表仅剩 base/web-app。[同版本 Desktop `sanitizeProfile`](</tmp/dsh-standby-dev/desktop-shell-restart/main.js#L3400-L3425>)明确会把补丁重命名为时间戳备份并仅保留恢复 bundle，保留已安装依赖；观察结果与此恢复机制一致，但未取得调用审计，不能断言是哪个操作人或哪次按钮触发，也不能写成崩溃逻辑自动删除模型配置。

协调者修复恢复旧备份前 197 行的十个用户配置项，合并较新的 `magpie-responses` 提供方与 `codex/gpt-6-astra` 默认模型，恢复官方 Codex、better-sidebar、chat-manager、cost-meter 四个 bundle。[当前 Desktop 清单](</Users/mac/.dsh/profiles/desktop/package.json>)与[当前补丁](</Users/mac/.dsh/profiles/desktop/cordis.patch.yml>)已读取复核；这些是会继续变化的本机配置，不作为不可变产品验收回执。所有验收入口及生产 standby 根均不再挂载，已安装链接保持但不激活；修复前现场和原完整备份均保留，没有重放 create/send 或清理用户历史。

用户随后手动重启 Desktop。协调者记录新 shell PID `98738`、host PID `98767`、端口 `19387`，未观察到新增崩溃日志；[本机脱敏恢复观察](</tmp/dsh-desktop-repair-1791710781075/recovery-verification.json>)明确 `thirdPartyUiIndividuallyVerified:false`。先前自动重启 job 在应用重启后丢失，未产生监督器结果文件，因此不声称自动监督重启通过，也不把当前恢复算作 A07 的原 thread verify。各插件 UI 未逐项复验，原 A01–A18 状态不升级。

用户授权后续使用独立 `dsh web` Profile `standby-dev`、端口 `19388`。仅换 Profile 名不足以隔离默认会话/JSON 存储；最终覆盖层为 sessions、storage、attachments 配置独立根目录，插件数据也使用该 Profile。仍共用原 `DSH_HOME`、指令、凭证及 native Codex 环境，不声称账号/原生历史完全隔离。Web helper 包不得声明 `dsh.client`；不再把这些验收入口放回日常 Desktop。Web 证据单独标注，不能追认 Desktop 专属验收。

首轮用解包 CLI 配合托管 Node 启动失败，原因是 `node-addon-require-builtin` 的 node-v137 原生绑定不匹配，不能归为产品插件失败。改用本机官方 `/usr/local/bin/dsh` 启动器后，协调者观察到 Web PID `99400` 在 `19388` 监听，未认证 HTTP 返回 `401`，符合认证入口的响应；此观察仅证明服务监听，不证明浏览器、面板、生产 RPC 或产品验收通过。本条记录时真实浏览器验证尚待完成。使用官方 `dsh` 启动命令和该版本支持的 `--profile`、`--patch`、`--host`、`--port`、`--no-open` 参数，不把解包后直接用任意 Node 启动写成已验证安装方法。

<a id="latest-desktop-readonly-ready"></a>

### 补记 2026-10-11 08:30 Desktop ready 只读诊断：诊断完成，A01 仍未通过

[08:30:30 e65db 浏览器回执](desktop-probe/result-product-ui-action-readonly-ready-2026-10-11T08-30-30-208Z-e65db1b9-b204-40db-ae7a-fb5d22830531.json)实际 pass true，明确仅表示诊断完成；六项身份/就绪守卫通过，耗时 1,305 ms，无 browser error、无 domain writes。[对应 f7198 Host 回执](desktop-probe/result-product-ui-action-readonly-ready-host-2026-10-11T08-30-28-740Z-f7198a10-f891-463e-9661-dc18299a816b.json)实际 exit 0、exited true、stderrBytes 0、deadlineReached/cancelled false。这是事故前已有轮次的补记，没有重新挂载 Desktop helper。

保持 generation 1、原 thread/turn，公开读取确认 idle、一个 completed human message、一个 completed outcome、一个 exit 0 command、精确五行 stdout、原文件 hash 不变；DOM 确认命令输出可见且五行匹配、一个精确 OLD 答复。原 send form locator 为 0，relative locator 为 1，支持定位器存在问题，但不能倒推出旧失败轮的精确失败语句。27 项 A01 谓词中 25 项为 true，`onlyExpectedItemKinds` 与 `noWriteOrApprovalEvents` 为 false，故回执 `A01:false`、`A01PublicEvidence:false`。额外事件种类未记录，不能仅从失败谓词断言发生文件写入或真人审批；完整 A01 未升级。`A04` 明确 not exercised、no supplement sent，未补发消息或推理。

<a id="web-cold-start-smoke"></a>

### 2026-10-11 10:01 独立 Web 冷启动 smoke：八项检查通过，尚未执行产品 RPC

协调者停止并重新启动官方 `dsh` 管理的独立 Web 宿主后，[10:01:30 b453 浏览器回执](web-probe/result-smoke-2026-10-11T10-01-30-377Z-b453342b-81dc-4c2d-9c9d-e114dce54672.json)实际 pass true、八项检查通过、耗时 1,056 ms。回执记录隔离 loopback URL、生产客户端仅一个注册、root/panel 各一个、无 Desktop probe client、generated namespace ready、真实 DOM 面板可见、会话快照 ready、无页面错误；errors/warnings、consoleErrorCount/warningCount 均为空或零。browser/host helper SHA 分别为 `21d5a83828e166f66327a15c1e77f1dc9474a0c769b4fbf0d331e39f5348539d`、`9e4acb70f79251f934e2809ac09f39abf4a9062767ec0ce056c9ada635c89fe4`。

[对应 8d8cf Host 回执](web-probe/result-smoke-host-2026-10-11T10-01-29-158Z-8d8cfa2c-f352-4b31-a811-9a1de4b7685b.json)实际 exit 0、signal null、exited true、deadlineReached false、stderrBytes 0，summary pass true/checkCount 8。两端无 standby 写入，浏览器明确 `noInference:true`。`mainCount:0`、`list:not-exercised-no-unique-main`：`public-list-if-main-exists` 是条件检查通过，不代表调用过 list；仅确认 generated namespace 可用，未执行产品 RPC。该轮证明独立 Web 的有限冷启动和面板冒烟加载，取代前节当时“浏览器尚待验证”的状态，不证明 A01–A18 行为、推理、真人审批或原 thread 恢复，也不追认任何 Desktop 产品验收。

### 2026-10-11 Web 故障验收准备：仅源码审阅，尚未注入故障

A08 的发送前场景可通过公开队列暂停、入队以及只读核验自有插件 journal 中尚无对应 `turn.start` intent 来建立切点；ACK 后场景必须查到对应 intent 的 `confirmed` 提交和 message/turn 绑定。`submitted` 本身不足以证明 ACK，因为 `turn/started` 通知也会提交该状态（[controller](../src/service/agent-controller.ts)）。已写出但未 ACK 的场景还缺确定性观测：`dispatch_prepared` 发生在调用前；固定版本公开 SDK 的 `flush()` 能证明此前本地 pipe 写入回调完成，但不能证明 native 已消费或执行请求。现阶段未增加 observer，也未执行这三个真实 Web 故障场景。

普通 `SubprocessHandle` 不提供 native PID 或任意 signal 接口。故障实验若使用外部 OS 信号，必须先确认目标属于隔离 Web 宿主、专用真实 cwd、唯一 app-server 以及相同 PID/启动身份；生产清理仍使用官方 `terminate()` 和 `waitForExit()`。不把直接 PID 消失当作整个管理范围及所有后代退出的证明，也不读取 provider 私有对象。

A15 日志故障可针对独占测试窗口中的自有 journal 验证：先确认暂停、无活动工作，校验 canonical 路径、普通文件、所有者、inode 与原权限，再只移除该文件的写权限，发出一次新公开请求并检查失败回执和内容不变。预期是 `codexStandby/STORE_WRITE_FAILED` / `journal.commit`；[repository](../src/persistence/repository.ts) 在 append 失败后冻结整个仓库，恢复权限不会解除冻结。因此必须最后运行、在 finally 恢复权限，再重启隔离 Web 只读核验；不得自动重发。当前未执行权限故障。

真实线程删除分支仍在审查。[Codex 固定版本 app-server 文档](https://raw.githubusercontent.com/openai/codex/rust-v0.153.4/codex-rs/app-server/README.md)规定 `thread/delete` 会删除目标及派生子线程，并运行 SessionEnd hooks；[生成参数](../src/protocol/generated/v2/ThreadDeleteParams.ts)没有非递归选项。不能只凭目标 UUID 和空闲时间执行删除；当前没有删除线程、修改 Codex 原生文件或列举用户历史，也没有新增 A15 通过证据。

<a id="web-ui-first-preflight-failure"></a>

### 2026-10-11 10:18 首次 Web UI 操作尝试：无已注册 workspace，预检停止

[10:18:01 e361 浏览器回执](web-probe/result-action-2026-10-11T10-18-01-601Z-e3610dee-9344-4345-bbed-c03a44c9297b.json)实际 pass false、completed false，耗时 898 ms；公开上下文快照 `ready:true`、`workspaceCount:0`，以 `PREFLIGHT_BLOCKED_NO_REGISTERED_WORKSPACE_OR_PUBLIC_CONTEXT` 停止。尚未进入父会话修改或 standby 操作阶段，createClicks/sendClicks 均为 0、receipts/checks 均为空、mutationUncertain false，无推理、无 `codexStandby` RPC。不能将公开快照已就绪等同于可用工作区已注册。

[对应 10:18:02 Host 回执](web-probe/result-action-host-2026-10-11T10-18-02-544Z-e3610dee-9344-4345-bbed-c03a44c9297b.json)实际 exit 1、signal null、exited true、deadlineReached false、stderrBytes 0；此轮是预检失败而非超时。浏览器 errors 为空，warningCount/consoleErrorCount 为零。host/browser helper SHA 分别为 `84bb007c864a2c1b94eeb1b9d72028f41cbd6bbe2a1aa42c9e30638af4596a70` / `77ad4583802909092b14e9a4e9bcab05eff4f5af54c345d13d369aeb7a3dad15`。

协调者已写入私有一次性 claims，公开回执 `oneShotClaimed:true`；这属于探针运行记录写入，不代表领域操作，不能概括为完全没有文件写入。cleanup 中的 retain-synthetic-parent-and-standby-for-review 是通用失败策略，本轮未创建合成 parent/standby，不能据该标签推断存在需保留的对象。公开项目 workspace 注册正在准备下一轮，此处没有注册完成或重试成功证据。A01、A04 及其他产品场景均未执行；此前 Web cold-start smoke 通过记录与历史 Desktop A01–A18 状态保持不变。

<a id="web-ui-create-readonly"></a>

### 2026-10-11 10:24 Web UI 创建后失败与 10:31 只读复核

[10:24:11 b7bb 操作回执](web-probe/result-action-2026-10-11T10-24-11-648Z-b7bb7506-8817-4a89-bdb5-46a2903a0f8e.json)记录 workspace 注册 created/snapshotConfirmed true，五项检查通过；真实 create 点击一次、send 零次，收到 human 消息及可见 accepted feedback，已观察真实文件读取输出。随后在 `one-real-ui-create` 阶段报 `ACTION_FAILED_OR_UNCERTAIN`，pass/completed false、mutationUncertain false、耗时 32,792 ms；当时原 turn 仍 running，尚无终态。[对应 Host 回执](web-probe/result-action-host-2026-10-11T10-24-24-649Z-b7bb7506-8817-4a89-bdb5-46a2903a0f8e.json)实际 exit 1、signal null、exited true、deadlineReached false、stderrBytes 0，不是宿主超时。浏览器 errors 为空、warning/consoleErrorCount 为零。保留自有场景，未自动重发 create/send。

[10:31:28 99d 只读回执](web-probe/result-action-readonly-2026-10-11T10-31-28-149Z-99d7a63a-2916-4981-a87e-e70401064281.json)pass true、noDomainWrites true、十项步骤通过、耗时 1,330 ms；[对应 e13 Host 回执](web-probe/result-action-readonly-host-2026-10-11T10-31-26-779Z-e13f73b7-d5b7-499c-b43b-b3f214cbbb9d.json)exit 0、signal null、exited true、deadlineReached false、stderrBytes 0、noStandbyWrites true。公开 status/output/events 分页读取完成，原 thread 相同、原 turn outcome completed，一条 completed 消息、无 active turn、无 pending approval、OLD 答复匹配；一个 command completed、exit 0、未截断、精确五行输出，输出非 partial、无 error。十五条公开事件包含 command.completed 与 turn.terminal。因此原 native 工作已完成，不把前轮探针失败等同 native 工作失败。

协调者在 Web 重启后执行本次只读核对，execution 为 paused、lifecycle active，保留原 thread 与已完成终态；没有恢复活动工作。DOM 的精确命令摘要、command card、BEGIN 输出和可见可用 textarea 检查均通过，relative form/delivery/send 各一个；这只证明本轮已测试定位器可用，不能定位此前泛化阶段失败的精确原因。delivery selection 因 `owned-turn-not-confirmed-idle` 跳过，未发送 steer；精确命令及完整 UI 终态验收补充仍待执行。A01/A04 不升级，这也不构成 A07 原 thread 恢复活动 turn 验收。

### A15 线程删除源码审阅补充：后代范围与冷历史的证据限制

协调者按固定 `rust-v0.153.4` 标签审阅 [thread_delete](https://github.com/openai/codex/blob/rust-v0.153.4/codex-rs/app-server/src/request_processors/thread_delete.rs)及 [thread_manager:907–941](https://github.com/openai/codex/blob/rust-v0.153.4/codex-rs/core/src/thread_manager.rs#L907-L941)：删除后代集合取持久关系图与 live edges 的并集，持久图 status 过滤为 None，包含 closed 关系；cwd、标题和目标当前空闲不能替代该关系范围证明。

固定标签的 [rollout policy:91–148](https://github.com/openai/codex/blob/rust-v0.153.4/codex-rs/core/src/rollout/policy.rs#L91-L148)将 `CollabAgentSpawnBegin/End` 和 `ItemStarted` 作为 transient；`ItemCompleted` 中的 `CollabAgentToolCall` 仅保存于 Paginated 路径，不在 Legacy 保存。[history builder:447–470](https://github.com/openai/codex/blob/rust-v0.153.4/codex-rs/app-server-protocol/src/protocol/thread_history.rs#L447-L470)又忽略原始 `FunctionCall`。因此冷 `thread/read` 没显示 spawn 不能单独证明没有子线程，不能把持久历史中未出现的事件等同未发生。

本地[生成 ThreadListParams](../src/protocol/generated/v2/ThreadListParams.ts)没有上游源码中的 parent/ancestor 字段，可能与实验性生成选项有关，尚未证明本机公开协议支持这些字段。未发送未知过滤参数、未广泛列举用户历史、未执行 delete。无缺口的 live 观察可作为候选验证方法，但不能据此声称普适证明；V2 与 resume 路径仍未验证。以上均为源码审阅和证据边界，A15 仍未通过。

<a id="web-a01-composite"></a>

### 2026-10-11 10:37 扩展只读复核：本场景 Web A01 组合证据完成，A04 仍待验证

[10:37:55 29a 扩展只读回执](web-probe/result-action-readonly-2026-10-11T10-37-55-943Z-29a4a1c5-4f9c-460d-afcb-e67f12754a94.json)实际 pass true、十五项步骤均 ok、noDomainWrites true，耗时 1,334 ms。[对应 3ae Host 回执](web-probe/result-action-readonly-host-2026-10-11T10-37-54-570Z-3ae9e616-dfa0-4bb0-9b14-9b9aca52ba83.json)实际 exit 0、signal null、exited true、deadlineReached false、stderrBytes 0、noStandbyWrites true，summary checkCount 15。host/browser helper SHA 为 `ac68c8ec39323acb1ccf4333c53ea032c1ad866337229a6a51c4e43de45923ac` / `842d87d36cf9fc2e3a195bf8b580ccc9ca6bedc660d1bc62c8763a20e7d0fc44`。

本轮仍指向 b7bb 的原 parent/standby/thread/turn，保留一条 completed 消息、completed outcome、无 active turn 和 pending approval，execution paused。公开输出新增确认 `displayMatched:true`，命令 exit 0、五行精确输出、未截断且非 partial；DOM 新增确认 `commandExactFiveLines:true`、原最终答复可见（精确匹配数量 2）。结合前轮真实 create 一次、human 消息精确 prompt 与可见 accepted feedback，形成本场景完整的 Web A01 创建至原结果展示组合证据。该结论跨操作回执及只读回执取证，不改写 b7bb 原 pass false，也不把 Web 验证算成 Desktop A01 通过。

本轮选择 steer 仅修改客户端选择状态，未填充消息、未点击 send、未派发新的推理；relative form 与精确 delivery hint 各一个，空消息时 sendDisabled true。十五项步骤包括这些 UI 检查通过，不表示 A04 实际 steer 通过。原 b7bb 泛化失败的根因仍未知；本轮没有恢复队列或活动 turn，不升级 A07。后续新操作轮仍需独立结果，不在本记录推断其成败。

<a id="web-probe-locator-diagnosis"></a>

### 2026-10-11 10:42–10:57 Web 探针定位与最终可见性检查

[10:42:53 128ab 操作回执](web-probe/result-action-2026-10-11T10-42-53-099Z-128ab1dc-649a-4a71-8a39-87e02165ea92.json)五项检查通过后在 `ui-delivery-hint-wait` 报 TimeoutError，create 1/send 0、耗时 32,242 ms、pass/completed false、mutationUncertain false。它给出了比此前 b7bb 泛化失败更精确的失败阶段；不能据后续修复追改旧回执。

[10:53:48 15daf 只读诊断](web-probe/result-action-readonly-2026-10-11T10-53-48-387Z-15daf11b-ffde-4a88-bf47-e14e2b194e5b.json)十三步通过、noDomainWrites true、耗时 1,139 ms。在本地填入草稿前/后/清空恢复后，exactLabel 与 relativeForm 数量均为 1/0/1，而 exactTextboxRole、stableForm、stableTextarea、stableSend 始终为 1；填入后 stableHint 为 1 且可见，relativeHint 为 0 且不可见。草稿和 delivery 选择已恢复，未发送消息。该实验直接证明精确 label 派生的探针表单定位器受填入文本影响，提示本身仍然可见；不把它描述成产品丢失提示。browser helper SHA 为 `439a3af17aff5ec9cf924be5d0f9c9134179b127f998491a2706a1a2e0526ba7`。

[当前操作探针](web-probe/action-browser.mjs)改用精确名称的 textbox role 筛选表单，并在填充前后检查 form/textbox/send 各唯一；未修改产品 UI。[10:57:47 e18 操作回执](web-probe/result-action-2026-10-11T10-57-47-655Z-e18bff76-c1d1-4416-85b7-2b20317a60d2.json)真实 create/send 各一次，已确认同 panel/thread/turn/generation 的 native steered 状态、两条 completed human 消息、精确命令输出与文件未改变，但最后 `actual-ui-file-read-output-and-new-final-answer` 检查 false，因此整轮 pass/completed false，耗时 42,885 ms。最终 UI 即时检查存在时序问题；探针随后改成在既定 budget 内等待最终答复 visible，再检查匹配数量与可见性。后续成功验证该等待方式，不追改 e18 的失败记录。

<a id="web-ui-a01-steer-pass"></a>

### 2026-10-11 11:04 Web 单轮通过：有限 A01 与 A04 成功 UI steer 路径

[11:04:24 b697 操作回执](web-probe/result-action-2026-10-11T11-04-24-726Z-b69727fc-c24b-4aa8-94dd-b77abf38a76c.json)pass/completed true，17 项检查全部通过，耗时 47,661 ms、mutationUncertain false；[11:04:25 Host 回执](web-probe/result-action-host-2026-10-11T11-04-25-669Z-b69727fc-c24b-4aa8-94dd-b77abf38a76c.json)exit 0、signal null、exited true、deadlineReached false、stderrBytes 0。browser errors 为空，warning/consoleErrorCount 为零。host helper SHA 保持 `996b7b9d6253cad2d9bc130361bd505cab8d07452a3ed130e973c64efa4d80ac`，browser SHA 为 `4fd7ca8b84d208a4ae1aa4d7acd470479f98eadeda9e0f4023d62dd9215a4c11`。

本轮真实 UI create/send 各一次，两条不同 request/message 的 human 消息均完成；补充之前检查同一 active turn，之后公开状态确认 `steered` 且原面板对应消息可见，panel node、thread、turn 与 generation 1 保持一致，无额外 turn。保存消息的回执本身不证明 native steer；这里同时具备 native acknowledgement 的公开状态与对应 UI 证据。终态 idle、无 active turn、单一 completed outcome，最终请求替换为 NEW 的答复在 UI 精确匹配两处且可见。

真实命令仅一次、started/finished 各一次，display 匹配，输出精确五行（公开文件前三行与两个本轮标记），exit 0，未截断、非 partial；工作目录匹配审阅项目，包名与版本断言通过，读取前后公开包文件哈希不变。UI 命令输出也精确匹配。此轮为有限 Web A01 的直接单轮通过证据，补充此前 Web 组合取证；A04 仅成功 UI immediate supplement/steer 路径通过，拒绝、unknown 与相关竞态分支未强制触发。Web 结果不升级 Desktop 验收，也不代表完整 A04 或 A01–A18 完成。保留合成 parent/standby 供复核，未自动领域清理。

<a id="web-a12-remote-denial"></a>

### 2026-10-11 11:07 A12 Web public Remote 跨父拒绝与原状态不变

[11:07:01 a3f 浏览器回执](web-probe/result-action-2026-10-11T11-07-01-331Z-a3f73c9a-74c4-4c94-9fe7-14d09e7bb0f6.json)pass true、phase completed、12 项检查全部通过、mutationUncertain false；[11:07:02 Host 回执](web-probe/result-action-host-2026-10-11T11-07-02-298Z-a3f73c9a-74c4-4c94-9fe7-14d09e7bb0f6.json)exit 0、signal null、exited true、deadlineReached false、stderrBytes 0。独立 [access Host 探针](web-probe/access-host.mjs)与 [access browser 探针](web-probe/access-browser.mjs)位于既有 Web 实验目录；回执记录的 host/browser SHA 分别为 `a1f837a87d7bbfd397d6ea850a5702a1cef83f089394ef35bab8233c77e5c00a` / `940f2f906aa08d1cbf7ab121f59b522824c5b3c7a45e33c76e0ed324008c7b85`，未修改产品源码。

探针复用 b7bb 自有 A 场景及 workspace，先确认原 standby 终态、无活动 turn、无 pending/reply_prepared/unknown 审批。新建一次合成 parent B，选中并确认其为唯一 retained main。携带合法参数的跨父 status/send/stop/approve 各调用一次，均返回 `codexStandby/ACCESS_DENIED`、stage `ownership`；approve 使用预先确认不存在的合成 approval ID 与 `decline`，没有处理真实 pending approval。另一次 status 使用 `ownStandbyId + '/..'` 畸形身份，返回相同拒绝码、stage `store.identity`，在存储路径解析前拒绝。

前后原 A 的公开 status SHA 同为 `2a833df18859a5eca5dd1f0c7b56cdddde01a45ce45b1a27c0855be4c0bddc41`；journal seq 均为 29、bytes 均为 36,451、SHA 均为 `d17eb1ecfb47ebd0a08a67d0e3d0f7410ad2beaa32ac6048df2421063f6ccca1`。这证明本轮拒绝没有改变原 A 的公开状态或日志；本轮确实创建了合成 parent B，不能概括为没有任何领域写入。结果仅覆盖 Web public Remote ownership 拒绝与畸形身份校验，模型工具负向场景未执行，真实 pending approval 场景未执行，Desktop 与完整 A12 验收均不升级。

<a id="web-a08-before-send-crash"></a>

### 2026-10-11 11:14 A08 Web before-send 原生崩溃子场景

[11:14:59 浏览器回执](web-probe/result-crash-browser-2026-10-11T11-14-59-405Z-8437a5ac-126a-4f60-8d92-77a36530ad91.json)scenarioPass true，四项检查通过、browserErrors 为空、mutationUncertain false，耗时 15,958 ms；[对应 Host 回执](web-probe/result-crash-host-2026-10-11T11-14-59-410Z-8437a5ac-126a-4f60-8d92-77a36530ad91.json)scenarioPass true、浏览器受管范围 exited true、exit 0、signal null、stderrBytes 0，耗时 16,006 ms。host/browser helper SHA 为 `9703c120506583ead98cf7433c17e414eae5b1a828f92635ddce2f9c50ce015c` / `fcf9eeefecbfcf314f09e91beffca795b9c9cb7d9b7d1c2564c36eec184a5c68`。协调者在启动前修正探针 send 为六参数；这是探针调用修正，不是运行时产品缺陷。

本轮先完成纯文本 native warmup，再暂停队列，加入尚未派发的新消息。协调者核对 durable journal seq 15 与 public revision 15，确认新消息 queued、codex turn 为 null、没有该消息的 turn.start。随后仅向经宿主 PID 9027 后代关系及 executable/cwd/uid/start/ppid 身份守卫确认的本轮 native 进程发送 SIGKILL；未杀宿主。公开结果记录注入身份哈希、六个预先捕获身份及 injection journal seq 15，operationSha256 null。崩溃后 journal seq 16，sameDispatchIntent true。

至少 2,000 ms 内十次公开读取确认 execution unavailable、queuePaused true、原 thread 与 generation 1 保留，没有新消息或 generation，没有自动重放，未观察到工具副作用。六个预先捕获的 OS 身份均已消失、未观察到 PID 复用或 reparent；这仅证明这些已捕获身份的消失，不证明 escaped/uncaptured 后代全部不存在，也不等同 native managed waitForExit 已观察。回执的 browserManagedRangeExited 仅指浏览器探针受管范围。

本轮保留合成场景，没有自动领域清理。结论仅覆盖一次真实 before-send native disconnect 及有限时间公开状态观察；sent-noACK、ACK、原 thread reconciliation 与外部重启恢复仍待验证，A08 不完整，Desktop 状态不升级。本轮结束时外部重启与 resume 尚未执行；随后结果见[独立恢复回执](#web-a08-before-send-recovery)。

<a id="web-a08-before-send-recovery"></a>

### 2026-10-11 11:22 before-send 外部 Web 重启与一次显式恢复

[11:22:11 浏览器恢复回执](web-probe/result-crash-browser-2026-10-11T11-22-11-710Z-74c5d081-cad5-4c19-8704-30c02c2a9065.json)readOnlyPass/resumePass/scenarioPass 均为 true、browserErrors 为空、mutationUncertain false；[对应 Host 恢复回执](web-probe/result-crash-host-2026-10-11T11-22-11-715Z-74c5d081-cad5-4c19-8704-30c02c2a9065.json)同样通过，exit 0、signal null、stderrBytes 0、browserManagedRangeExited true。host/browser helper SHA 分别为 `b2dfb80d0bb75e0409b124dc24fd54eeadea9981d2935eb215cd2a552dff5ad1` / `6e727c446581e0895c9f38eb806953d6bcff0019b3835c2ab511212b652f1378`。启动前 helper 的 spread 顺序及 scene 字段过滤仅作防御性修正，不构成已发生的产品运行时缺陷。

外部重启边界由协调者单独建立：原 native 崩溃后终止并收集 Web 宿主 PID 9027 的受管任务，再经 managed Node execve 启动同一官方 CLI、standby-dev profile 与 overlay、端口 19388，新宿主 PID 9966 经受管 stdout 确认。此处为协调者执行证据；恢复回执自身明确说明 source receipt 不能单独证明宿主重启，不据它声称 Desktop 重启。Host 将原私有 postcrash receipt 精确固定为 SHA `27948a1e25a03b3ba35b6c2575231ffdadeb90bbc2b6afcec2a81c5eb0c3a57f`，公开报告只保留本轮合成对象哈希。

冷启动读取 2,077 ms，原 parent/thread/standby/message 哈希与崩溃回执一致，generation 1、execution paused，没有自动派发。只读 journal seq 18，相较崩溃后的 seq 16 包含 shutdown/recovery 状态提交，noNewDispatchIntent true；不能因序号增长推断自动重放。显式授权并 fsync 意图后，仅调用一次 queue.resume，没有自动 inspect、resend 或重新创建消息。原消息在原 thread 完成，generation 2，journal seq 30，oneNewTurnStart/publicCommitConfirmed 均 true；新 turn 哈希 `59ad0d7f7b054e6395f7d753a452d251f9cb350ee4523e41d8a165e9cab04d7b` 在两份回执一致。

本轮结合此前崩溃证据，完成 before-send crash → 外部 Web restart → 人工显式 resume 的有限子场景，保留现场。仍未覆盖 sent-noACK、ACK 后崩溃与原 thread 不确定投递 reconciliation，native managed range 仍未观察，A08 不完整；不升级 Desktop A07/A08 或完整 A01–A18。

<a id="web-a08-ack-crash"></a>

### 2026-10-11 11:25 ACK-confirmed Web 原生崩溃子场景

[11:25:16 浏览器回执](web-probe/result-crash-browser-2026-10-11T11-25-16-535Z-ec158e50-9ba0-4274-8fc9-1ddc6d606599.json)scenarioPass true、四项检查通过、browserErrors 为空、mutationUncertain false，耗时 16,947 ms；[对应 Host 回执](web-probe/result-crash-host-2026-10-11T11-25-16-541Z-ec158e50-9ba0-4274-8fc9-1ddc6d606599.json)scenarioPass true、exit 0、signal null、stderrBytes 0、browserManagedRangeExited true，耗时 16,997 ms。沿用已冻结 crash helper：host SHA `9703c120506583ead98cf7433c17e414eae5b1a828f92635ddce2f9c50ce015c`，browser SHA `fcf9eeefecbfcf314f09e91beffca795b9c9cb7d9b7d1c2564c36eec184a5c68`。

协调者确认纯文本 warmup 后，目标 turn.start 已获 durable ACK，message/turn 绑定在同一事务持久化。浏览器初次证明 journal seq 18、public revision 21；Host 注入前重新证明 seq 21，operation SHA `37d0be3a3e47b43a685e9ff92674a00deeffe248381ef9ed870f655c7b477761`。协调者仅向宿主 PID 10390 下经身份守卫确认的本轮 native 进程发送 SIGKILL；postcrash journal seq 22、sameDispatchIntent true。这些不同阶段的序号不应混写成同一取样。

至少 2,000 ms 内十次读取确认原 thread/turn/message 绑定、generation 1 保留，execution recovery_required、queuePaused true，没有新消息或 generation，没有自动重放，未观察到工具副作用。六个预先捕获 OS 身份均消失、未观察到 PID 复用或 reparent；未证明 escaped/uncaptured 后代全部消失，未观察 native managed waitForExit。浏览器受管范围退出不等于 native managed 范围退出。

现场保留，未自动领域清理。此回执仅覆盖 ACK 后真实 native 崩溃及有限状态观察；ACK 场景外部冷启动只读复核尚未执行，不能据 before-send 恢复通过推断 ACK 恢复通过。sent-noACK、原 thread 不确定投递 reconciliation 仍待验证，A08 不完整，Desktop 验收不升级。

<a id="web-a08-ack-cold-recovery"></a>

### 2026-10-11 17:33 ACK-confirmed 外部 Web 冷启动只读恢复

[17:33:32 浏览器恢复回执](web-probe/result-crash-browser-2026-10-11T17-33-32-499Z-d28e2c1a-0a04-47c3-a238-a20614e3cecb.json)readOnlyPass/scenarioPass 均为 true、browserErrors 为空、resumeInvoked false，观察 2,129 ms；[对应 Host 恢复回执](web-probe/result-crash-host-2026-10-11T17-33-32-503Z-d28e2c1a-0a04-47c3-a238-a20614e3cecb.json)同样通过，exit 0、signal null、stderrBytes 0、browserManagedRangeExited true。沿用冻结恢复 helper：host SHA `b2dfb80d0bb75e0409b124dc24fd54eeadea9981d2935eb215cd2a552dff5ad1`，browser SHA `6e727c446581e0895c9f38eb806953d6bcff0019b3835c2ab511212b652f1378`。

外部重启边界由协调者单独建立：ACK 崩溃后原 Web 宿主任务已终止，本轮启动前确认端口 19388 空闲、私有 claim 中无 runId `d28e2c1a-0a04-47c3-a238-a20614e3cecb`（全新运行）；随后经 managed Node 运行经审查的启动器（SHA `fe041d344104c6cb81bb3d2bd632174090f38317bd064ff65ca51f15464fa6e8`，仅将 overlay 的 `expectedHostPid: 0` 原地替换为本轮 PID）execve 同一官方 CLI、standby-dev profile 与 overlay。恢复回执自身仍声明 source receipt 不能单独证明宿主重启，不据它声称 Desktop 重启。

冷启动只读核对通过：原 parent/thread/standby/message 哈希与崩溃回执一致，generation 保持 1（READONLY_NO_NATIVE_RESTART），execution recovery_required、queuePaused true、activeTurnId 与 message 绑定原 turn 保留；journal seq 24，相较 postcrash seq 22 的增长仅含 shutdown/recovery 状态提交，host 证明器重验全链 checksum 与稳定身份，noNewDispatchIntent true，不能因序号增长推断自动重放。本轮 authorizeRecoveryResume false 且未启用任何 inspect 标志；nativeManagedRangeObserved false，即只读恢复全程未派生 native 进程，无自动 inspect、resend 或新消息。

本轮结合此前 ACK 崩溃证据，完成 ACK-confirmed crash → 外部 Web 冷启动 → 只读持久化核对的有限子场景，现场保留。helper 明确拒绝 `authorizeRecoveryInspect`（`ACK_INSPECT_NOT_IMPLEMENTED`）：基于 inspect 的原 thread 终态 reconciliation、sent-noACK 场景与一次显式 resume 后的原 thread 完成仍未执行，A08 不完整；不升级 Desktop A07/A08 或完整 A01–A18。

<a id="web-a08-ack-inspect-recovery"></a>

### 2026-10-11 17:43 ACK-confirmed 外部 Web 冷启动 inspect 终态恢复

[17:43:19 浏览器回执](web-probe/result-crash-browser-2026-10-11T17-43-19-378Z-2a68ec0a-ffb5-490b-a508-352d899d0f7a.json)readOnlyPass/inspectPass/scenarioPass 均为 true、browserErrors 为空，inspect 形状 `terminal`、观察 2,092 ms；[对应 Host 回执](web-probe/result-crash-host-2026-10-11T17-43-19-382Z-2a68ec0a-ffb5-490b-a508-352d899d0f7a.json)同样通过，exit 0、signal null、stderrBytes 0、browserManagedRangeExited true。本轮将冻结恢复 helper 扩展出经审查的 inspect 阶段并重验语法：host SHA `8a064dbe97ccd10f6f2fc87db2279d22d288cfd4e798adbc5f8db79127ea68d1`，browser SHA `dfe257c1461cf1ac029bb24da31847dab496ccbc3f722ef8e6da82cc2681f76d`；启动器未改动（SHA 仍为 `fe041d344104c6cb81bb3d2bd632174090f38317bd064ff65ca51f15464fa6e8`），源回执仍固定为 SHA `d0ab1d940228b56fc0e8ee82f755bb1ecd725c5742af423d911730ad034ae927`。

方法与授权边界：全新 runId `2a68ec0a-ffb5-490b-a508-352d899d0f7a`，overlay 恢复行新增 `authorizeRecoveryInspect: true`（仅限 ack-confirmed 且与 resume 互斥，host/browser 双侧校验 `ACK_INSPECT_SCOPE`）；inspect 意图先经 host 授权并 fsync 私有 claim（`crash-scene-recovery-inspect-intent-*` 与 browser 侧 intent claim），浏览器仅调用一次公开 `codexStandby.reconcile(parent, standby, freshRequestId, 'inspect', undefined)`，不重试。外部重启边界仍由协调者建立并如实声明。

结果：只读阶段 journal seq 25（较前轮只读恢复后的 24 新增一条 shutdown/recovery 提交），recovery_required、无新派发 intent；一次 inspect 后 generation 恰为 2（单次冷连接，仅 resume 原 thread），durable 回执 `deliveryState: 'reconcile'` 落 journal，最终 journal seq 31。原生 rollout 将被 SIGKILL 的 turn 记为 `interrupted`：terminal 恢复路径生效——outcome `interrupted` 恢复、message 置 `cancelled`、activeTurnId 清空、execution `paused`、queuePaused 保持 true；`noNewThreadStart`/`noNewDispatchIntent` 均 true，intents 集合与基线一致。十次 200 ms 采样形状稳定、revision 不回退，恢复投影无 command/file/approval 事件。

限制：两次原生 `thread/read` 属读取而非 journal intent，无法由 journal 计数，仅经 generation 与状态迁移间接证明；本轮实际形状为 `terminal(interrupted)`，`running` 保留形状被允许但未发生；native managed OS 范围仍未直接观察。sent-noACK 场景、ACK 场景一次显式 resume 后的原 thread 完成仍未执行，A08 不完整；不升级 Desktop A07/A08 或完整 A01–A18。

<a id="web-a03-dual-source"></a>

### 2026-10-13 08:27 Web A03 双源排队（首次失败与复跑通过）

方法：隔离 overlay 预声明 Agent preset `standby-web-dual-source`（`@deepseek-ai/dsh-agent-preset` 行，仅含一条无条件顶层 `dsh-codex-standby/tools` 子行）；host helper 仅做有界只读预检（`readDocument` 同步查表 + 公开 schema 解析 + 遍历 `config.plugins` 与 group 行 `config`，不求值 `if`），不注册、不克隆、不 `resolve`——registry 源码证实 host 行等待 preset 激活会等待 Loader 沉降，存在自等待风险。父会话以 `session.create({ workspaceId, agentPreset })` 显式指定该 preset 并核对回执。

流程：真实 UI create 一次（含 sleep 2/sleep 60 的单条字面命令）→ 初始 native turn 运行中的命令窗口内，真实 UI queue send 一条 human 追问 → 一次官方 `session.prompt` 令父模型真实调用 `codex_standby_send`（queue、`resume_queue: false`）→ 等待三轮完成。[首次运行 a9868211](web-probe/result-action-2026-10-11T17-55-34-948Z-a9868211-e95b-4fa2-8821-84263c5de020.json)（[host 回执](web-probe/result-action-host-2026-10-11T17-55-35-901Z-a9868211-e95b-4fa2-8821-84263c5de020.json)）22 项中 21 项通过，仅精确答复断言失败；现场 journal 诊断显示三条 outcome 全部按序 completed，但 standby 模型在其中两条精确标记后各追加了一个句号（与历史 Desktop A03 的“标记加句号”现象一致），产品 FIFO 语义无缺陷。探针随后按“A03 无精确答复字节要求”接受单个可选句号（browser SHA 由 `8642c7c3…` 更新为 `55d3194aea6f63375d76dc7f435782b758533d689f723bf0d9e227328bd2ab72`），失败回执原样保留。

[复跑 d80ac59c](web-probe/result-action-2026-10-13T08-27-59-166Z-d80ac59c-5c52-4ec0-90a9-f0057189d032.json)（[host 回执](web-probe/result-action-host-2026-10-13T08-28-00-096Z-d80ac59c-5c52-4ec0-90a9-f0057189d032.json)，host SHA `f1222e4f5ebbea232e936056c96c25cd2e1d95da43d27585f54fde176f550d14`）通过全部 31 项检查、exit 0、stderr 0、浏览器错误 0：

- 同 thread/同 generation 三条不同 turn 按 human→human→parent_agent 顺序完成，三轮 outcome 均 completed。
- journal 哈希链完整（本节起 proveJournal 校验 prevHash/checksum 配方并拒绝部分尾行），start/binding/terminal 序号分别为 [5,25,35]/[6,26,36]/[24,34,45]，terminal(i) < start(i+1)，无重叠 start intent。
- 父模型恰好一次 `codex_standby_send` 调用（callSeq 16、resultSeq 17 链接），参数精确，回执绑定 messageId/requestId/deliveryState `queued`。
- 两次接纳均发生在初始 native 命令窗口内（command.started 之后、command.completed 之前）；单条命令五行精确输出、exit 0；UI create/send 各一次、父 prompt 一次。

限制：本节为隔离 Web 证据，不升级 Desktop A03（native start/ACK 区间与并发取证仍缺），也不构成 A01–A18 整体通过。
