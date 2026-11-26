# DSH Codex Standby

[English](README.md) · 0.1.0-dev.7

在 DSH 主会话输入 `@` 并选择 **Codex standby**，即可把任务委派给本机 Codex CLI。原生可续接子代理负责交接上下文。主代理发起的任务完成后会自动回报；在子会话里直接续问，答复留在子会话。主会话需要时可用 `@` 引用已有问答。

## 安装到 DSH Web

已验证环境为 macOS、DSH `0.2.3-alpha.2` 和已登录的本机 Codex CLI。先用 `dsh --version`、`codex login status` 确认环境。在部署机器上执行：

```sh
git clone https://github.com/americano-h/dsh-codex-standby.git
cd dsh-codex-standby
dsh plugin --profile web add "$PWD/deploy/dsh-codex-standby-0.1.0-dev.7.tgz"
```

也可直接下载[预编译安装包](deploy/dsh-codex-standby-0.1.0-dev.7.tgz)，将命令中的路径替换为下载文件的绝对路径。将安装包保存在固定位置，供该 Profile 后续重装。启动 `dsh web`；已有 Web 窗口请刷新，若宿主提示重启，请重启 Web Profile。

## 验证与设置

- 打开 **设置 → Codex Standby**，确认已启用。在主会话选择 `@Codex standby`，发送“请只读计算 19 + 22”。主会话应收到 41；在子会话追问“再加 9”，应就地收到 50。
- 默认使用本机 CLI 的模型。要增加选项，在插件设置的“模型目录”填写模型 ID 和显示名称并保存，可设为插件默认，也可在单个 standby 子会话中选择。
- 下载后可用 `shasum -a 256 deploy/dsh-codex-standby-0.1.0-dev.7.tgz` 校验。此部署包的 SHA-256 为 `ddb9d533a5b550515d195c0a57f2d4834416b444f894a97e5dfc1eb5195070bd`。
