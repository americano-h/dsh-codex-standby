# DSH Codex Standby

[English](README-en.md) · 版本 `0.1.0`

DSH Codex Standby 让 DeepSeek Harness 在会话中把任务委派给本机 Codex CLI。插件面向需要多轮审阅和追问的工作。DSH 在原生子会话中保留任务上下文，回到该子会话时，Codex 会继续使用已绑定的 thread。

## 功能

- **带着上下文委派。** 在主会话选择 **@Codex standby** 并发送任务。子会话继承相关上下文、本轮要求和工作区，再把任务交给本机 Codex CLI 执行。
- **在同一会话续问。** 主会话发起的任务完成后自动回报。用户在子会话直接追问，答复留在子会话。主会话可以用 `@` 引用该子会话，查阅已有结果，无需发起新的 Codex 轮次。
- **沿用 DSH 会话操作。** 通过任务卡片或侧栏打开子会话，忙时排队，必要时停止当前轮次。工作区访问和审批遵循该任务的权限。
- **选择 Codex 模型。** 可设置插件默认模型、为单个子会话选模，或沿用 CLI 当前配置。界面跟随 DSH 通用语言，提供八种语言。

## 安装

需要 DSH `0.2.3-alpha.2`，以及 DSH 进程可访问、已登录的本机 Codex CLI。可用 `dsh --version` 和 `codex login status` 检查。正式版支持安装到兼容的 DSH Profile，包括 `web` 和 `desktop`。交互流程在 macOS 的 DSH Web 上实测过。

可以克隆仓库，也可以直接下载[预编译安装包](deploy/dsh-codex-standby-0.1.0.tgz)。请将安装包保存在固定路径，供该 Profile 后续重装。

```sh
git clone https://github.com/americano-h/dsh-codex-standby.git
cd dsh-codex-standby
dsh plugin --profile web add "$PWD/deploy/dsh-codex-standby-0.1.0.tgz"
```

安装到 DSH Desktop 时使用 `--profile desktop`。先打开一次 DSH Desktop 初始化 Profile，完全退出后再执行安装命令。也可指定兼容的自定义 Profile。若单独下载了安装包，传入其绝对路径。安装后按所选 Profile 启动 `dsh web` 或重新打开 DSH Desktop。

使用 `shasum -a 256 deploy/dsh-codex-standby-0.1.0.tgz` 校验安装包。SHA-256 应为 `121d50a8bd0066d054307b4790adbedb91d04df5ba70a5dd1e1ce44416446375`。

升级时将新包安装到同一个 Profile。卸载可运行 `dsh plugin --profile web remove dsh-codex-standby`，其中 `web` 按实际 Profile 替换。

## 试用与设置

1. 在 **设置 → Codex Standby** 中确认插件已启用。若 DSH 找不到 CLI，可填写 Codex 可执行文件的绝对路径。
2. 在主会话选择 **@Codex standby**，发送“请只读计算 19 + 22”。主会话应收到 **41**。
3. 打开子会话并追问“再加 9”。子会话应答复 **50**。回到主会话，用 `@` 引用该子会话即可查询已有结果。
4. 在 **模型目录** 填写模型 ID 和显示名称并保存，即可设为插件默认，或在子会话中单独选择。选择 **沿用 CLI 配置** 时使用 Codex CLI 当前的默认模型。

## 从源码构建

使用 [package.json](package.json) 声明的 Node.js 版本。DSH 兼容基线使用 Node.js `24.22.3` 和 pnpm `11.28.5`。

```sh
pnpm install --frozen-lockfile
npm run check
npm run install:profile -- web
```

`npm run check` 会生成宿主绑定、检查类型并构建宿主端和客户端。本地有测试目录时也会执行自动化测试。构建正式版时，`install:profile` 可以指定 `desktop` 或其他兼容 Profile。带 `-dev` 后缀的开发版使用 `npm run install:web` 安装到隔离的 `web` Profile。

仓库包含[源码](src)、[构建脚本](scripts)、[宿主配置](cordis.patch.yml)、[语言文件](locale)和依赖锁文件。[问题反馈](https://github.com/americano-h/dsh-codex-standby/issues)
