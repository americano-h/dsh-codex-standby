# dsh-codex-standby

English | [中文](README.zh.md)

A Codex standby inside DeepSeek Harness Desktop: delegate a task, keep the same identity and persistent Codex thread, then ask follow-ups through the parent model or the panel. The panel provides progress, queue controls, human approvals and saved results.

“Standby” means that identity and conversation survive idle process release. It does not mean a permanent process or continued execution after Desktop quits.

## Status

**Development build, acceptance pending.** M1 implementation is in progress. This is not a released product; the setup below is for development validation.

| Item | Status |
| --- | --- |
| Requirements and specification | v0.3 baseline: [PRD](prd_v0.3.md), [spec](spec.md) (Chinese) |
| Compatibility gates | Ten minimum G0 interface gates evidenced in the [compatibility record](compatibility/host-0.2.0-rc.2.md) |
| Automated checks | Strict type checks and 147/147 tests passing; managed production build exited 0 |
| Product acceptance | A01–A18 incomplete; per-scenario status and the Web/Desktop evidence boundary are tracked in the [development log](log.md) |

The current validation environment is an isolated `dsh web` profile (`standby-dev`, port `19388`). The 2026-10-11 Desktop startup conflict was repaired: user configuration and installed plugins were restored, while acceptance helpers and the production standby root remain unmounted there. These are recovery observations, not plugin UI verification; earlier Desktop acceptance records remain historical evidence. See the [development log](log.md) and the [incident, recovery and isolation record](compatibility/host-0.2.0-rc.2.md#desktop-incident-and-web-isolation).

The target host is Desktop `0.2.0-rc.2` (`dsh-v0.2.0-rc.2`); Codex is pinned to `@openai/codex@0.153.4`. macOS is the first acceptance platform. Windows ACL and platform acceptance remain pending.

## Development build and setup

Use the existing application's official `dsh` launcher with a separate development Web profile. Build with its managed Node runtime and corresponding pnpm invocation. Do not modify the application installation or `app.asar`. The commands below use `pnpm` as shorthand; in a GUI environment invoke the actual managed Node executable and pnpm script by absolute path rather than assuming a shell `PATH`.

From this package directory:

```sh
pnpm install --frozen-lockfile
pnpm generate
pnpm typecheck
pnpm test
pnpm build
```

`pnpm check` runs generation, type checking, tests and build in order. Generation reads official Typert metadata from a fixed tag/SHA and writes generated artifacts; do not hand-edit generated files. A successful build establishes artifacts, not Desktop product acceptance.

Make the built package resolvable from the actual profile. The tagged CLI supports forwarding pnpm verbs into a profile; from a shell with the corresponding `dsh` and pnpm available, a local development dependency can be installed with:

```sh
dsh plugin --profile <actual-profile-name> add /absolute/path/to/dsh-codex-standby
```

Use a dedicated development profile such as `standby-dev`; do not install acceptance helpers into the daily Desktop profile. A different profile name alone does not isolate DSH sessions or JSON storage on this host version. Before launching tests, apply a final overlay that gives sessions, JSON storage and attachments separate roots, and verify the effective configuration after global patches. Profile plugin data must also remain separate. Instructions, credentials and native Codex authentication/history remain shared under the existing home; do not claim complete process or account isolation. Web results must be labelled as Web evidence and cannot retroactively satisfy Desktop-specific acceptance.

This package currently declares a client plugin but no bundle patch, so installing the dependency alone does not enable the root plugin. The Plugins page's bundle installer expects a bundle; use the profile dependency plus explicit configuration below for this development package. CLI forwarding and bundle detection are documented in the [tagged CLI reference](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.0-rc.2/apps/cli/reference/README.md#plugin-management).

Back up the actual profile's patch before editing. Add this insertion to that profile's `cordis.patch.yml`:

```yaml
- insert:
    - id: codex-standby
      name: dsh-codex-standby
      config: {}
```

This root row owns persistence, execution and the `codexStandby` Remote facade. The package's `dsh.client` declaration and public `./client` loader let the host load the panel; do not insert a browser module as a host row. Open **Codex standby** in the panel list and select the parent session whose standbys you want to manage.

Grant model access separately. Append this child row to the intended Agent Preset's existing `config.plugins` list:

```yaml
- id: tools-codex-standby
  name: dsh-codex-standby/tools
  config:
    toolPrefix: codex_standby_
```

Keep the preset's existing children and other configuration. A patch replacing a row's `config` replaces the entire value, so first inspect and copy the complete current preset configuration, then add the child. The root row belongs outside the preset; the tools consumer belongs inside it. `toolPrefix` must match `^[A-Za-z_][A-Za-z0-9_]*$` and avoid names already visible in that scope. Updated preset definitions apply to newly created Agents; existing Agents retain their composition. See the tagged [preset guide](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.0-rc.2/packages/preset/agent-preset/README.md), [registry guide](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.0-rc.2/packages/preset/agent-preset-registry/README.md) and [profile boot guide](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.0-rc.2/packages/boot/app-boot/README.md).

With enabled configuration HMR, valid patch edits reload the host composition; otherwise restart the host. Refresh the page when client loading requires it. Inspect activation errors before creating work. Normal Desktop restart and active production root loading have been observed on the pinned host. Full operation and original-thread restart recovery acceptance remain pending; earlier probe loading is recorded separately.

Codex authentication uses its native login/configuration. The default transport runs the pinned package's `bin/codex.js` with the host's `process.execPath`; it does not rely on a global `codex` command. Trusted root configuration may provide `nodeExecutable` and `codexWrapper`. A `model` setting is optional; when omitted, the native Codex model selection applies. The panel shows the confirmed actual model, or “Unknown”. Execution fixes `workspace-write`, `on-request` and `approvalsReviewer: user`; tools cannot change model, environment or sandbox.

## Enable, disable and remove

Enable the root row for the service and panel, and the preset child for model tools. Removing or disabling only the tools child changes access for new Agents; it does not stop the root service or existing work. Existing Agents retain the old preset revision until released.

To stop the plugin, set `disabled: true` on the root row (or add an id-targeted override), then let HMR settle or restart. Unloading, disabling or reloading the root stops its managed work. It preserves local records. Re-enabling restores saved state with queues paused; merely opening the panel does not resume work. Archive of the parent session also stops and freezes its standbys without blocking parent archive.

Before removing the local dependency, disable/remove the root and tools rows, stop work and save any needed data. Remove the dependency through the same profile CLI forwarding (`dsh plugin --profile <actual-profile-name> remove dsh-codex-standby`). Dependency removal and archive do not constitute history deletion. The official [Plugin Manager guide](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.0-rc.2/packages/boot/plugin-manager/README.md) explains profile toggles and HMR/restart behavior; this package's lack of a bundle declaration still applies.

## The seven model tools

The default family is below; a preset prefix replaces `codex_standby_` consistently. Standbys belong to the actual parent session and workspace. They do not appear in native `list_agents`, and native `send_message` or `interrupt_agent` does not control them.

| Tool | Inputs | Meaning |
| --- | --- | --- |
| `codex_standby_create` | `request_id`, `name`, `prompt` | Persist identity and initial message; receipt does not mean thread initialization or work completed |
| `codex_standby_send` | `request_id`, `agent_id`, `message`; optional `delivery_mode`, `resume_queue` | Persist follow-up; defaults to `queue`, with `resume_queue: false` |
| `codex_standby_list` | Optional `cursor`, `limit`, `include_archived` | List this parent session's accessible standbys |
| `codex_standby_status` | `agent_id` | Read state, queue, approvals, results and pending notices |
| `codex_standby_output` | `agent_id`; optional `turn_id`, `cursor`, `limit` | Read answer/public output; unfinished or interrupted output is marked partial |
| `codex_standby_interrupt` | `request_id`, `agent_id` | Accept a stop request and pause the queue; matching terminal evidence confirms stop |
| `codex_standby_queue` | `request_id`, `agent_id`, `action`; optional `message_id` | `pause`, `resume`, or `cancel` a message not yet submitted; cancel requires its id |

Create a standby with a task and keep the returned `agentId`. Monitor it with `status`, then read `output` when the matching turn ends. Use `send` for follow-ups on that identity. After a stop, restart or review, explicitly resume the queue with `queue` or use `resume_queue: true` on a new send when the recovery gate has been cleared. Cancelling a queued message removes it from dispatch; stopping an active turn does not erase queued follow-ups.

`queue` schedules a later turn. `steer` attempts input at the nearest step boundary of the active turn; it does not mean immediate interruption or guaranteed acceptance. Default pages contain 50 entries, maximum 200. Default input limit is 64 KiB UTF-8, with at most 100 pending messages per standby. Up to two processes run by default; approval waiting consumes capacity, and the same real working directory is serialized. Idle processes can be released after ten minutes while keeping the thread.

Reuse the same `request_id` when retrying the same write. Deduplication is scoped by profile, parent session and operation: unchanged content returns the original receipt; changed content with that id fails with `REQUEST_ID_CONFLICT`. A fresh id does not deduplicate a repeated intention. Durable acceptance, remote execution completion and your task acceptance are distinct.

## Panel, approvals and results

The panel provides creation, direct follow-up, timeline/history, partial output, stop, queue controls, rename, archive/restore and pending results. Direct messages are attributed to the human and use the same stored thread. Restoring archive keeps the queue paused; it cannot bypass a frozen/archived parent.

Command and file-change approvals appear in the panel with their scope. Choose only the offered native Codex decisions: `accept`, `acceptForSession`, `decline` or `cancel`. Concrete command/network amendments appear only when the request supplies the proposal. Session approval can grant a wider continuing permission than a single acceptance; inspect the displayed scope before choosing. Approvals use this plugin's authenticated channel and are not answered by DSH's parent tool approval policy. There is no automatic approval timer; stop the task if you do not want to answer.

A reply must still match the current thread, turn and process generation. Restart, disconnect or terminal completion can expire it; refresh to inspect state rather than clicking an old approval again. Unsupported permission/form/elicitation requests are rejected or cancelled. Full Desktop race validation remains pending.

Completed turns create durable pending result notices. **View result** opens the saved answer; **Claim result** marks the notice received. Claiming does not rerun Codex, delete output or certify task acceptance. Partial/failed answers remain labelled. Pending notices remain discoverable after panel reconnect; they do not imply that the parent model already read the answer, and automatic parent-message delivery is not promised by this development build.

## Delivery uncertainty and restart

An interrupted connection or lost side-effecting RPC acknowledgement may leave `delivery_unknown` or **Needs review**. No automatic resend occurs. Use the panel controls in this order:

1. **Inspect saved evidence** reads/reconciles the original thread and known turn without resending the message. Missing evidence can remain unresolved.
2. After review, **Acknowledge uncertainty and unlock queue** records your decision to proceed. It preserves the unknown message and audit history; it does not prove that the old action failed or completed. The queue remains paused until explicit resume.
3. **Resend as new request (may repeat effects)** creates a new request/message linked to the old unknown message. The original remains unknown. Check files and other effects first: a repeated command may duplicate already completed work. Resend also leaves the queue paused; explicitly resume when ready.

The panel asks you to mark the message reviewed before acknowledge/resend. On restart, saved lists and history are recovered, leftover queues are paused, dirty execution needs review and old pending approvals expire. Opening a panel, polling status or clicking a notice does not resume execution. Recovery uses the original thread, real cwd and Codex Home identity; missing login, thread or directory produces an actionable error while retaining the mapping. It does not silently create a replacement conversation.

## Storage, backup and recovery

Private plugin data is at `<actual-profile-dir>/plugin-data/codex-standby/`; this is a plugin-defined path derived from the actual profile. It contains the single-writer lock, per-agent `journal.jsonl` and `snapshot.json`, and recovery/migration directories. Journals are authoritative and snapshots are rebuildable caches. Data is separate from DSH session files and native Codex history; neither is rewritten by this plugin.

Close the profile host and confirm its managed processes have stopped before copying the entire plugin data directory and profile configuration to a private backup. Keep the same profile/Codex Home identity for restoration. A plugin-only backup cannot recreate a missing native Codex thread or authentication; protect those native data separately using their supported backup practices. Do not copy credentials into diagnostics or a shared repository.

Only one host may write this profile store. `STORE_LOCKED` means stop the other writer; never remove an active lock. If the owner cannot be proven exited, leave the lock intact. A torn journal tail is preserved for recovery before replay stops at the last valid record; middle corruption or an unknown schema freezes execution. Preserve the directory and error code for investigation. Do not edit journal records, remove unknown history or fabricate thread mappings to clear an error. Before any manual repair or version migration, keep a recoverable copy; downgrades encountering a newer schema must refuse writes.

Archive, claim, disable and uninstall retain history; no automatic history expiry or purge command is promised. Messages, final answers and terminal records remain stored separately from capped display output. The specification limits item display output to 1 MiB and turn display output to 20 MiB, with explicit truncation; these bounds remain subject to product acceptance. Timelines can contain private source and command output. Store backups privately. Removing the plugin's data does not remove native Codex history, workspace files or DSH sessions; treat permanent deletion as a separate deliberate operation after stopping the host and confirming the exact path.

## Relationship to the official plugin and contributing

The official `@deepseek-ai/dsh-subagent-codex` starts a fresh ephemeral thread for a single delegation and returns its final result. This plugin is designed to run alongside it, using its own persistent supervisor and panel. It registers no subagent provider or native continuation identity. Actual coexistence acceptance remains pending.

Read [AGENTS.md](AGENTS.md) before changing the project. [PRD](prd_v0.3.md) defines product scope and A01–A18/N01–N09; [spec](spec.md) defines contracts and reliability. [Compatibility evidence](compatibility/host-0.2.0-rc.2.md) records what the exact host baseline has demonstrated. Source and tests live in `src/` and `tests/`, build/generation scripts in `scripts/`, generated artifacts in `lib/`, and historical specifications in `archive/`. Development status, acceptance progress and troubleshooting are recorded in the [development log](log.md). Requirements and design changes must update the authoritative documents before implementation.
