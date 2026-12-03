# DSH Codex Standby

[简体中文](README.md) · Version `0.1.3` · Part of the DSH Standby family · [Changelog](CHANGELOG.md)

DSH Codex Standby connects DeepSeek Harness delegation to a local Codex CLI. You keep planning in the main conversation; Codex executes the task, and the result returns to a native resumable child conversation. When you reopen that child, Codex continues the same thread.

> - Family: DSH Standby — one interface and one tool set for multiple local coding-agent backends.
> - Backend: Codex CLI, reached through the local app-server protocol.
> - Runtime shape: each native DSH child is paired with one Codex thread.
> - Environment: DSH Web or Desktop on macOS, with a local, signed-in Codex CLI.

## Why this exists

### The same problem

- DSH already has native subagents, but many users also keep a Codex CLI for its models, quota, tooling, or existing threads.
- Copying context between a terminal and DSH is expensive, and state ends up in two places.
- A one-shot CLI call cannot be followed up, looked up, or stopped from the DSH conversation. Collaboration becomes "send a command, then carry the result back by hand".

### What the Standby family does

- Treat a local coding agent as an external backend of DSH, carried by a native resumable child conversation.
- DSH owns the conversation, context, permissions, visibility, and interface. The CLI executes the task and persists its own session record.
- One product, multiple backends: Codex and Antigravity share the interaction contract, while an adapter absorbs backend differences. Users do not need to learn two workflows.

### Where this plugin fits

- Good for work where the discussion lives in DSH and execution belongs to Codex, especially when review, follow-up, and resumption span several rounds.
- Good for bringing existing Codex threads for code changes, tool use, and long tasks into DSH's call tree and permission boundary.
- Not for one-off shell commands, or machines without a usable Codex login.

## Shared family behaviour

The following behaviour is defined by the DSH Standby family. Codex and Antigravity share the entry point, cards, queue, and settings structure; this plugin only substitutes the backend protocol and backend-specific options.

### 1. Delegate from the `@` menu

Type `@` in the main conversation. The menu lists one item per available provider above "Files and folders". Selecting **Codex standby** only writes a draft; the task runs after you send it. The message begins with the fixed prefix `[Delegate to Codex Standby]`, followed by your task. The native child inherits completed conversation turns, and the parent agent additionally passes this round's goal, constraints, references, and paths.

![Codex standby entry in the main @ menu](https://raw.githubusercontent.com/americano-h/dsh-codex-standby/main/docs/screenshots/codex/01-delegate-menu.png)

### 2. A native, resumable child conversation

The child uses DSH's native card, sidebar, and status bar. One child is bound to one Codex thread: the first run creates the thread, and later rounds resume it. Refreshing the page, restarting DSH, or returning the next day still resumes the same thread. A resumable card shows "Completed · Resumable" in its footer.

![Completed Codex standby child conversation](https://raw.githubusercontent.com/americano-h/dsh-codex-standby/main/docs/screenshots/codex/02-child-result.png)

### 3. One automatic report to the parent

When a parent-initiated round finishes, the result returns to the parent conversation once, with no "receive" or "hand off" click. The report is usually kept to about 1–2k tokens and retains the conclusion, changes, file locations, verification, and open issues. Long output stays in the child for on-demand reading.

![Automatic report from Codex standby in the parent conversation](https://raw.githubusercontent.com/americano-h/dsh-codex-standby/main/docs/screenshots/codex/03-parent-report.png)

### 4. Follow up in the child, locally

A follow-up typed in the child resumes the same Codex thread. The answer, file locations, and errors stay in the child; they do not notify, wake, or silently write to the parent. While the child is busy, input uses the native queue. Stopping affects only the current round; completed work and the queue remain for you to continue or withdraw.

### 5. Read-only lookup from the parent with `@`

Type `@` in the parent and select an existing child from the top of the "Conversations" group. You may add a lookup scope before sending. The parent then reads the child's existing answers and evidence without starting the CLI or adding a Codex round. The result enters the parent context only at that point.

![Read-only lookup of a Codex standby child from the parent](https://raw.githubusercontent.com/americano-h/dsh-codex-standby/main/docs/screenshots/codex/04-mention-lookup.png)

### 6. Native interaction: cards, sidebar, queue, stop, call tree

Delegation cards, the side child conversation, input, message queue, stop, and resumption all use DSH's own controls, theme, states, and sizing. With Better Sidebar enabled, only child cards bound to this plugin show the transparent woven icon in the call tree. Node details offer "View transcript" and "Open in main window / Open in sidebar". Ordinary subagents and workflow nodes are left unchanged.

![Codex standby call tree in Better Sidebar](https://raw.githubusercontent.com/americano-h/dsh-codex-standby/main/docs/screenshots/codex/05-call-tree.png)

### 7. Permissions and workspace

The child inherits the parent's workspace and DSH permissions by default. Use the bottom-left control to select a child override or restore inheritance. An explicit read-only instruction takes priority for the current round. The parent and its child show the same command or file approval. The first valid choice takes effect, and each card shows the operation and the scope of its choices.

### 8. Models and settings

Under **Settings → Codex Standby**, manage the enable switch, model catalog, default model, default reasoning effort, default Codex approval policy, CLI executable, maximum concurrency, and automatic wake budget. A catalog entry needs a unique model ID and a display name; entries can be edited, deleted, reordered by drag, or moved with the keyboard. The child composer places permissions at bottom left and the Codex model at bottom right in both the main window and sidebar. The approval policy applies to subsequent deliveries and offers On request, Untrusted commands, and Never request approval.

Models resolve as "child override → plugin default → local CLI configuration". Choosing **Use CLI configuration** uses Codex's current default. A queued message fixes its choice when it enters the queue, so later settings changes do not affect it.

![Model catalog in Codex Standby settings](https://raw.githubusercontent.com/americano-h/dsh-codex-standby/main/docs/screenshots/codex/06-settings-models.png)

### 9. Eight interface languages

The interface follows DSH's language setting and supports Chinese, English, German, Spanish, French, Japanese, Portuguese, and Russian. Model display names and the fixed delegation prefix keep their original text. Disabling the plugin pauses new deliveries; history remains readable.

## Codex-specific behaviour

### 1. One child, one Codex thread

The plugin talks to the local Codex app-server over standard input and output. The first round calls `thread/start`; later rounds call `thread/resume` and then `turn/start`. The binding belongs to the current DSH profile, while Codex owns its own conversation history. If delivery cannot be confirmed, the thread is missing, or permissions change, the plugin says so and lets you decide whether to start a new thread with a summary. It never resends or switches directories on its own.

### 2. Model catalog and reasoning effort

- Maintain a model catalog in settings and choose one entry as the plugin default.
- Reasoning effort supports `none`, `minimal`, `low`, `medium`, `high`, and `xhigh`, or "Use CLI configuration".
- A child may override the model. Switching models within a child keeps the same Codex thread for later rounds.
- Deleting the model selected by a child falls back to the plugin default; deleting the default falls back to the CLI configuration.

### 3. Source-aware reporting

Reporting follows the first task message of the round: a parent-initiated task reports to the parent once, while a round started inside the child stays local. The parent report uses the saved result for that specific delegation. Failures distinguish denied approvals, stops, empty responses, upstream errors, and uncertain delivery. Received text, structured status, and available usage remain in the record.

### 4. Side by side with other family backends

One profile may host both Codex and Antigravity. They use separate configuration, storage, tool prefix, Remote namespace, child UUID prefix, and icon. Each has one item in the `@` menu, and the gray backend label plus call-tree icon stay distinct.

### 5. When to use it

- For long-context work, code changes, tool use, and multi-round review.
- For bringing existing Codex threads into DSH's shared delegation and lookup flow.
- Not as a stateless command runner; a terminal is simpler for that.
- Not for background work that must continue after DSH exits.

## Install

Version 0.1.3 is implemented and built locally. The two-provider interactive Web acceptance is pending. The npm and prebuilt instructions below install the previously delivered 0.1.1. Use the source option with a temporary `DSH_HOME` and the `web` profile to check this build.

### Requirements

- macOS.
- DSH `0.2.3-alpha.2` (primary baseline) or `0.2.2-rc.5` (compatible).
- A local Codex CLI, signed in:

```sh
codex --version
codex login status
```

- For source builds, the Node.js version declared in [package.json](package.json).

### Option 1: install from npm

Enter `dsh-codex-standby@0.1.1` under **Plugins → Add plugin** in DSH, or run:

```sh
dsh plugin --profile web add dsh-codex-standby@0.1.1
```

If your npm mirror has not synced yet, append `--registry=https://registry.npmjs.org`.

### Option 2: install a prebuilt bundle

Download the [prebuilt bundle](deploy/dsh-codex-standby-0.1.1.tgz), or clone the repository and use the bundle it contains. Keep the bundle at a stable path so the profile can reinstall it later.

```sh
git clone https://github.com/americano-h/dsh-codex-standby.git
cd dsh-codex-standby
dsh plugin --profile web add "$PWD/deploy/dsh-codex-standby-0.1.1.tgz"
```

For DSH Desktop, use `--profile desktop`. Open DSH Desktop once to initialize its profile, then fully quit it before running the install command. A compatible custom profile is also supported; pass the bundle's absolute path. Afterwards, start `dsh web` for the chosen profile or reopen DSH Desktop.

### Option 3: build and install from source

```sh
pnpm install --frozen-lockfile
npm run check
npm run install:profile -- web
```

`npm run check` generates the host bindings, checks types, and builds the host and client bundles. It also runs the automated suite when the local test directory is present. Pass `desktop` or another compatible profile to `install:profile`. Development builds with a `-dev` suffix use `npm run install:web` and the isolated `web` profile.

### Verify the install

1. Open **Settings → Codex Standby** and confirm the plugin is enabled. If DSH cannot find the CLI, set the absolute path to the Codex executable.
2. In the main conversation, select **@Codex standby** and send "Calculate 19 + 22 without changing any files." The parent should receive **41**.
3. Open the child, ask it to add 9, and expect **50**. Back in the parent, reference the child with `@` to look up the existing result read-only.
4. Add a model ID and display name under **Model catalog** and save. Select it as the plugin default, or in a child's model picker.

### Upgrade and uninstall

Install a newer bundle into the same profile. To uninstall:

```sh
dsh plugin --profile web remove dsh-codex-standby
```

Replace `web` with your actual profile name.

## DSH compatibility

| Item | Requirement |
| --- | --- |
| DSH | `0.2.3-alpha.2` (primary baseline, verified); `0.2.2-rc.5` (user-tested, compatible) |
| Node.js | `^24.22.3 || >=26.13.1` (source build and checks) |
| Codex CLI | Installed and signed in locally; an absolute path can be set in settings |
| Platform | macOS; verified in DSH Web, with Desktop using the same profile install path |
| Source version | `0.1.3` |
| Current prebuilt bundle | `0.1.1` |

Unlisted DSH versions are unverified. After upgrading DSH, rerun delegation, follow-up, and `@` lookup from "Verify the install" before using the plugin for real work.

## Known limitations

- The local Codex CLI must stay available and signed in. Authentication, quota, and model availability are controlled by Codex.
- The 0.1.3 dual-surface approval flow, permissions, and side-by-side provider behavior still need authenticated Web acceptance. Screenshots show earlier builds.
- Host auto-review availability comes from DSH. Users review Codex approvals. Shared Codex rule changes display their scope and stay disabled. Full access can authorize a decision scoped to the current session.
- CLI rounds do not continue after DSH exits. There is no hosted service, multi-machine sync, or takeover of Codex sessions outside DSH.
- Codex owns its thread history. Clearing local CLI data prevents old children from resuming.
- `0.2.2-rc.5` is a compatibility range, not a claim that every new interaction was re-tested there.

## Links

- [GitHub repository](https://github.com/americano-h/dsh-codex-standby)
- [Issue tracker](https://github.com/americano-h/dsh-codex-standby/issues)
- Source, build scripts, host configuration, translations, and the dependency lockfile live in the repository.
