# AGENTS.md

本文件是 `dsh-codex-standby` 的项目规则，对在本目录工作的所有 agent 生效。它比用户级全局规则更具体，冲突时以本文件为准；本文件没写到的，按全局规则执行。

## 项目是什么

`dsh-codex-standby` 是 DeepSeek Harness Desktop 的独立插件，提供可持续协作的“Codex standby”：持久 thread、多轮追问、实时进度、真人审批、重启恢复。它与官方一次性插件 `@deepseek-ai/dsh-subagent-codex` 并存。

项目采用 v0.3 需求与规范作为实现基线。开发状态、验收进展及问题排查统一记录在 [log.md](log.md)，不在本文件重复维护。

## 文档职责与查询指针

| 要查询的内容 | 文档与职责 |
| --- | --- |
| 项目介绍、构建安装、快速上手 | [README.md](README.md)（英文）、[README.zh.md](README.zh.md)（中文）；保持轻量，不累积开发状态表和排查记录 |
| 项目介绍、目录结构、查询指针、主要约束、命名与协作规则 | [AGENTS.md](AGENTS.md)；`CLAUDE.md` 是本文件的软链，使用同一份规则 |
| 当前状态、验收进展、问题现象、排查、解决与待办 | [log.md](log.md)；中文，按主题使用结构化 bullet points，并链接原始证据 |
| 产品范围、用户行为、验收场景 | [prd_v0.3.md](prd_v0.3.md)；需求权威 |
| 协议、状态机、可靠性、代码规范 | [spec.md](spec.md)；技术规范权威 |
| 精确宿主基线实际证明的行为、实验方法与结果 | [compatibility/host-0.2.0-rc.2.md](compatibility/host-0.2.0-rc.2.md)；证据权威，log 只做索引和摘要 |
| 被取代的需求与规范 | `archive/`；历史参考，不作为现行实现依据 |

- 需求或设计要变，先改文档，再改实现。PRD 和 spec 互相引用的编号（R、N、A、G0）要同步。
- 不得把缺少的 P0 功能自行降到后续版本，也不得把未验证的接口写成已具备。
- README 只做概述，不承载规范；与 PRD、spec 冲突时以后两者为准。

## 基线与证据来源

- 宿主基线是 Desktop `0.2.0-rc.2`，对应发布标签 `dsh-v0.2.0-rc.2`；Codex 协议基线是 `@openai/codex@0.153.4`。
- 本机 `~/agents/deepseek-harness*` 仓库**没有**这个标签，不能当作该版本行为的依据。上游 `master` 和在线文档同理。
- 官方源码按标签取：`gh api "repos/deepseek-ai/deepseek-harness/contents/<路径>?ref=dsh-v0.2.0-rc.2" -H "Accept: application/vnd.github.raw"`。
- 同版本可运行的官方包在已安装应用的 `app.asar` 内（`dsh/node_modules/@deepseek-ai/*`），用 `compatibility/remote-push/asar-extract.mjs` 解到临时目录后使用。只读取，不修改应用包。
- 写进文档的每条“官方事实”都要能指到上述来源之一；说不出来源的写成待验证。

## 目录约定

```text
README.md            英文项目介绍与快速上手
README.zh.md         中文项目介绍与快速上手
AGENTS.md            项目规则、文档结构与查询指针
log.md               中文开发日志：状态、验收进展、问题排查与解决记录
CLAUDE.md            指向 AGENTS.md 的软链，不单独编辑
prd_v<版本>.md        现行需求文档，根目录只保留一份
spec.md              现行技术规范，文件名不带版本
archive/             被取代的版本：prd_v<版本>.md、spec_v<版本>.md
compatibility/       宿主兼容记录与实验（desktop-probe/ 可含最小插件的 package.json、*.ts(x)、*.mjs、cordis.patch.yml；desktop-probe/generated-source/index.ts、types.ts 保存供生成器读取的探针服务与公开类型源；typert-generation/ 保存生成器复现脚本）
src/  tests/         M1 源码与 *.test.ts，布局见 spec 13.1；src/types.ts 为共享业务契约
scripts/             *.mjs 构建、生成、类型检查与检查脚本；不存实验结果
locale/              en.json、zh.json 插件元信息
lib/                 构建产物与 Typert 生成产物（不手改）
package.json         ESM 包清单、固定依赖及公开 exports
pnpm-lock.yaml       固定依赖锁
tsconfig*.json        严格宿主/客户端/测试编译配置
.gitignore           忽略依赖、构建产物与临时文件
```

- **根目录**只放现行文档和包级文件。临时文件、解包的运行时、下载的源码放会话临时目录，不进项目。
- **`archive/`**：出现新版本时，在同一次任务内把旧 PRD 和旧 spec 一起移入，文件头标明“已被 vX 取代”，内部链接改成指向同目录副本和 `../` 下的现行文件。不删除、不覆盖已有归档。同版本内的修订不归档。
- **`compatibility/`**：`host-<宿主版本>.md` 按 G0 编号追加记录；每个实验一个子目录，放可重跑的脚本和 `result-<YYYY-MM-DD>.json`。重跑时新增结果文件，不覆盖旧的。不得包含凭证、私有源码或用户历史。
- `compatibility/web-probe/`：同版本独立 Web 实验的 `package.json`、`*.mjs` 与 `cordis.patch.yml`；宿主包装包不得声明 `dsh.client`，结果按时间戳新增，Web 证据不得冒充 Desktop 验收。
- Web 操作探针的私有运行记录仅放 `/Users/mac/.dsh/profiles/standby-dev/plugin-data/web-probe-claims/`：`action-host-claim-<runId>.json`、`action-claim-<runId>.json` 以及 `scene-<phase>-<runId>-<timestamp>.json`。它们不是公开实验产物；目录权限 0700、文件 0600，校验 canonical realpath 后使用 `wx` 与 fsync 写入，不覆盖、不重放。scene 只保存本次合成对象 ID 和操作 request ID，不保存 token；公开报告仍只保存哈希。
- Web 崩溃探针沿用上述私有目录：`crash-host-claim-<runId>.json`、`crash-claim-<runId>.json` 与 `crash-scene-<phase>-<runId>-<timestamp>.json`，同样校验 canonical realpath、0700/0600、`wx` 和 fsync。scene 仅记录本次合成对象、request ID、专用 cwd 和进程身份；认证 URL 仅经受管 stdin 传递。每次运行只测试 `before-send` 或 `ack-confirmed`，cwd 由 `/tmp/dsh-standby-crash-<case>-*` 新建并取 canonical realpath（macOS 通常为 `/private/tmp/`）；保留现场、不删除或复用。公开报告命名 `result-crash-{host,browser}-<timestamp>-<runId>.json`，只保存脱敏阶段证据和哈希；阶段通过不等于 A08 全部通过，重启验证由外部明确执行。
- 新增一类文件前，先在这里和 spec 13.1 写明放哪、怎么命名。

## 命名

| 对象 | 名称 |
| --- | --- |
| 插件、项目目录 | `dsh-codex-standby` |
| 模型工具族 | `codex_standby_*`（前缀可由 Agent Preset 行配置） |
| Remote 命名空间 | `codexStandby` |
| 插件私有存储目录 | `<profile-plugin-data>/codex-standby/` |
| 产品概念 | Codex standby，简称 standby；中文不另译，解释含义时用“待命” |
| 内部模块与类型 | `StandbyService`、`StandbyRecord`、`standby-service.ts`、`standby-panel.tsx` |

所有名称都与 standby 对齐，新内容不得再出现 colleague 或“同事”。旧名只在归档文件和 2026-10-10 的实验脚本、结果中保留，不改写：产品概念“Codex 同事”、插件工作名 `dsh-subagent-codex-persistent`、工具族 `codex_colleague_*`、命名空间 `codexColleagues`、存储目录 `codex-colleagues/`、内部类型 `ColleagueService` 与 `ColleagueRecord`。不要把本插件写成 `dsh-subagent-codex`，那是官方插件。

## 不可做的事

- 不修改应用安装目录、`app.asar`、官方插件、Codex 原生存储和认证文件、DSH session 格式。
- 不注册 subagent provider，不把 standby 登记进原生 subagent 目录、`list_agents` 或 continuation 归属图。
- 不调用 `ctx.approval`、不应答 `approval/request`；审批只走本插件的通道，不自动批准。
- 不回答 `workspace/session-activity`；不使用 `ctx.remote.$on` 传插件事件。
- 不导入其他插件的运行时值，不导入包未公开导出的内部文件。
- 不自写 JSONL framing、RPC 关联、进程终止梯级或客户端传输通道；这些用官方 seam。
- 结果不明的有副作用操作不自动重发；恢复时不悄悄新建 thread 冒充原上下文。
- 密钥、token、密码不进代码、日志、文档和实验结果。

各条的理由见 spec 第 2 节和 4.3、11.2。

## 工作方式

- **先验证，后实现。** 完整功能开发前先过 spec 第 3 节的 G0 门槛。当前最大的未知在宿主侧：真实 Desktop 的插件加载、客户端面板挂载、Typert 生成产物。
- **实验要可重跑。** 脚本进 `compatibility/<实验名>/`，结论、方法、未覆盖范围写进 `host-0.2.0-rc.2.md`。假进程和单进程实验不能代替真实 Desktop 验证，记录里要写清楚。
- **如实报告。** 没跑的验证说没跑，失败的贴出输出。文档或假协议测试通过，不等于产品完成。
- 实现阶段的类型、并发、错误处理和测试要求见 spec 第 13、14 节。
- 固定依赖安装：`pnpm install --frozen-lockfile`。生产生成：`pnpm generate`；读取固定 tag/SHA 的官方 Typert 类型元信息，在系统临时目录生成，产物留在 `lib/`，不手改。
- 构建：`pnpm build`；生成契约、宿主声明、严格客户端编译、宿主与客户端 loader 产物。类型检查：`pnpm typecheck`（宿主、测试、客户端严格配置）。测试：`pnpm test`（`tests/unit/` 与 `tests/integration/`）。完整检查：`pnpm check`，顺序执行生成、类型、测试、构建。
- 以上命令建立于 M1；最终通过状态以实际结果为准。GUI 环境使用 Desktop 托管的 Node 和对应 pnpm 脚本绝对路径，不依赖 PATH。每次变更运行适当检查，不用模拟测试替代 Desktop 产品验收。

## 文档规则

- 默认中文；代码、命令、标识符用英文。`README.md` 是英文，`README.zh.md` 是中文，两份内容保持一致，改一份必须同步另一份。
- 引用块（`>`）每条写成独立的 `> - ...`，多主题之间用空的 `>` 行分组。
- 改完文档后检查：相对链接都能打开；根目录没有被取代的旧版本；PRD、spec、README 里的状态和编号一致。
- 项目状态变化时更新 `log.md` 的当前摘要，并保留历史记录与证据链接；README 只维护简短的发布状态和日志入口。
- `log.md` 按主题使用结构化 bullet points：注明现象、已验证事实、处理、结果、限制和下一步；区分当前摘要与迁入的历史记录，不把猜测写成根因。
- 本轮迁入日志不改写兼容报告或原始结果；新验收结论先进入对应兼容记录，再在日志中摘要和引用。

## Git

本目录为 Git 仓库，远程为 `https://github.com/americano-h/dsh-codex-standby`，默认分支为 `main`。Commit message 用英文，简洁说明变更意图；不自动 push，等用户明确要求。
