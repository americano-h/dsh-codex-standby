# DSH Codex Standby

[简体中文](README.zh.md) · Version `0.1.0`

DSH Codex Standby lets DeepSeek Harness delegate a task to a local Codex CLI from an ongoing conversation. It was built for work that spans several rounds of review and follow-up. DSH keeps the task context in a native child conversation, and Codex resumes the thread associated with that child when you return to it.

## What it does

- **Delegate with context.** Select **@Codex standby** in the main conversation and send a task. The child receives relevant conversation context, current instructions and the workspace. It forwards the task to the local Codex CLI.
- **Resume the same task.** Results from parent-assigned tasks return to the parent. Follow-ups typed in the child stay there. The parent can reference that child with `@` to look up prior results without starting a new Codex turn.
- **Use DSH's conversation controls.** Open a child from its card or sidebar, queue follow-ups while it is busy, and stop the active turn. Workspace access and approvals follow the task's permissions.
- **Choose a Codex model.** Set a plugin default, select a model for a single child, or use the current CLI configuration. The interface follows DSH's language setting and includes eight translations.

## Install

You need DSH `0.2.3-alpha.2` and a local Codex CLI that is available to the DSH process and already signed in. Use `dsh --version` and `codex login status` to check. The release can be installed into a compatible DSH Profile, including `web` and `desktop`. The interactive workflow was tested in DSH Web on macOS.

Clone the repository or download the [prebuilt bundle](deploy/dsh-codex-standby-0.1.0.tgz). Keep the bundle at a stable path so the profile can reinstall it.

```sh
git clone https://github.com/americano-h/dsh-codex-standby.git
cd dsh-codex-standby
dsh plugin --profile web add "$PWD/deploy/dsh-codex-standby-0.1.0.tgz"
```

For `--profile desktop`, open DSH Desktop once to initialize its Profile, then fully quit it before running the install command. You can also specify a compatible custom Profile by name. If you downloaded the bundle separately, pass its absolute path. Start `dsh web` or reopen DSH Desktop, depending on the Profile you chose.

Run `shasum -a 256 deploy/dsh-codex-standby-0.1.0.tgz` to verify the bundle. The expected SHA-256 is `121d50a8bd0066d054307b4790adbedb91d04df5ba70a5dd1e1ce44416446375`.

To update, install the new bundle into the same Profile. To uninstall, run `dsh plugin --profile web remove dsh-codex-standby`, substituting your Profile name as needed.

## Try it and configure it

1. In **Settings → Codex Standby**, check that the plugin is enabled. If DSH cannot find the CLI, set the Codex executable to its absolute path.
2. In a main conversation, select **@Codex standby** and send “Calculate 19 + 22 without changing any files.” The parent should receive **41**.
3. Open the child and ask it to add 9. The child should reply **50**. Reference the child from the parent with `@` to ask what it returned.
4. To add a model, enter its ID and display name under **Model catalog**, then save. Select it as the plugin default or in a child's model picker. **Use CLI configuration** follows the Codex CLI's current default.

## Build from source

Use the Node.js version required by [package.json](package.json). The DSH compatibility baseline uses Node.js `24.22.3` and pnpm `11.28.5`.

```sh
pnpm install --frozen-lockfile
npm run check
npm run install:profile -- web
```

`npm run check` generates the host bindings, checks types and builds both bundles. It also runs the automated tests when the local test directory is available. For a release build, pass `desktop` or another compatible Profile to `install:profile`. Development builds with a `-dev` suffix use `npm run install:web` and the isolated `web` Profile.

The [source](src), [build scripts](scripts), [host configuration](cordis.patch.yml), [translations](locale) and dependency lockfile are part of the repository. [Issue tracker](https://github.com/americano-h/dsh-codex-standby/issues)
