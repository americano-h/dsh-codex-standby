# Codex 0.153.4 协议兼容取证

本目录是 G0.4/5/6 兼容实验，并保存 G0.3/8 的公开 seam 取证，不是产品实现。所有进程由官方 `ctx.subprocess` 托管，所有 App Server 报文由公开导出 `JsonRpcLineTransport` 处理。首批运行是在独立 Cordis Context 中安装官方 subprocess service；后续 [实际 Desktop 恢复结果](result-desktop-2026-10-10-200335.json) 通过现有应用插件 Context 复验启动与同线程追问。独立实验和实际宿主证据分别保留，整个应用重启后的产品存储恢复尚未实现。

## 固定来源与复现

Codex 顶层包固定为 `@openai/codex@0.153.4`，macOS arm64 可选依赖通过 npm alias 指向 `@openai/codex@0.153.4-darwin-arm64`；wrapper 直接定位该依赖中的原生二进制，不用全局 CLI。官方运行时由安装应用 app.asar 提取到临时目录，protocol/subprocess/subprocess-local 均为 `0.2.0-rc.2`，Cordis 为 `4.0.4`。官方源码签名使用固定发布 tag `dsh-v0.2.0-rc.2`。

```sh
npm install --prefix /tmp/dsh-standby-dev/codex --save-exact @openai/codex@0.153.4
node compatibility/codex-protocol/generate.mjs
node compatibility/codex-protocol/inspect.mjs
node compatibility/codex-protocol/recovery.mjs
# 可选；额外真实 turn，所有审批只拒绝
node compatibility/codex-protocol/controls-and-denials.mjs
```

须先通过现有 [asar-extract.mjs](../remote-push/asar-extract.mjs) 把匹配版本官方 runtime 提取至 `/tmp/dsh-standby-dev/runtime`。签名暂存来源是官方 tag 的 `packages/dsh-sdk-protocol/src/transport.ts`、`packages/dsh-subprocess/src/types.ts` 和 `packages/dsh-subprocess/src/index.ts`；复现 `inspect.mjs` 时需同样暂存于 `/tmp/dsh-standby-dev/tag-source`。不写应用目录、凭证或手工修改 Codex 原生存储；只使用 App Server 创建合成 thread。

脚本默认路径均在 `/tmp/dsh-standby-dev`。生成输出在 `/tmp/dsh-standby-dev/generated/{ts,ts-experimental,json-schema,json-schema-experimental}`。首次证据使用固定命名，重跑证据带时间戳并独占创建；恢复结果始终新增，不覆盖旧记录。

## 已通过的证据

[生成清单](schema-hashes.json) 保存四组生成命令、退出码及 2,253 个文件的 SHA-256。`--version` 回报 `codex-cli 0.153.4`，四组生成退出码均为 0。按脚本排序形成的文件清单 SHA-256 为 `7abc0bc29553b900bedcfb41938f6938eabcbe026271a1efc5e4db97258969da`。

[协议证据](protocol-evidence.json) 保存 7 个客户端方法、5 个核心通知、5 类 server request 的固定版 TS 签名、JSON Schema 必需键、experimental 字段差异、schema hash，以及官方 seam 固定 tag 源码 hash。[allowlist](allowlist.json) 明确限定方法和审批策略；这些 schema 能力不等于已建立真人审批通道。

[成功恢复结果](result-2026-10-10-194005.json) 保存真实两轮实验：持久 thread 首轮记住随机标记并输出 STORED；官方 handle terminate、done 和 waitForExit 后，新进程独立初始化；thread/read 返回原 thread 且含原 turn；thread/resume 返回同一 thread；第二轮不传入标记，返回文本 SHA-256 与标记完全匹配。两个进程均退出码 0、waitForExit 为 true。结果仅保存合成文本 hash、thread/turn hash、参数键和投影结果，不保存 rollout 内容或原始 stderr。

[首次失败结果](result-2026-10-10-193923.json) 保留了错误假设：已完成 turn 的 interrupt 返回 `-32600`，脚本当时未将它视为预期错误而提前结束。这次消耗一轮；后续成功恢复消耗两轮，恢复实验合计三轮真实 turn。

环境清洗使用纯合成环境变量实际验证：含 KEY/PASSWORD/SECRET/TOKEN 的 ambient 变量和大小写 DSH_* 均不进入子进程；普通 synthetic 变量保留。该结果在协议证据中。它验证独立 Context 的官方实现，不能代替真实 GUI 宿主的环境取证。

实际 Desktop [desktop-recovery.mjs](desktop-recovery.mjs) 通过 11 项检查、两轮真实推理，两个托管进程范围均停稳，追问不重发随机标记。实际 GUI [审批结果](../desktop-probe/result-approval-2026-10-10-200845.json) 补充了命令和文件审批经 operator-bound Remote 人工通道拒绝的证据，两个轮次均 completed；详细宿主、生成器及 UI 边界见 [兼容记录](../host-0.2.0-rc.2.md)。实验只验证 decline；正式产品 choices、幂等、过期绑定仍待实现。

## 固定协议要点

| 方法 | 必需参数 / 关键返回 | 已跑范围 | experimental |
| --- | --- | --- | --- |
| initialize / initialized | clientInfo；提供 capabilities 时 `experimentalApi`、`requestAttestation` 必需；响应含 userAgent/codexHome/platformFamily/platformOs | 两进程握手，codexHome 值不保存 | false |
| thread/start | 参数全部可选；`ephemeral:false` 创建持久 thread | 首轮实际完成，响应 thread.id | 无需 |
| thread/resume | `threadId` 必需；响应 thread 及配置 | 重启后同 thread 恢复 | 仅 threadId 无需；history/path 是 UNSTABLE experimental，不使用 |
| thread/read | `threadId`；`includeTurns:true` 可返回历史 | 仅查询自建 thread，含首轮；不存在 id 返回 -32600 | 无需 |
| turn/start | `threadId`、`input`；text input 带 text_elements | 两轮完成，turn/item 通知可见 | 无需 |
| turn/steer | `threadId`、`input`、`expectedTurnId`；响应 turnId | idle 状态返回 -32600 | 稳定生成已存在；false 连接能收到语义错误 |
| turn/interrupt | `threadId`、`turnId`；空对象响应类型 | 已完成 turn 返回 -32600 | 同上 |

全历史 hydration 已在 thread/read/resume 的生成文档中标为 deprecated；实现宜采用 thread/turns/list 与 thread/items/list 分页，这些分页方法本轮未做真实行为验证。稳定响应实际可能包含实验字段，adapter 应接受额外键，但不靠额外键建立产品依赖。

5 类 server request 的具体 Params/Response 见协议证据。命令与文件可以支持真实人工通道，但本目录尚未实现；permissions 明确拒绝授予（空 permissions、scope turn）；user input 文档标记 EXPERIMENTAL，即使稳定 generator 中存在，也先失败关闭；MCP elicitation 取消（action cancel/content null/_meta null）；其他请求通过 official onRequest 的 rejection 失败关闭，不自动批准。

Adapter 最小类型入口为根目录 InitializeParams/InitializeCapabilities/ClientInfo/InitializeResponse 和 v2 ThreadStart/Resume/Read、TurnStart/Steer/Interrupt 的 Params/Response、Thread、Turn、UserInput、ThreadItem、turn/item 通知，以及五类 server request Params/Response。递归导入其 decision/profile/question/action 等依赖；不需要把全部动态方法暴露给上层。

## 官方 seam 签名与限制

`JsonRpcLineTransport(input:Readable, output:Writable)`；`start/close():void`；`onRequest((method,params)=>Promise<unknown>)`；`onNotification((method,params)=>void)`；`request(method:string,params:object,signal?:AbortSignal):Promise<unknown>`；`notify(method:string,params?:object):void`；`flush():Promise<void>`。close 拆监听并拒绝 pending，但不销毁 caller-owned stream。未装 request handler 返回 -32601，handler rejection 返回 -32603。

`ctx.subprocess.spawn(spec:SubprocessSpawnSpec):SubprocessHandle` 要求 argv、cwd、stdio、正有限 graceMs。handle 暴露 stdin/stdout/stderr、done、terminate、waitForExit。只调用本实验拥有的 handle.terminate，无自写终止梯级。macOS 实现对进程树 containment 有弱边界；逃离进程组/direct-parent 树的后代不能保证被 termination 覆盖，本实验仅证明受托管范围退出。

实际通知重新序列化后的最大 envelope 为 825 bytes；**不是原始最大帧**，原始最大帧留空。没有插入第二套 framing 或依赖 transport 私有方法测量。

[运行中控制结果](result-controls-2026-10-10-194409.json) 证明 stable/false 连接的 active steer 成功、interrupt 空对象响应后终态 interrupted；同份证据的首次审批探针失败，出现 autoApprovalReview/guardian 事件且临时合成文件确实被创建，没有客户端 server request。不能仅依赖 approvalPolicy: on-request 作为人工通道路由。

[显式 user 拒绝结果](result-controls-2026-10-10-194608.json) 在新的空临时目录，thread/start 显式 `approvalsReviewer:'user'` 并验证响应 reviewer user，两个真实 turn 分别触发 command/file 审批，官方 transport handler 均返回 `{decision:'decline'}`，收到 serverRequest/resolved，turn completed，合成目标文件不存在。未自动批准实际命令。这两类审批无需 experimental opt-in；其他三类仍为 schema 取证。核心恢复/控制/拒绝实验总计 8 个真实 turn（包含保留的失败尝试）。

[Desktop 恢复函数](desktop-recovery.mjs) 导出 `run(ctx,options)`，复用调用者真实 Desktop plugin Context，不创建子 Context，可由最小 probe 调用验证 G0.4。函数默认使用固定 wrapper，设置 never + user/read-only；可传 verified Node path、plugin AbortSignal 和 outputDir。完整 G0.4 真实 GUI 启动、G0.7 真人 UI 审批仍待 Desktop probe。

## G0.3/8 公开工具与身份 seam

运行 `node compatibility/codex-protocol/native-seams.mjs` 可重跑固定 tag 与官方公开入口取证。[12 项结果](result-native-seams-2026-10-10-195621.json) 证明公开 cwd 解析器、错误目录拒绝、typed DSL 校验、独立 Context 的工具注册/schema 可见/精确 disposer 撤销。较早 [9 项结果](result-native-seams-2026-10-10-195528.json) 未含注册验证。没有额外真实 Codex turn；第一次注册版在清理时错误调用不存在的 Context.dispose，改用 plugin Fiber.dispose 后完成。

精确签名、固定 tag 源码链接及限制集中在 [宿主记录 G0.3/8](../host-0.2.0-rc.2.md)。调用者来自 `exec.agent`；身份为 `agent.id`，工作目录为 `agent.session.header.cwd`。无 agent/cwd 时失败关闭，不能拿模型参数替代身份。公开 `ctx.profileContext.dir` 只证明 profile 目录，专用 `<profile-plugin-data>` getter 没有证据；派生约定与真实 Desktop 校验仍待补齐。独立 Context 试验不代替真实 Desktop 模型调用、归档 hooks 或 UI 协作闭环。
