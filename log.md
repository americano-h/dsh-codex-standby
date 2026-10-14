# 开发日志（log.md）

本文件是 `dsh-codex-standby` 的开发状态、验收进展与问题排查记录。证据权威在 [compatibility/host-0.2.0-rc.2.md](compatibility/host-0.2.0-rc.2.md)；本日志只做索引、摘要与待办，不复制原始结果。新验收结论先写入兼容记录，再在此摘要引用。

## 当前状态摘要（2026-10-12）

- 项目处于 M1 实现阶段：需求与规范基线为 [prd_v0.3.md](prd_v0.3.md) 与 [spec.md](spec.md)，尚未发布产品。
- G0 十项最小接口门槛已全部取证，范围与历史失败见[兼容记录](compatibility/host-0.2.0-rc.2.md)。
- 源码与生成契约已实现：严格类型检查与 147/147 测试通过（无 fail/skip/cancel），托管生产构建 exit 0。
- 产品验收 A01–A18 未完成；已通过/部分通过的场景与限制见下文“验收进展”。
- 当前验证环境为隔离 `dsh web` Profile（`standby-dev`，端口 19388）；Desktop 侧验收 helper 与生产 standby 根未挂载。
- Web 证据不得追认为 Desktop 专属验收；Desktop 历史验收记录保留为历史证据。

## 环境与 Desktop 事故恢复（2026-10-11）

- 现象：Desktop 启动出现 `multiple active Loader sources` 冲突，根因是验收 helper 探针包进入生效配置。
- 处理：从生效配置移除验收 helper 与生产 standby 根；不原样恢复含测试入口的整份旧备份；核对用户已安装 bundle 列表，将较新的模型设置合并进恢复后的用户配置。
- 结果：Desktop 用户配置与四个已安装插件 bundle 恢复，用户重启后未再观察到新崩溃；恢复观察不等于插件 UI 验证通过。
- 证据：[事故、恢复与隔离记录](compatibility/host-0.2.0-rc.2.md#desktop-incident-and-web-isolation)。
- 后续开发转入隔离 Web Profile；如再次出现 Loader 冲突，按上述原则处理，保留时间戳备份、不动活跃存储锁、不清空历史。

## 隔离 Web Profile 就绪

- 冷启动浏览器 smoke 通过八项检查：生产 client/root/panel 各一、generated namespace 就绪、面板可见、会话快照 ready；无 main 会话，未执行产品 RPC，无推理与 standby 写入。[证据与限制](compatibility/host-0.2.0-rc.2.md#web-cold-start-smoke)。

## 构建与自动检查

- 客户端 watch 与缺失线程分类修复后：严格类型检查通过，141/141 测试通过，无 fail/skip/cancel。
- 最终托管生产构建 exit 0；2026-10-11 07:26 UTC A17 快照通过，核对时全部 726 份源码 SHA 独立匹配。
- 原 thread 失效保留绑定并暂停队列；不确定投递仍需恢复核对路径。
- 真实 native missing-thread 协议证据通过 13 项检查；已安装产品 classifier、保留映射与 journal 故障路径未触发，真实 A15 故障注入待验证。[证据](compatibility/host-0.2.0-rc.2.md#native-missing-thread-protocol-evidence)。
- 实现与回归覆盖独立记录，自动检查不代表 Desktop 产品验收。[记录](compatibility/host-0.2.0-rc.2.md#current-source-regressions)。

## 验收进展 A01–A18

> - 本节区分 Web 证据与 Desktop 证据；Web 通过不升级 Desktop 专属验收。
> - 各场景原始证据以兼容记录为准，此处仅摘要状态与剩余限制。

### Web 侧（隔离 Profile）

- A01/A04（UI）：最新单轮通过全部 17 项检查——真实 create/send 各一次、原面板可见已获 native 确认的 steer、沿用原 thread/turn/generation、两条 human 消息完成、五行精确命令输出且 exit 0、请求的 NEW 答复可见。[证据](compatibility/host-0.2.0-rc.2.md#web-ui-a01-steer-pass)。
- A01/A04 边界：A04 拒绝/unknown 分支仍不完整；早期首次尝试停在预检（无已注册 workspace），后续尝试完成一次真实 UI create 后在 steer 前失败。[首次预检失败](compatibility/host-0.2.0-rc.2.md#web-ui-first-preflight-failure)、[后续尝试与只读复核](compatibility/host-0.2.0-rc.2.md#web-ui-create-readonly)、[十五步只读合成](compatibility/host-0.2.0-rc.2.md#web-a01-composite)。
- A03（Web 双源排队）：通过 31/31——真实 UI create/queue send + 一次官方父 `session.prompt` 驱动真实 `codex_standby_send`；同 thread/generation 三轮 FIFO（journal 哈希链证明无重叠 start intent），模型工具回执绑定完整。首次运行 a9868211 仅败于精确答复断言（模型在两条标记后加句号），失败回执保留。[证据](compatibility/host-0.2.0-rc.2.md#web-a03-dual-source)。
- A12（Remote 拒绝子集）：通过 12 项检查——跨父 status/send/stop/approve 在 ownership 阶段拒绝，畸形身份在存储路径前拒绝，原 status/journal 不变；未触及真实 pending approval，模型工具负向与 Desktop 覆盖不升级。[证据](compatibility/host-0.2.0-rc.2.md#web-a12-remote-denial)。
- A08（before-send 崩溃子场景）：通过四项检查——native SIGKILL 后原绑定 unavailable/paused，≥2 秒内十次读取无自动重放；六个已捕获 OS 身份消失，未捕获后代与 native managed exit 未验证。[证据](compatibility/host-0.2.0-rc.2.md#web-a08-before-send-crash)。
- A08（外部重启 + 一次显式 resume）：通过——原排队消息先暂停 2,077 ms 未派发，随后在原 thread、generation 2 完成，仅新增一次 turn.start 并确认公开提交，无自动 inspect 或 resend。[证据](compatibility/host-0.2.0-rc.2.md#web-a08-before-send-recovery)。
- A08（ACK-confirmed 崩溃）：通过四项检查——持久化 ACK 的原 message/turn 绑定在 SIGKILL 后保留，状态 recovery_required、队列暂停，≥2 秒内十次读取无重放。[证据](compatibility/host-0.2.0-rc.2.md#web-a08-ack-crash)。
- A08（ACK 外部 Web 冷启动只读恢复）：通过——冷启动后原 thread/turn/message 绑定与哈希一致，generation 保持 1，recovery_required/队列暂停，journal 链完整（seq 24）、零新增派发 intent，全程无 native 派生、无自动 inspect/resend。[证据](compatibility/host-0.2.0-rc.2.md#web-a08-ack-cold-recovery)。
- A08（ACK 冷启动 inspect 终态恢复）：通过——一次经授权的 `reconcile(…, 'inspect', undefined)` 后 generation 恰为 2（单次冷连接），原生 rollout 的 `interrupted` 终态被恢复：message→`cancelled`、execution→`paused`、队列保持暂停，零新 thread/派发/intent，durable 回执落 journal（seq 31），2092 ms 形状稳定。[证据](compatibility/host-0.2.0-rc.2.md#web-a08-ack-inspect-recovery)。
- A08 剩余：sent-noACK 场景与 ACK 场景一次显式 resume 后的原 thread 完成待验证；实际形状为 terminal(interrupted)，running 保留形状未被触发，A08 未完成，Desktop A07/A08 不因此升级。

### Desktop 侧（历史证据，状态未变）

- 真实加载：正常应用重启、生产根激活、存储锁、面板挂载及 generated RPC 均已验证；成功 RPC 轮已归档其合成资源，未重放 create/send。
- A01：模型工具创建、公开 metadata 读取、八条精确命令输出及绑定答复通过；完整 UI 终态仍待验证。[最新 A01/A04 UI 尝试](compatibility/host-0.2.0-rc.2.md#latest-a01-a04-ui-evidence)。
- A02 多轮上下文、A06 中断继续：通过；观察到 PPID 1 的 `sleep 90` 子进程，OS 子进程清理未验证通过。
- A04：公开 RPC 场景通过，完整 UI 覆盖待验证。
- A11：空闲归档/恢复轮与运行中归档拒绝轮通过。
- A14：真实 generated RPC 验证通过。
- A12（合成跨父）：七项拒绝、列表过滤、状态/历史不变通过；真实 pending approval 与身份冒用未测试。
- A10：partial——新一轮注册 workspace 后 273 条检查通过（同 cwd 串行、不同 cwd 重叠、公开 stop 隔离），三个 standby 与三个合成 parent 已归档；容量饱和、进程崩溃隔离、OS 后代清理未验证，早期未注册 C 的失败完整保留。
- A16：partial——28 条检查通过（父 turn 结束后子任务继续、默认父归档/冻结）；取消归档保留暂停队列，显式 resume 后排队追问在原 thread 完成一次；面板重开、stopActivity 归档、插件禁用/重载待验证。
- A18：最新真实验收通过 21 项检查——生产 root/child 挂载、从 cursor 8 恢复一次自有浏览器物理连接故障，保留原面板与流 owner、八行完整输出、无重复；一条浏览器警告保留；不构成 A08 native 崩溃或 N01 延迟结论。[证据](compatibility/host-0.2.0-rc.2.md#latest-a18-transport-evidence)。
- A07：prepare 七项检查通过，原 thread 保留、队列暂停；最近一次正常退出请求被接纳但 Desktop/backend 45 秒内未退出，监督器失败关闭（未写 Profile、未重开），重启与 verify 待完成。
- A09：最新准备创建并保留 ready 状态的自有 parent/standby，但 16 项检查中一项失败、exit 1；真人尚未发送审批提示或应答 native decision，A09 未验收。[证据](compatibility/host-0.2.0-rc.2.md#latest-a09-preparation-evidence)。
- A03：4f255 轮 18 项检查与清理通过，观察到回执、初始 turn 内接纳与按序投递；后续只读诊断确认来源/request 与唯一模型工具回执绑定、两条追问均在原 turn 内接纳、三个不同 turn 按序完成；native start/ACK 区间与并发未取证，完整 A03 待验证。
- A05：2dfa9 轮通过有限进度、运行中关闭/重开、刷新与精确八行保存输出（初始延迟 3 秒）；早期首行缺失仍未解释。
- A13：完整共存验收未验证；已观察到 provider roster 不变、模型工具调度成功且无官方调度/native 执行重叠。
- A17：2026-10-11 07:26 UTC 源码审计通过（726 TS、1740 import/reexport、17 个官方公开入口、十项必需 seam、28 条精确依赖），核对时全部 SHA 独立匹配；源码审计不证明 A18 Desktop 行为。
- 汇总入口：[当前 M1 证据](compatibility/host-0.2.0-rc.2.md#current-m1-evidence)、[最新失败轮与清理](compatibility/host-0.2.0-rc.2.md#latest-isolation-and-ui-evidence)。

## 问题排查与解决记录

> - 每条按“现象 → 排查 → 处理 → 结果/限制”组织；根因未定的明确标注，不写成已解决。

- Web UI 探针表单定位失效：
  - 现象：填充 textarea 后探针的精确 label 表单定位失败，UI 尝试在 steer 前中断。
  - 排查：本地草稿诊断证实填充行为使精确 label 定位器失效。[诊断](compatibility/host-0.2.0-rc.2.md#web-probe-locator-diagnosis)。
  - 处理：探针改用稳定 textbox role，并在时限内等待最终答复可见；未修改产品 UI。
  - 结果：修复后单轮 17 项检查通过；早期失败回执保留失败状态，不改写。
- A05 输出缺首段（未解决）：
  - 现象：历史 UI 轮等待首个输出标记超时；公开读取确认任务完成、存在七条增量 command-output 事件，但产品投影仅含标记 2–8，而 native command display 含全部八个标记。
  - 排查：nonce 正确、native display 完整，投影缺首段；native 边界与源码原因未知。
  - 关联修复：纯内存 projector 与 controller ACK 绑定缺陷已修复并构建，回归覆盖输出保留、终态补全与绑定竞争，但不证明历史缺首段根因。
  - 结果：新一轮命令条件改变后观察到八条精确输出，历史缺首段根因仍未知；完整 A05 待验证。
- A03 断言误设（探针问题，非产品问题）：
  - 现象：初始 create 的序号谓词为 false，历史严格文本谓词为 false。
  - 排查：序号谓词误设 ordinal 0 必须等于首个 accepted 事件 seq 1；父答复为预期 59 字节标记加句号，而 A03 无精确答复字节要求。
  - 结果：按正确语义重跑后 4f255 通过；原始失败保留。
- 客户端 watch 与 missing-thread 分类缺陷：已修复；修复后严格类型检查与 141/141 测试通过，重建客户端在真实 Desktop 通过 17 条检查（八行输出、运行中关闭/重开、刷新后 generated ready/replay 流，新增开头 3 秒等待）。
- A09 准备轮探针失败：16 项检查中一项失败、exit 1；场景已保留 ready 状态，等待真人审批交互后继续。
- A03 双源探针修复（2026-10-12 已完成，待真实运行）：
  - 现象：草稿探针存在四个阻塞点——preset 遍历漏 group 行子项、克隆在默认诊断前激活、browser journal 证明缺哈希链校验、host 预检/注册无界且 finish 可能重复。
  - 排查：核对 cordis-plugin-include 源码（group 行子项在 `entry.config`、`if` 为 JS 表达式）与 agent-preset-registry 源码（`register` 先登记后等待激活、`resolve`/`diagnostic` 会等待 Host Loader 沉降、`readDocument` 为纯同步查表；`session.create` 接受 `agentPreset` 参数）。
  - 处理：host 侧彻底移除克隆/注册/list/resolve 路径（host 行等待 preset 激活存在自等待死锁风险），改为有界只读复用 overlay 预声明的 `standby-web-dual-source` preset；遍历补齐 `config.plugins` 与 group 行 `config` 数组、不求值 `if`；deadline 覆盖预检、finish 一次性守卫。browser 侧 journal 证明补全 prevHash/checksum 哈希链、拒绝部分尾行/坏 JSON 后再做 FIFO 断言；父会话按 `agentPreset` 创建并校验回执。
  - 结果：双探针语法通过（host SHA `f1222e4f5ebbea232e936056c96c25cd2e1d95da43d27585f54fde176f550d14`、browser SHA `8642c7c37a66bc62c7d48d5295586d6b3611094ac4e557b4cf235dba97f57faf`）；隔离 overlay 新增两行（preset 声明与 helper，均禁用，A03 运行时启用），`entryListSchema` 解析通过、crash 启动器不变量保持；真实双源验收仍未执行。
- A07 正常退出未完成：退出请求被接纳但 backend 45 秒未退出，监督器失败关闭、未写 Profile；不强行重开，重启与 verify 待后续执行。
- 显式 inspect 失败路径滞留状态（2026-10-12 已修复）：
  - 现象：`inspect()` 的 `connect` 提交 `starting` 后若 resume/read 失败，仅经 `onError` 上报，durable 状态滞留 `starting`；连接成功后 `reconcileRead` 失败则进程与租约均不清理；无 thread 时缺 THREAD_NOT_FOUND 终态。
  - 排查：通读 `agent-controller.ts` 的 `serialize`/`connect`/`handleFailure`/`deferCleanup`/`closeProcess`；确认 `dispatchNext`/`steer` 均有失败兜底而 `inspect` 独缺；既有测试只覆盖 inspect 成功路径。
  - 处理：`inspect()` 归档/冻结拒绝原样传播（属所有权答复，非检查失败）；其余失败经 `handleFailure('inspect', error)` 完成 unavailable/recovery_required 迁移、暂停队列、诊断码与延迟清理，并始终向调用方抛出原始异常，`handleFailure` 自身失败仅经 `onError` 记录，不覆盖原异常。
  - 结果：新增六条单测覆盖无绑定 thread、冷 resume 失败、冷首读失败、冷二读失败、已连接读失败与不确定投递场景，断言保留原绑定/消息/intent、队列暂停、进程范围与租约释放、零新建 thread/派发/重试；147/147 测试与构建通过。单元证据不替代隔离 Web Profile 的真实复测。

## 待办

- inspect 显式失败路径：控制器级修复与六场景回归已完成（见“问题排查与解决记录”）；真实成功路径已由 runId `2a68ec0a` 的 ACK inspect 恢复覆盖，失败路径的真实复测仍待执行。
- ACK 冷恢复：只读冷启动核对（runId `d28e2c1a`）与 inspect 终态恢复（runId `2a68ec0a`，恢复 helper 已扩展 `authorizeRecoveryInspect` 阶段）均已通过；剩余 sent-noACK 场景与 ACK 显式 resume 子场景。
- A03：Web 双源排队已通过（runId `d80ac59c`）；Desktop A03 的 native start/ACK 区间与并发取证仍缺。
- A04 拒绝/unknown 分支、A05 首行缺口根因、A07 重启 verify、A09 真人审批、A10 容量/崩溃隔离、A12 完整负向、A13 共存、A15 真实存储故障注入。
- 文档同步：EN/ZH README 保持一致；本日志随状态变化更新“当前状态摘要”。

## 迁移说明

- 2026-10-12：本文件自 README.md / README.zh.md 的状态表与排查叙述迁入并重组；README 改为项目介绍与快速上手。迁移只重组表述，未改写任何兼容记录或原始结果。
