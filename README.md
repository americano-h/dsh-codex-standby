# DSH Codex Standby

[简体中文](README.zh.md) · 0.1.0-dev.7

Type `@` in a DSH conversation and select **Codex standby** to delegate to your local Codex CLI. A native, resumable child conversation carries the task and its context. Tasks assigned by the parent report back automatically. Direct follow-ups stay in the child conversation until the parent references it with `@`.

## Install in DSH Web

The tested environment is macOS with DSH `0.2.3-alpha.2` and an authenticated local Codex CLI. Check `dsh --version` and `codex login status` on the deployment machine, then run

```sh
git clone https://github.com/americano-h/dsh-codex-standby.git
cd dsh-codex-standby
dsh plugin --profile web add "$PWD/deploy/dsh-codex-standby-0.1.0-dev.7.tgz"
```

You can also download the [prebuilt bundle](deploy/dsh-codex-standby-0.1.0-dev.7.tgz) and pass its absolute path to the same install command. Keep the downloaded file at a stable path so the profile can reinstall it. Start `dsh web` or refresh an existing Web window. Restart the Web profile if prompted by the host.

## Verify and configure

- Open **Settings → Codex Standby** and check that Codex is enabled. In the main conversation, select `@Codex standby` and ask it to calculate 19 + 22 without editing files. The parent should receive 41. Open the child and ask it to add 9. The answer, 50, should appear there.
- The default model comes from your CLI. To make additional models available, enter each model ID and display name in the plugin settings, then save. You can set a plugin default or choose a model for one standby child.
- To verify the download, run `shasum -a 256 deploy/dsh-codex-standby-0.1.0-dev.7.tgz`. The deployment bundle's SHA-256 is `ddb9d533a5b550515d195c0a57f2d4834416b444f894a97e5dfc1eb5195070bd`.
