# dsh-codex-standby

[English](README.md) | 中文

在 DeepSeek Harness Desktop 中使用 Codex standby：委派任务后保留同一个身份和持久 Codex thread，再通过父模型或面板追问。面板提供进度、队列控制、真人审批和已保存结果。

“待命”（standby）指身份和会话在空闲进程释放后仍保留，不代表进程常驻，也不代表退出 Desktop 后继续执行。

## 当前状态

**开发构建，验收待完成。** M1 实现进行中，尚未发布产品；下面的配置步骤用于开发验证。

| 项目 | 状态 |
| --- | --- |
| 需求与规范 | v0.3 实施基线：[PRD](prd_v0.3.md)、[spec](spec.md) |
| 兼容门槛 | G0 十项最小接口门槛已取证：[兼容记录](compatibility/host-0.2.0-rc.2.md) |
| 自动检查 | 严格类型检查与 147/147 测试通过，托管生产构建 exit 0 |
| 产品验收 | A01–A18 未完成；各场景状态、Web 与 Desktop 证据边界见[开发日志](log.md) |

当前验证环境为隔离的 `dsh web` Profile（`standby-dev`，端口 `19388`）。2026-10-11 Desktop 启动冲突已修复：用户配置与已安装插件恢复，验收 helper 与生产 standby 根未挂载；恢复观察不等于插件 UI 验证通过，历史 Desktop 验收记录保留为历史证据。详见[开发日志](log.md)与[事故、恢复与隔离记录](compatibility/host-0.2.0-rc.2.md#desktop-incident-and-web-isolation)。

目标宿主是 Desktop `0.2.0-rc.2`（`dsh-v0.2.0-rc.2`），Codex 固定为 `@openai/codex@0.153.4`。首个验收平台是 macOS；Windows ACL 与平台验收尚未完成。

## 开发构建与配置

使用现有应用的官方 `dsh` 启动器和独立开发 Web Profile；构建使用其托管 Node 及对应 pnpm 调用。不修改应用安装目录或 `app.asar`。下文用 `pnpm` 简写；GUI 环境应通过托管 Node 可执行文件和 pnpm 脚本的绝对路径调用，不假设交互式 shell 的 `PATH`。

在本插件包目录运行：

```sh
pnpm install --frozen-lockfile
pnpm generate
pnpm typecheck
pnpm test
pnpm build
```

`pnpm check` 按顺序执行生成、类型检查、测试和构建。生成使用固定 tag/SHA 的官方 Typert 元信息并写入生成产物，不手改生成文件。构建成功只说明产物建立，不代表 Desktop 产品验收通过。

让已构建包可以从实际 Profile 解析。固定标签的 CLI 支持把 pnpm 命令转发到 Profile；在对应 `dsh` 和 pnpm 可用的 shell 中，可安装本地开发依赖：

```sh
dsh plugin --profile <actual-profile-name> add /absolute/path/to/dsh-codex-standby
```

使用独立开发 Profile，例如 `standby-dev`，不要在日常 Desktop Profile 中安装验收 helper。该版本仅更换 Profile 名称不会隔离 DSH 会话与 JSON 存储；启动测试前通过最终覆盖层将会话、JSON 存储及附件指向独立根目录，并核对全局补丁之后的生效配置。Profile 插件数据也必须隔离。指令、凭证和 Codex 原生认证/历史仍沿用现有 home，不声称进程或账号完全隔离。Web 结果必须标为 Web 证据，不能追认 Desktop 专属验收。

本包当前声明客户端插件但没有 bundle patch，因此只安装依赖不会启用根插件。Plugins 页的 bundle 安装器要求 bundle；此开发包使用 Profile 依赖加下述显式配置。CLI 转发和 bundle 识别见[固定标签 CLI 参考](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.0-rc.2/apps/cli/reference/README.md#plugin-management)。

编辑前备份实际 Profile 的补丁。在该 Profile 的 `cordis.patch.yml` 中添加：

```yaml
- insert:
    - id: codex-standby
      name: dsh-codex-standby
      config: {}
```

根行拥有持久存储、执行服务和 `codexStandby` Remote facade。包的 `dsh.client` 声明及公开 `./client` loader 供宿主加载面板，不把浏览器模块插入宿主行。在面板列表打开 **Codex standby**，选择要管理 standby 的父会话。

模型权限单独授予。在目标 Agent Preset 现有 `config.plugins` 列表中追加以下子行：

```yaml
- id: tools-codex-standby
  name: dsh-codex-standby/tools
  config:
    toolPrefix: codex_standby_
```

保留 Preset 的现有子行和其他配置。补丁替换某行的 `config` 时替换整个值，因此先读取并保留完整现有 Preset 配置，再加入子行。根行放在 Preset 外，工具 consumer 放在 Preset 内。`toolPrefix` 必须符合 `^[A-Za-z_][A-Za-z0-9_]*$`，并避开该作用域内已有工具名。更新的 Preset 定义供新建 Agent 使用，现有 Agent 保留原组合。依据见固定标签的 [Preset 指南](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.0-rc.2/packages/preset/agent-preset/README.md)、[registry 指南](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.0-rc.2/packages/preset/agent-preset-registry/README.md)及 [Profile 启动指南](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.0-rc.2/packages/boot/app-boot/README.md)。

启用配置 HMR 时，有效补丁变更会重载宿主组合；否则重启宿主。客户端加载需要时刷新页面。创建任务前检查激活错误。固定宿主上的正常 Desktop 重启和生产根激活已观察到；完整操作与原 thread 重启恢复验收仍待完成，早期探针加载另有证据记录。

Codex 认证使用其原生登录和配置。默认传输用宿主 `process.execPath` 运行固定包内的 `bin/codex.js`，不依赖全局 `codex` 命令。受信根配置可指定 `nodeExecutable` 和 `codexWrapper`。`model` 可选，省略时沿用 Codex 原生模型选择；面板显示已确认的实际模型或“未知”。执行固定使用 `workspace-write`、`on-request` 和 `approvalsReviewer: user`；工具不能修改模型、环境或 sandbox。

## 启用、停用与移除

启用根行提供服务和面板，启用 Preset 子行提供模型工具。只移除或停用工具子行会改变新 Agent 的工具访问，不会停止根服务或已有工作；现有 Agent 在释放前保留旧 Preset 修订。

停用插件时，在根行设置 `disabled: true`（或添加以 id 匹配的覆盖行），等待 HMR 完成或重启。根插件卸载、停用或重载会停止其托管工作，保留本地记录。重新启用后恢复已保存状态，队列暂停；只打开面板不会继续工作。父会话归档也会停止并冻结其 standby，不阻止父会话归档。

移除本地依赖前，停用/移除根行和工具行、停止工作并保存需要的数据。通过相同的 Profile CLI 转发移除依赖（`dsh plugin --profile <actual-profile-name> remove dsh-codex-standby`）。移除依赖和归档不等于删除历史。官方 [Plugin Manager 指南](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.0-rc.2/packages/boot/plugin-manager/README.md)说明 Profile 开关及 HMR/重启行为；本包没有 bundle 声明的限制仍适用。

## 七项模型工具

默认工具族如下；Preset 前缀统一替换 `codex_standby_`。standby 归属于实际父会话和工作区，不出现在原生 `list_agents` 中，原生 `send_message` 或 `interrupt_agent` 也不能控制它。

| 工具 | 输入 | 含义 |
| --- | --- | --- |
| `codex_standby_create` | `request_id`、`name`、`prompt` | 持久保存身份和初始消息；回执不代表 thread 初始化或任务完成 |
| `codex_standby_send` | `request_id`、`agent_id`、`message`；可选 `delivery_mode`、`resume_queue` | 持久接收追问，默认 `queue`，`resume_queue: false` |
| `codex_standby_list` | 可选 `cursor`、`limit`、`include_archived` | 列出当前父会话内可访问的 standby |
| `codex_standby_status` | `agent_id` | 读取状态、队列、审批、结果和待领取通知 |
| `codex_standby_output` | `agent_id`；可选 `turn_id`、`cursor`、`limit` | 读取答案/公开输出，未结束或中断的输出标明 partial |
| `codex_standby_interrupt` | `request_id`、`agent_id` | 接受停止请求并暂停队列，匹配的 terminal 证据才确认停止 |
| `codex_standby_queue` | `request_id`、`agent_id`、`action`；可选 `message_id` | `pause`、`resume` 或 `cancel` 尚未提交的消息；cancel 需消息 id |

用任务创建 standby，保存返回的 `agentId`，通过 `status` 查看进度，在匹配 turn 结束后读取 `output`，再用 `send` 向同一身份追问。停止、重启或核对后，用 `queue` 显式恢复队列，或在恢复阻塞已解除时给新 send 设置 `resume_queue: true`。取消排队消息会将其移出派发；停止活动 turn 不会删除已排队的追问。

`queue` 排到后续 turn。`steer` 尝试在当前活动 turn 的最近步骤边界注入，不代表立即中断或保证接受。分页默认 50 条，上限 200；输入默认上限 64 KiB UTF-8，每个 standby 最多 100 条待处理消息。默认最多两个进程，等待审批也占容量，同一真实工作目录串行执行。空闲进程可在十分钟后释放，thread 保留。

重试相同写请求时复用 `request_id`。去重按 Profile、父会话和操作划分：内容不变返回原回执；相同 id 内容变化返回 `REQUEST_ID_CONFLICT`。新 id 不会识别重复意图。持久接收、远端执行完成和用户任务验收是不同状态。

## 面板、审批与结果

面板提供创建、直接追问、时间线/历史、部分输出、停止、队列控制、改名、归档/恢复和待领取结果。直接消息标为真人来源，使用同一个已保存 thread。恢复归档仍保持队列暂停，不能绕过已冻结/归档的父会话。

命令和文件变更审批在面板中显示对象范围。只选择提供的 Codex 原生决定：`accept`、`acceptForSession`、`decline` 或 `cancel`。只有请求给出具体提案时，才显示命令/网络规则 amendment。会话级批准可能授予比单次接受更广的持续权限，选择前查看显示范围。审批走本插件认证通道，不由 DSH 父会话工具审批策略回答；没有自动批准定时器，不想答复可停止任务。

答复必须仍匹配当前 thread、turn 和进程 generation。重启、断线或 turn 终态可能令其失效；刷新核对状态，不再点击旧审批。不支持的权限/表单/elicitation 请求被拒绝或取消。完整 Desktop 竞争验证仍待完成。

完成 turn 后生成持久的待领取结果通知。**查看结果**打开已保存答案，**领取结果**标记通知已收到。领取不重新运行 Codex、不删除输出，也不代表任务验收通过。部分/失败答案保持标注；面板重连后仍可查到待领取通知。通知不证明父模型已读答案，此开发构建不承诺自动向父会话发送消息。

## 投递不明与重启

连接中断或有副作用 RPC 的确认丢失可能产生 `delivery_unknown` 或“需要核对”，不会自动重发。按以下顺序使用面板：

1. **核对已有证据**读取/核对原 thread 和已知 turn，不重发消息。缺少证据时仍可能无法确定结果。
2. 查看后，**确认不确定性并解除队列阻塞**记录继续推进的决定。未知消息和审计历史保留，不证明旧操作失败或完成；队列仍暂停，需显式恢复。
3. **作为新请求重发（可能重复执行）**创建新请求/消息，关联旧未知消息；原记录仍未知。先检查文件及其他副作用，重复命令可能重复已经完成的工作。重发也保持队列暂停，准备好后显式恢复。

面板要求先把消息标记为已查看，才能确认或重发。重启后恢复已保存列表和历史、暂停遗留队列、把未清洁结束的执行置为需要核对，并令旧待处理审批失效。打开面板、轮询状态或点击通知不会继续执行。恢复使用原 thread、真实 cwd 和 Codex Home 身份；缺少登录、thread 或目录时给出可操作错误并保留映射，不悄悄新建替代会话。

## 存储、备份与恢复

私有插件数据位于 `<actual-profile-dir>/plugin-data/codex-standby/`，这是由实际 Profile 派生的插件约定路径。目录包含单写者锁、每个 agent 的 `journal.jsonl` 和 `snapshot.json`，以及 recovery/migrations 目录。journal 是权威来源，snapshot 是可重建缓存；与 DSH 会话文件和 Codex 原生历史独立，插件不改写后二者。

复制前关闭 Profile 宿主并确认托管进程已停止，将整个插件数据目录及 Profile 配置备份到私有位置。恢复应保留同一 Profile/Codex Home 身份。只备份插件数据不能重建丢失的原生 Codex thread 或认证；原生数据按其支持的备份方式单独保护。不要把凭证复制到诊断或共享仓库。

同一 Profile 存储只允许一个宿主写入。`STORE_LOCKED` 时停止另一写者，不移除活跃锁；无法证明持有者已退出时保留锁。日志尾部部分写入先保存到 recovery，再回放到最后完整有效记录；中间损坏或未知 schema 冻结执行。保留目录和错误码以供排查，不通过编辑 journal、删除未知历史或伪造 thread 映射来消除错误。手工修复或版本迁移前保留可恢复副本；降级遇到新 schema 必须拒绝写入。

归档、领取、停用和卸载均保留历史，不承诺自动过期清理或 purge 命令。用户消息、最终答案和 terminal 与受限展示输出分别保存；规范要求单 item 展示输出上限 1 MiB、单 turn 20 MiB，超出明确标注截断，这些边界仍需产品验收。时间线可能含私有源码和命令输出，备份应私有保存。删除插件数据不会删除 Codex 原生历史、工作区文件或 DSH 会话；永久删除属于单独明确操作，须先停止宿主并确认精确路径。

## 与官方插件的关系及参与

官方 `@deepseek-ai/dsh-subagent-codex` 每次委派新建临时 thread，只运行一轮并返回最终结果。本插件设计为与其并存，使用独立持久 supervisor 和面板，不注册 subagent provider 或原生 continuation 身份。真实共存验收仍待完成。

修改项目前阅读 [AGENTS.md](AGENTS.md)。[PRD](prd_v0.3.md)规定产品范围及 A01–A18/N01–N09，[spec](spec.md)规定契约与可靠性，[兼容证据](compatibility/host-0.2.0-rc.2.md)记录精确宿主基线已证明的行为。源码和测试位于 `src/`、`tests/`，构建/生成脚本位于 `scripts/`，生成产物位于 `lib/`，历史规范位于 `archive/`。开发状态、验收进展与问题排查见[开发日志](log.md)。需求和设计变更必须先更新权威文档，再实现。
