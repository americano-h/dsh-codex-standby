# DSH Codex Standby

[English](README-en.md) · 版本 `0.1.3` · DSH Standby 系列 · [版本记录](CHANGELOG.md)

DSH Codex Standby 把 DeepSeek Harness 的委派流接到本机 Codex CLI。主会话照常讨论和分工，执行交给 Codex，结果回到原生可续接子会话；下次打开同一子会话，Codex 继续原来的 thread。

> - 系列：DSH Standby，一套界面与工具，支持多个本机 coding agent 后端。
> - 本插件后端：Codex CLI，通过本机 app-server 协议通信。
> - 运行形态：DSH 原生子会话与 Codex thread 一一绑定。
> - 适用环境：macOS 上的 DSH Web / Desktop，本机已安装并登录 Codex CLI。

## 背景与动机

### 同一类问题

- DSH 已经有原生子代理，但不少用户同时保有 Codex CLI：特定模型、额度、工具链，或已经积累的 thread。
- 在终端与 DSH 之间来回复制上下文成本很高，状态也容易分散。
- 一次性的 CLI 调用无法在 DSH 会话里自然追问、回查和停止，协作变成“发一条命令，再手工搬结果”。

### Standby 系列的做法

- 把本机 coding agent 视为 DSH 的一种外部后端，用原生可续接子会话承载它。
- DSH 负责会话、上下文、权限、可见性和界面；CLI 负责执行，并持久化自己的会话记录。
- 一个产品、多个后端：Codex 与 Antigravity 共用交互契约，后端差异由适配层吸收，用户不必学两套操作。

### 本插件的定位

- 适合：主线讨论在 DSH，执行交给 Codex；需要多轮审阅、追问和续接；希望结果自动回到主会话。
- 也适合：已经用 Codex 处理代码修改、工具调用和长任务，希望把这些 thread 纳入 DSH 的调用树与权限边界。
- 不适合：只想跑一条一次性 shell 命令，或本机没有可用的 Codex 登录。

## 系列共性

以下行为由 DSH Standby 系列共同定义。Codex 与 Antigravity 的入口、卡片、队列和设置结构一致；本插件只替换后端协议与专有选项。

### 1. 从 `@` 菜单发起委派

在主会话输入 `@`，菜单会在“文件与文件夹”上方列出每个可用的 provider。选中 **Codex standby** 只写入草稿，发送后才执行；发送内容以固定前缀 `[Delegate to Codex Standby]` 开头，后接你的任务。原生子会话继承已结束的对话轮次，主代理另外传入本轮目标、约束、引用和路径。

![主会话 @ 菜单中的 Codex standby 入口](https://raw.githubusercontent.com/americano-h/dsh-codex-standby/main/docs/screenshots/codex/01-delegate-menu.png)

### 2. 原生可续接子会话

子会话使用 DSH 原生的卡片、侧栏和状态栏。一个子会话绑定一个 Codex thread：首次执行建立 thread，之后恢复同一 thread 再开新轮。刷新页面、重启 DSH 或隔天回来，仍可续接原 thread。可续接卡片的底栏显示“已完成 · 可续接”。

![Codex standby 子会话完成结果](https://raw.githubusercontent.com/americano-h/dsh-codex-standby/main/docs/screenshots/codex/02-child-result.png)

### 3. 主会话自动回报一次

主代理发起的轮次完成后，结果自动回到父会话一次，不需要点击“接收”或“交接”。回报通常控制在约 1–2k token，保留结论、改动、文件位置、验证结果和遗留问题；长输出留在子会话记录中按需查看。

![主会话收到 Codex standby 的自动回报](https://raw.githubusercontent.com/americano-h/dsh-codex-standby/main/docs/screenshots/codex/03-parent-report.png)

### 4. 子会话内续问，结果留在本地

直接在子会话里追问，会续接同一个 Codex thread。答复、文件位置和错误留在子会话，不通知、不唤醒、也不静默写入主会话。忙时输入沿用原生队列；停止只影响当前轮，已完成的工作和队列保留，由你决定继续还是撤回。

### 5. 从主会话 `@` 只读回查

主会话输入 `@`，从“对话”分组顶部选中已有的子会话，可以附带查询范围再发送。发送后只读读取该子会话已有问答和证据，不启动 CLI、不增加 Codex 轮次；查询结果此时才进入主会话上下文。

![主会话通过 @ 只读查询 Codex standby 子会话](https://raw.githubusercontent.com/americano-h/dsh-codex-standby/main/docs/screenshots/codex/04-mention-lookup.png)

### 6. 原生交互：卡片、侧栏、队列、停止、调用树

委派卡片、侧边子会话、输入栏、消息队列、停止和续接都沿用 DSH 自身的控件、主题、状态和尺寸。启用 Better Sidebar 后，调用树里只有绑定本插件的子卡显示透明编织图标；节点详情提供“查看转录”和“在主窗口打开 / 在侧边栏打开”。普通子代理和工作流节点保持原样。

![Better Sidebar 中的 Codex standby 调用树](https://raw.githubusercontent.com/americano-h/dsh-codex-standby/main/docs/screenshots/codex/05-call-tree.png)

### 7. 权限与工作区

子会话默认继承主会话的工作目录和 DSH 权限。可以从子会话左下角选择独立权限或恢复继承。明确只读优先约束本轮。命令或文件审批由主会话和对应子会话共享，第一个有效决定生效。卡片展示可用选择、命令或文件及其作用范围。

### 8. 模型与设置页

在 **设置 → Codex Standby** 管理启用开关、模型目录、默认模型、默认推理强度、Codex 默认审批策略、CLI 可执行文件、最大并发数和自动唤醒预算。模型目录要求填写唯一的模型 ID 与显示名称，支持编辑、删除、拖动排序和键盘上下移动。子会话输入栏左下为权限，右下为 Codex 模型，主窗口和侧栏均保留原生发送与停止。审批策略有按需询问、不受信任的命令和从不请求审批三个选项，适用于后续投递。

模型按“子会话显式选择 → 插件默认 → 本机 CLI 配置”解析；选“沿用 CLI 配置”直接使用 Codex 当前默认模型。排队消息在入队时固定选择，之后改设置不会影响已排队项。

![Codex Standby 设置页的模型目录](https://raw.githubusercontent.com/americano-h/dsh-codex-standby/main/docs/screenshots/codex/06-settings-models.png)

### 9. 八种界面语言

界面跟随 DSH 通用语言设置，支持中文、英语、德语、西班牙语、法语、日语、葡萄牙语和俄语。模型显示名和固定委派前缀保留原文。禁用插件后暂停新投递，历史记录仍可查看。

## Codex Standby 的特性

### 1. 与 Codex thread 一一绑定

插件通过本机 Codex app-server 的标准输入输出通信：首轮 `thread/start` 建立 thread，后续 `thread/resume` 恢复，再用 `turn/start` 开新轮。绑定关系归当前 DSH Profile；Codex 的对话历史由本机 CLI 管理。无法确认投递、thread 丢失或权限改变时，插件会明确提示，由你决定是否携摘要新建，而不是擅自重发或切换目录。

### 2. 模型目录与推理强度

- 可在设置页维护模型目录，并把某一项设为插件默认。
- 推理强度支持 `none`、`minimal`、`low`、`medium`、`high`、`xhigh`，也可选择“沿用 CLI 配置”。
- 子会话可以单独覆盖模型；在子会话内切换模型后，后续轮次仍使用同一条 Codex thread。
- 删除子会话正在使用的模型后，该子会话回退到插件默认；删除默认模型后回退到 CLI 配置。

### 3. 按轮次归属的回报

回报按本轮首条任务消息判断来源：主代理发起的任务只向父会话回报一次；用户在子会话内发起的轮次留在本地。父会话按原生委派对应的 Codex 轮次读取结果。失败回报区分审批拒绝、停止、空回复、上游错误与投递未知，并保留已有正文、结构化状态和可用用量。投递未知等待核对。

### 4. 与家族其他后端并存

同一个 Profile 可以同时安装 Codex 与 Antigravity。两者使用独立的配置、存储、工具前缀、Remote 命名空间、Child UUID 前缀和图标；`@` 菜单各有一项，侧栏标题后的灰色后端名和调用树图标互不干扰。

### 5. 适用与不适用

- 适合需要长上下文、代码修改、工具调用和多轮审校的任务。
- 适合把 Codex 已积累的 thread 纳入 DSH 的统一委派与回查。
- 不适合把 CLI 当作无状态的一次性命令执行器；这种场景直接用终端更简单。
- 不适合在 DSH 退出后仍需持续运行的后台任务。

## 安装

0.1.3 已在源码中实现并构建，双 provider 的真人 Web 验收待完成。下方 npm 和预编译命令安装已交付的 0.1.1。验证本次改动使用方式三，并指定临时 `DSH_HOME` 与 `web` Profile。

### 前置条件

- macOS。
- DSH `0.2.3-alpha.2`（主基线）或 `0.2.2-rc.5`（兼容）。
- 本机已安装 Codex CLI，并完成登录：

```sh
codex --version
codex login status
```

- 从源码构建时，使用 [package.json](package.json) 要求的 Node.js 版本。

### 方式一：从 npm 安装

在 DSH 的「插件 → 添加插件」中输入 `dsh-codex-standby@0.1.1`，或使用命令行：

```sh
dsh plugin --profile web add dsh-codex-standby@0.1.1
```

若 npm 镜像还未同步，可在命令末尾加上 `--registry=https://registry.npmjs.org`。

### 方式二：预编译安装包

下载[预编译安装包](deploy/dsh-codex-standby-0.1.1.tgz)，或克隆仓库后使用仓库内的包。请把安装包保存在固定路径，供该 Profile 后续重装。

```sh
git clone https://github.com/americano-h/dsh-codex-standby.git
cd dsh-codex-standby
dsh plugin --profile web add "$PWD/deploy/dsh-codex-standby-0.1.1.tgz"
```

安装到 DSH Desktop 时使用 `--profile desktop`。先打开一次 DSH Desktop 初始化 Profile，完全退出后再执行安装命令。也可以指定兼容的自定义 Profile，此时传入安装包的绝对路径。安装后按所选 Profile 启动 `dsh web`，或重新打开 DSH Desktop。

### 方式三：从源码构建安装

```sh
pnpm install --frozen-lockfile
npm run check
npm run install:profile -- web
```

`npm run check` 会生成宿主绑定、检查类型并构建宿主端和客户端；本地存在测试目录时也会运行自动化测试。`install:profile` 可以替换为 `desktop` 或其他兼容 Profile。带 `-dev` 后缀的开发版使用 `npm run install:web`，只安装到隔离的 `web` Profile。

### 安装后验证

1. 打开 **设置 → Codex Standby**，确认插件已启用；若 DSH 找不到 CLI，填写 Codex 可执行文件的绝对路径。
2. 在主会话选择 **@Codex standby**，发送“请只读计算 19 + 22，不修改文件”。主会话应收到 **41**。
3. 打开子会话，追问“再加 9”，应答复 **50**。回到主会话，用 `@` 引用该子会话，可以只读查询已有结果。
4. 在 **模型目录** 添加模型 ID 与显示名称并保存，即可设为插件默认，或在子会话中单独选择。

### 升级与卸载

升级时把新包安装到同一个 Profile。卸载：

```sh
dsh plugin --profile web remove dsh-codex-standby
```

其中 `web` 按实际 Profile 替换。

## DSH 版本适配

| 项目 | 要求 |
| --- | --- |
| DSH | `0.2.3-alpha.2`（主基线，已验证）；`0.2.2-rc.5`（用户实测，兼容） |
| Node.js | `^24.22.3 || >=26.13.1`（源码构建与检查） |
| Codex CLI | 本机安装并已登录；可在设置页指定绝对路径 |
| 平台 | macOS；DSH Web 实测，Desktop 走同一 Profile 安装机制 |
| 源码版本 | `0.1.3` |
| 当前预编译包 | `0.1.1` |

未列出的 DSH 版本未经验证。升级 DSH 后，先按“安装后验证”跑一遍委派、续问和 `@` 回查，再用于正式任务。

## 已知限制

- 需要本机 Codex CLI 保持可用并已登录；认证、额度和模型可用性由 Codex 侧决定。
- 0.1.3 的双端审批、权限选择以及双 provider 并存交互仍待登录后的 Web 验收。历史 Web 截图对应早期版本。
- DSH 自动审查预设依宿主配置显示。Codex 审批路由到用户。共享 Codex 配置的规则修改选项显示原始范围并禁用；完全权限可对本会话明确批准。
- DSH 退出后不会继续运行 CLI 轮次；本插件不提供托管服务、多机同步或接管 DSH 之外的 Codex 会话。
- Codex thread 历史由本机 CLI 保存；清理 CLI 数据会导致旧子会话无法续接。
- `0.2.2-rc.5` 是兼容范围，不代表所有新交互都已在该版本逐一回归。

## 反馈与链接

- [GitHub 仓库](https://github.com/americano-h/dsh-codex-standby)
- [问题反馈](https://github.com/americano-h/dsh-codex-standby/issues)
- 源码、构建脚本、宿主配置、语言文件和依赖锁文件都在仓库中。
