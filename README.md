# Cindy Official Plugins

<p align="center">
  <strong>English</strong> · <a href="README.zh-CN.md">简体中文</a>
</p>

<p align="center">
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-Apache--2.0-blue.svg" alt="License" /></a>
  <a href="https://github.com/makecindy/cindy-official-plugins/actions/workflows/pr-verify.yml"><img src="https://github.com/makecindy/cindy-official-plugins/actions/workflows/pr-verify.yml/badge.svg" alt="Verify pull request" /></a>
  <a href="https://github.com/makecindy/cindy-official-plugins/actions/workflows/publish-cindy-plugins-global.yml"><img src="https://github.com/makecindy/cindy-official-plugins/actions/workflows/publish-cindy-plugins-global.yml/badge.svg" alt="Publish (Global)" /></a>
  <a href="CONTRIBUTING.md"><img src="https://img.shields.io/badge/PRs-welcome-brightgreen.svg" alt="PRs welcome" /></a>
</p>

<p align="center">
  🌐 <a href="https://cindy.app">International</a> | <a href="https://cindy.cn">Mainland China</a>
  &nbsp;·&nbsp;
  ⬇️ <a href="https://cindy.app/#download">Download</a> | <a href="https://cindy.cn/#download">下载</a>
</p>

This is the source for every official plugin (Ghost) in the
[Cindy](https://github.com/makecindy/cindy) plugin marketplace.

- **Using Cindy?** You don't need this repository — open **Plugins** in the
  Cindy client and install any generally available plugin below with one click
  (rows marked "targeted rollout" are still being staged and not yet
  installable for everyone).
- **Want to build a plugin?** This repository accepts external contributions.
  CN package submission has been removed. Merging to `main` automatically submits
  changed packages to Global Plugin Platform; releases become visible only after
  approval. Start at
  [Submit your plugin](#submit-your-plugin).

Already-installed marketplace plugins follow their recorded source for updates.
Review approval, installation, capability authorization, and account setup are
separate facts. Automatic updates and confirmation follow the target Host's
version and installation source. Treat capability expansion and
runtime changes as production changes: declare the minimum required
capabilities in the package's `ghost.json`, and preserve Host authorization and
credential boundaries. Marketplace summaries are not a separate installation
permission gate.

## Plugins

|  | Plugin | Directory | Description |
| --- | --- | --- | --- |
| <img src="./cindy-antigravity-acp/icon.png" width="22" alt=""> | Antigravity | [`cindy-antigravity-acp`](./cindy-antigravity-acp) | Run Cindy tasks with the local agy CLI. Requires your own Google account. |
| <img src="./dsh-acp/icon.png" width="22" alt=""> | DeepSeek Harness | [`dsh-acp`](./dsh-acp) | Run Cindy tasks with the local dsh CLI. Requires your own DeepSeek API key. |
| <img src="./grok-acp/icon.png" width="22" alt=""> | Grok Harness | [`grok-acp`](./grok-acp) | Run Cindy tasks with the local official Grok CLI using your Cindy model providers and account pools. |
| <img src="./kiro-acp/assets/icon.png" width="22" alt=""> | Kiro Harness for Cindy (Unofficial) | [`kiro-acp`](./kiro-acp) | Run local Cindy tasks with Kiro CLI on macOS. Requires your own Kiro account. |
| <img src="./cindy-hooks/assets/icon.png" width="22" alt=""> | Cindy Hooks | [`cindy-hooks`](./cindy-hooks) | Asynchronously sends desktop lifecycle events to local commands on Windows, macOS and Linux for notifications, hardware and logs. Opt-in. |
| <img src="./cindy-herdr/assets/icon.png" width="22" alt=""> | Herdr Console | [`cindy-herdr`](./cindy-herdr) | Console for local Herdr and tmux: inspect agent state, read panes, send input, and turn blocked/done events into Cindy notifications and automations; tmux works even without Herdr installed. For local terminals — use herdr-bridge to manage remote SSH machines and workspaces; opt-in |
| <img src="./cindy-art/assets/icon.png" width="22" alt=""> | Art | [`cindy-art`](./cindy-art) | Image / short-video generation, with edits and restyling based on previously generated images |
| <img src="./opendesign-trial/assets/icon.png" width="22" alt=""> | OpenDesign | [`opendesign-trial`](./opendesign-trial) | Session-owned HTML design previews, element annotations and manual editing using Cindy’s conversation model |
| <img src="./cindy-github/assets/icon.png" width="22" alt=""> | GitHub | [`cindy-github`](./cindy-github) | Full GitHub workflow: issues / PRs / code review / Actions / releases |
| <img src="./cindy-gitlab/assets/icon.png" width="22" alt=""> | GitLab | [`cindy-gitlab`](./cindy-gitlab) | GitLab (gitlab.com and self-hosted) issues / MRs / repository operations |
| <img src="./gitea/assets/icon.png" width="22" alt=""> | Gitea | [`gitea`](./gitea) | Self-hosted Gitea repos, files, issues, PRs, Actions runs and logs, releases; writes ask for confirmation; opt-in, needs your own instance and token |
| <img src="./cindy-mermaid/assets/icon.jpg" width="22" alt=""> | Mermaid | [`cindy-mermaid`](./cindy-mermaid) | Mermaid diagram source normalization and common syntax fixes |
| <img src="./cindy-ping/assets/icon.png" width="22" alt=""> | Cindy Ping | [`cindy-ping`](./cindy-ping) | Configurable desktop emote wheel and project, conversation or companion delivery; macOS 14+; manual install |
| <img src="./cindy-notion/assets/icon.png" width="22" alt=""> | Notion | [`cindy-notion`](./cindy-notion) | Read/write Notion pages, databases, and knowledge bases |
| <img src="./cindy-figma/assets/icon.png" width="22" alt=""> | Figma | [`cindy-figma`](./cindy-figma) | Paste a Figma link to inspect designs, generate UI code from layouts/styles, export PNG/JPG/SVG/PDF assets, check components, and manage comments with confirmation; opt-in |
| <img src="./cindy-web-search/assets/icon.png" width="22" alt=""> | Web Search | [`cindy-web-search`](./cindy-web-search) | Public web search (Cindy AI by default; optional user-provided Brave / Tavily / DeepSeek key), plus reading any explicitly confirmed public HTTP(S) page with a Tavily or DeepSeek key |
| <img src="./world-bank-open-data/assets/icon.png" width="22" alt=""> | World Bank Open Data | [`world-bank-open-data`](./world-bank-open-data) | Public country, economic, social, and development indicators with no API key; staged rollout |
| <img src="./google-gmail/assets/icon.png" width="22" alt=""> | Gmail | [`google-gmail`](./google-gmail) | Search, read, and organize Gmail, create drafts, and send messages; host-managed OAuth |
| <img src="./google-drive/assets/icon.png" width="22" alt=""> | Google Drive | [`google-drive`](./google-drive) | Search, read, download, upload, move, and delete Drive files |
| <img src="./google-calendar/assets/icon.png" width="22" alt=""> | Google Calendar | [`google-calendar`](./google-calendar) | View schedules and availability; create and update meetings |
| <img src="./google-sheets/assets/icon.png" width="22" alt=""> | Google Sheets | [`google-sheets`](./google-sheets) | List worksheets, read ranges, and write cells |
| <img src="./163-mail/assets/icon.png" width="22" alt=""> | 163 Mail | [`163-mail`](./163-mail) | Search, read, organize, compose, and send 163 Mail via IMAP/SMTP |
| <img src="./icloud-mail/assets/icon.png" width="22" alt=""> | iCloud Mail | [`icloud-mail`](./icloud-mail) | Cindy stores the app-specific password securely; manage iCloud Mail via IMAP/SMTP on demand |
| <img src="./outlook-mail/assets/icon.png" width="22" alt=""> | Outlook Mail | [`outlook-mail`](./outlook-mail) | Microsoft mail via Host-managed OAuth and Microsoft Graph; search/read/draft/send/organize; proposed, no automatic provisioning |
| <img src="./qq-mail/assets/icon.png" width="22" alt=""> | QQ Mail | [`qq-mail`](./qq-mail) | Cindy stores the authorization code securely; search, read, organize, and send via IMAP/SMTP on demand |
| <img src="./yahoo-mail/assets/icon.png" width="22" alt=""> | Yahoo Mail | [`yahoo-mail`](./yahoo-mail) | Cindy stores the app password securely; manage and send Yahoo Mail via IMAP/SMTP on demand |
| <img src="./taptap-maker/assets/icon.png" width="22" alt=""> | TapTap Maker | [`taptap-maker`](./taptap-maker) | Account connection, project sync, builds, and official news tools |
| <img src="./miaoquxiang-webxr/assets/icon.png" width="22" alt=""> | Miaoquxiang WebXR Studio | [`miaoquxiang-webxr`](./miaoquxiang-webxr) | Create WebXR lessons and interactive scenes for VR and AR devices. Preview in Cindy or open an HTTPS-hosted project in a compatible browser on Quest, PICO, and other devices. Opt-in. |
| <img src="./cindy-simulator/assets/icon.png" width="22" alt=""> | Device Simulator | [`cindy-simulator`](./cindy-simulator) | Cindy's official Device Simulator (built on open-source Baguette) with a private device set and live sidebar control; replaces the retired embedded simulator; marketplace install |
| <img src="./ios-simulator/assets/icon.png" width="22" alt=""> | iOS Simulator | [`ios-simulator`](./ios-simulator) | Host-owned embedded workflow; Host-authorized fallback hands off the exact task and device to a named external workflow; staged rollout |
| <img src="./slack/assets/icon.png" width="22" alt=""> | Slack | [`slack`](./slack) | Independently connect one or more Slack workspaces across computers (open Slack links, search messages/files, read channels/DMs/threads, view images, download/upload files, post messages, and react) without affecting Slack IM bot binding; opt-in |
| <img src="./x-manager/assets/icon.png" width="22" alt=""> | X Manager | [`x-manager`](./x-manager) | Search X (Twitter) and post to it — xAI x_search with Grok-subscription / API-key fallback, posting via the official X API v2; currently in a targeted rollout |
| <img src="./ntfy/assets/icon.png" width="22" alt=""> | ntfy | [`ntfy`](./ntfy) | Push notifications to your phone or desktop through your own ntfy server; the access token is stored by Cindy and sent only to that server; opt-in |
| <img src="./decision-gate/assets/icon.png" width="22" alt=""> | Decision Gate | [`decision-gate`](./decision-gate) | Decides by your rules: picks a model when a new task starts and judges before an automation or routine runs whether it needs to |
| <img src="./agentcompass/assets/icon.png" width="22" alt=""> | AgentCompass | [`agentcompass`](./agentcompass) | Hands independent work to the model that fits it: a model profiles the task through Cindy's quick-text channel (a Cindy account is required), the built-in AgentCompass engine picks harness, model and effort from the models this Cindy can run (capability fit only: no quota economy and no fast mode), starts an ordinary Cindy task with `bypassPermissions` (Claude) / `full-access` (Codex, Pi) in the parent project directory, and collects its exact result; opt-in |
| <img src="./wecom/assets/icon.png" width="22" alt=""> | WeCom | [`wecom`](./wecom) | Connect a WeCom smart bot for contacts, messages, docs, sheets, smartsheets, calendar, meetings, to-dos, mail, Drive, URL direct reading, help invitations, and on-demand event-driven task follow-up with conflict detection; opt-in |
| <img src="./dingtalk/assets/icon.png" width="22" alt=""> | DingTalk | [`dingtalk`](./dingtalk) | Use DingTalk's official MCP as yourself for messages, docs, sheets, AI tables, calendar, to-dos, approvals, reports, mail, Drive, AI minutes and contacts, with organization / official / own-app authorization, CLI access guidance, help invitations and event-subscription task follow-up; opt-in |
| — | Evaluation Lab | [`eval-lab`](./eval-lab) | Run real-project model evaluations with isolated Orca Workers and independent Python graders (supports built-in models and local ACP plugin engines), author private questions from selected task excerpts with 3-way calibration, and export sanitized standalone HTML results; opt-in |
| <img src="./model-probe/assets/icon.jpg" width="22" alt=""> | Model Probe | [`model-probe`](./model-probe) | Test models individually or in a confirmed batch from the bottom status bar. Each check sends a short message in an isolated hidden task and may use quota. Opt-in. |
| <img src="./amap/assets/icon.png" width="22" alt=""> | Amap | [`amap`](./amap) | Search places and nearby POIs in China, compare multi-mode routes, pick fair meetup venues, and check live/forecast weather. Opt-in; requires an Amap Web Service key. |
| <img src="./harken-studio/assets/icon.png" width="22" alt=""> | Harken Studio | [`harken-studio`](./harken-studio) | Official Harken Studio plugin for working on audio projects through chat and the right-hand workbench in Cindy on Windows x64; opt-in |
| <img src="./cindy-secret-shield/assets/icon.png" width="22" alt=""> | Secret Shield | [`cindy-secret-shield`](./cindy-secret-shield) | Masks passwords, API keys, and tokens with deterministic in-memory placeholders before model requests leave your machine, and restores them locally during tool execution; opt-in |

GitHub's default-off [optional CI recovery](docs/github-ci-retry.md) can recover
confirmed transient failures when a contributor cannot rerun Actions.

Missing a plugin you want? [Propose it](#submit-your-plugin) — or build it
yourself and submit it here.

## Submit your plugin

The full path from idea to marketplace:

1. **Idea** — check the table above for overlap first. Same-provider product
   families (Gmail / Drive / Calendar) and same-protocol different providers
   (163 / iCloud / QQ mail) coexist fine; duplicate generic capabilities (e.g.
   a second generic web search) do not.
2. **Check the standard** — admission criteria are defined in
   [`.greptile/rules.md`](.greptile/rules.md#4-新插件准入与查重). A plugin
   that fits needs no prior approval; the
   [proposal issue](https://github.com/makecindy/cindy-official-plugins/issues/new?template=new_plugin_proposal.yml)
   is optional. Repository-level `provisioning.json` / `audience` default
   distribution has been **retired** — approved plugins are listed on the
   marketplace for opt-in install by default; if default distribution is
   needed, please open a separate
   [issue](https://github.com/makecindy/cindy-official-plugins/issues/new).
   `author` must be the real author.
3. **Build** — follow the [harness-independent quick path](#harness-independent-quick-path)
   with any coding Agent or development environment. No Cindy-specific authoring
   tool is required.
4. **Open a PR** — title `feat(<directory>): …`; set initial
   `ghost.json.version` (for updates to existing plugins, manual patch bumps
   are optional — packaging auto-increments patch versions on `main`);
   complete four-language locales (`zh-CN` / `en` / `ja` / `ko`); sign off
   every commit (`git commit -s`, [DCO](./DCO)). Details in
   [`CONTRIBUTING.md`](./CONTRIBUTING.md).
5. **Review** — CI validates manifests, delivery limits, localization,
   changed-plugin tests, and dry-run packaging; automated review
   (Greptile + Codex) guards security redlines and confirmed P0/P1 defects.
   Routine updates (L1) merge directly once CI is green and automated review
   passes — manual device testing is not a merge gate.
6. **Submit and approve** — merging to `main` submits changed packages to Global
   Plugin Platform as pending releases. Only approved releases become visible to
   compatible clients; rejection leaves the previous approved release in
   service. CN submission remains removed.

## Review standards

Published plugin ID changes require a separately reviewed
[migration registration](./docs/plugin-id-migrations.md) and coordinated Server
and client rollout before the renamed package is released.

Review is tiered (full contract in [`.greptile/rules.md`](./.greptile/rules.md)
and [`AGENTS.md`](./AGENTS.md)):
- **L1 Routine updates (Fast-Lane)**: bugfixes, perf, small enhancements,
  locales/icons, tests, and traceable dependency updates on existing plugins
  (especially by listed maintainers or plugin owners in
  [`.github/plugin-owners.json`](./.github/plugin-owners.json)) merge directly
  once CI is green, Greptile approves, and Codex reports no P0/P1 defects.
- **L2 Boundary changes**: new plugins,
  new/widened permissions, credentials, autonomous hosts, or subprocesses, or
  changed third-party OAuth scopes / unready host OAuth grants require boundary
  confirmation (and platform approval for pending OAuth grants).
- **L3 Repository governance**: `.github/workflows/**`, `.greptile/**`,
  `AGENTS.md`, `.github/plugin-owners.json`, weakening `.tests/` gates, or
  renaming/deleting a published plugin require maintainer approval.

Four security & design principles:

1. **Pure sandbox by default; authorization follows the executor.** Regular
   plugins run in Cindy's isolated sandbox. Ordinary HTTPS and workdir
   operations inside an active Agent tool call reuse existing Agent
   authorization via in-flight `callId`; bundled CLIs use the existing Node
   worker. Only autonomous Host capabilities (panel, subscription, scheduler,
   long-lived process) and any bundled Node Runtime (`node` field, fixed entry,
   minimal child-process boundary) are declared directly in `ghost.json`.
2. **Clear secret ownership.** API tokens use the host's write-only `/secrets`
   channel; Node plugins use `node.secretBindings` injected transiently by the
   host — never passing through `main.js`, Agent parameters, logs, or KV.
   Approved third-party runtimes (e.g. TapTap Maker) may manage their own
   credentials without copying plaintext into Cindy KV/Secret.
3. **Tool descriptions are contracts.** Each tool's `description` in
   `ghost.json` must accurately reflect capabilities, limits, return semantics,
   and irreversible side effects (whose failure paths must distinguish
   `not_executed / executed / unknown` without suggesting blind retries on
   `unknown`).
4. **Error messages speak human.** User-facing errors should be actionable
   (e.g. 401 → where to configure the token), not raw stack traces.

### Quick checklist before opening a PR

- [ ] No hardcoded secrets; credentials only via `/secrets` or `node.secretBindings`
- [ ] Autonomous network hosts, `node` entry, and child-process bounds are minimal
- [ ] Irreversible side-effect failures distinguish `not_executed / executed / unknown`
- [ ] Four-language locales pass `node --test .tests/localization.test.mjs`
- [ ] `ghost.json.version` not downgraded (manual patch bump optional); `THIRD-PARTY-LICENSES.txt` updated if applicable
- [ ] Changed OAuth scopes or unready Cindy host grants disclosed if applicable
- [ ] Every commit signed off (`git commit -s`)

The complete machine-and-human review contract lives in
[`.greptile/rules.md`](./.greptile/rules.md).

## Repository layout

Each subdirectory is the complete source of one plugin ("consciousness pack"):

```
cindy-github/
├── ghost.json      # Identity card: plugin id, description, tool declarations, network & secret declarations
├── main.js         # Entry point: plugin logic running in the sandbox
├── settings.html   # (optional) Settings page, e.g. for pasting an API token
├── settings.js
└── assets/         # (optional) Static assets such as icons
cindy-art/
├── ghost.json
├── main.js
└── settings.html   # Art-owned image/video model settings
```

> **Note on default distribution (`provisioning.json` / `audience`):**
> The repository-level `provisioning.json` (`audience`) mechanism for built-in
> default installation has been **retired**. Plugins merged to this repository
> no longer maintain a `provisioning.json` entry and are published as opt-in
> marketplace installs by default. If a plugin needs default distribution,
> please open a separate [issue](https://github.com/makecindy/cindy-official-plugins/issues/new).

The `.tests/` directory holds plugin behavior tests; `*.test.mjs` files run on
Node's built-in test runner (`node --test .tests/<file>.test.mjs`) and back both
the PR verification workflow and the publish gates. See
[`CONTRIBUTING.md`](./CONTRIBUTING.md) for the verification workflow.

Official plugins are wired into host-driven `zh-CN / en / ja / ko` locale
resources; see [`docs/localization.md`](./docs/localization.md) for
language selection and the English-fallback contract. The shared resources cover
the catalog layer; self-rendered settings pages are being migrated independently
to the same host-driven locale contract, while runtime error copy is still
primarily Chinese-only.

## Automated submission and review

The withdrawn personal Antigravity ID (`agy-acp`) is excluded from all Global submissions.

The Chrome extension has a separate [automatic store publishing workflow](./docs/chrome-webstore-publishing.md):
merge a higher extension version to `main` to submit it for Google review and publish after approval.

**Global package publishing is enabled; CN publishing remains removed.** The
[`Global workflow`](./.github/workflows/publish-cindy-plugins-global.yml)
submits eligible plugins for review when their packaged files change on `main`.
Root files such as `NOTICE` never trigger a submission or version bump on their
own. Frozen and withdrawn plugins remain excluded. At five or more candidates,
CI asks maintainers to check the list. A reply is optional.

Automatic submission skips pushes with no valid comparison base or changes to
every eligible plugin. To intentionally submit all eligible plugins, run the
workflow manually on `main` with `publish_all` checked (off by default).
PR test packages stay separate. Resuming after a pause does not trigger a backfill.
Publishing uses GitHub Actions OIDC (audience `cindy-plugin`) and the protected
Plugin Platform endpoint; it must not bypass review by calling Plugin Server
directly. Platform creates pending releases for review.

After approval, compatible clients receive that release; clients below its
`minCindyVersion` continue to receive the newest older compatible release, when
one exists. Desktop trusts this Server projection and does not add a second
version-confirmation step.

When changing plugin content, do not lower `ghost.json.version` below `main`.
Manual patch bumps are optional for routine updates — `.github/scripts/package-plugin.sh`
auto-computes a strictly increasing `major.minor.patch` SemVer on `main` when
`ghost.json.version` is unchanged; bump manually only for explicit minor/major
releases.

## Local development

The repository's source, validation, and publishing contract is defined by
the guidance below and in
[`CONTRIBUTING.md`](./CONTRIBUTING.md), the pinned Cindy Manifest validator under
`.tests/contracts/`, and the repository packaging checks. It is independent of
the Agent or harness used to edit files. Cindy's Forge tools are optional
shortcuts, not part of the plugin format and not a prerequisite for development.

Host API parameters, capability declarations, and runtime limits follow the
target Cindy version's bundled authoring reference. Start with the
[version and capability map](docs/plugin-authoring.md#target-host-reference-and-capability-map)
before choosing an API; the repository validator alone cannot prove runtime support.

For existing-plugin maintenance, v2/v3 field mappings, and concrete HTTPS,
file, and Node/CLI calls, use the
[authoring and migration reference](./docs/plugin-authoring.md). An Agent can
derive the required adaptations from this reference and the existing code;
authors do not need to perform a separate migration checklist.
Unknown capability declarations must not block plugin development or publication.
Acceptance does not grant runtime permissions. Even with `minCindyVersion`, users
may directly install on unsupported clients; plugins must handle missing APIs
with a supported fallback or an upgrade prompt. See the reference's capability
compatibility section.

New plugins use `schemaVersion: 3` and declare capabilities directly through
fields such as `tools`, `network`, `node`, or `notify: true`; v3 must not contain
`slots`. Every v3 package declares its own `minCindyVersion`: use the first
published Cindy version (stable or Beta) that supports every Host capability and manifest field
the concrete plugin actually depends on. Manifest v3 itself does not impose a
repository-wide Cindy version floor. Existing v2 manifests stay untouched until
that plugin's packaged content actually changes. The PR that changes it must
migrate the manifest to v3—there is no repository-wide bulk migration or
release solely for the schema change.

Direct fields describe plugin contributions and **autonomous** Host use. They are
not a pre-registration list for a specific command, host, or path. Whether the
plugin tool runs is decided by the current `ghost_call` and existing Agent
authorization; ordinary HTTPS and workdir operations pass the Host-issued
`callId` to `cindy.fetch` or `cindy.fs`. Bundled code and CLIs continue to use the
existing Node worker and always require a top-level `node` declaration.
Managed credentials and any use outside that in-flight call
still require the corresponding explicit declaration.

### Harness-independent quick path

Paste this into any coding Agent or harness that can edit files and run commands:

```text
Using this repository's publishing requirements and the target Host's authoring
reference, build a Cindy plugin for
[what it should do]. Read AGENTS.md and docs/plugin-authoring.md, infer the
necessary declarations and runtime interfaces from the task, verify required Host
APIs against the target Cindy version, and clarify only
product choices or verification gaps that the repository cannot establish. Create a new
Manifest-v3 plugin directory without copying an existing v2 ghost.json. Validate
its manifest with the repository validator, package the directory contents as a
.cindy ZIP archive, and report the artifact path. Do not install it unless I
explicitly ask you to.
```

Create a new directory with this minimum layout:

```text
my-plugin/
├── ghost.json
├── main.js
└── assets/
    └── icon.png
```

Do **not** copy an existing official plugin's `ghost.json`: the repository
intentionally retains legacy v2 manifests until those plugins change. Existing
source may be consulted only for implementation patterns.

Start `ghost.json` from this minimal runnable Manifest-v3 shape:

The `1.2.3` below is only an example. Replace it with the first published Cindy (stable or Beta)
version that supports the concrete plugin you are building.

```json
{
  "schemaVersion": 3,
  "minCindyVersion": "1.2.3",
  "id": "my-plugin",
  "name": "My Plugin",
  "description": "A one-sentence description for people.",
  "whenToUse": "Use this when the user needs the plugin's capability.",
  "version": "1.0.0",
  "kind": "chip",
  "entry": "main.js",
  "icon": "assets/icon.png",
  "tools": [
    {
      "name": "hello",
      "description": "Return a greeting to verify that the plugin works.",
      "parameters": { "type": "object", "properties": {} }
    }
  ]
}
```

Use a user-supplied image or generate one only with the user's consent; do not
create or retain a solid-color placeholder. Place a real PNG at `assets/icon.png`.
If no icon is ready, remove both the
`icon` field and the unused `assets/` entry; never package a path declared by
the Manifest without its file.

Implement the declared tool in `main.js` using the Host message contract:

```js
cindy.onHostMessage(async function (message) {
  if (message.type !== 'tool-call' || message.tool !== 'hello') return;

  await cindy.send({
    type: 'tool-result',
    callId: message.callId,
    ok: true,
    result: { message: 'The plugin is working.' }
  });
});
```

The `callId` belongs to that one in-flight tool call. Return exactly one
`tool-result` with the same `callId`. Ordinary HTTPS and workdir file operations
also carry this Host-issued `callId` through `cindy.fetch` and `cindy.fs`; they
use Cindy's existing runtime authorization instead of pre-registering a command,
host, or path in the Manifest. Declare a direct top-level capability only for a
plugin contribution or autonomous Host use outside that in-flight call. Bundled
Node workers and managed credentials still need their own declarations inside
the call. For new image/video generation, follow the
[media flow](docs/plugin-authoring.md#media-generation-and-task-coordination).

Validate the Manifest from the repository root:

```bash
node scripts/validate-plugin-manifest.mjs ./my-plugin
```

A `.cindy` file is a ZIP archive whose root contains `ghost.json`, `main.js`,
and the declared resources—do not wrap them in an extra `my-plugin/` directory.
For local development, use Forge below or a reviewed explicit file list. After
source submission, PR CI provides downloadable verification packages; reproducing
the repository build locally is optional:

Small binaries (up to 10 MiB combined per plugin, across all platforms) may stay in Git under the existing
license/review/package-size rules. To keep larger prebuilt dependencies out of
Git, opt into the declarative
[build-time dependency mechanism](docs/binary-dependencies.md). It collects all
platforms into the same package. Python 3.11+ is a collector build-environment
requirement only when reproducing that step locally, not a prerequisite for
plugin development. Legacy plugins keep the original toolchain; there is no
client-side dependency download.

```bash
.github/scripts/package-plugin.sh my-plugin /tmp/my-plugin-1.0.0.cindy
unzip -Z1 /tmp/my-plugin-1.0.0.cindy
```

The script uses `git archive` for the plugin directory, adds the fixed repository
legal files, collects declared binary dependencies when present, and validates
the result. It intentionally excludes uncommitted and
untracked files from the plugin directory. Never
recursively ZIP a plugin working directory: local `.env`, `.npmrc`, private keys,
or other credentials may be included. If a harness packages an uncommitted
working copy, it must select an explicit reviewed file list. Before installation
or sharing, inspect the archive listing for the expected files, no outer plugin
directory, and no credentials.

The user can import that file through Cindy's local plugin entry. If the chosen
harness exposes Cindy Forge tools, `ghost_forge_scaffold` can create the same v3
baseline, `ghost_forge_pack` can validate and package it, and
`ghost_forge_install` can install it after an explicit user request. These are
optional accelerators; the source and `.cindy` format are identical. Forge does
not interpret dependency declarations; prepare the output files locally first.
An older scaffold may include a placeholder icon; replace it or omit `icon`
instead of submitting the placeholder. Packaging does not publish: official
repository plugins use the PR flow above. Client community submissions and
`intent: 'publish'` organization publishing are separate destinations.
See the [dependency guide](docs/binary-dependencies.md) for migration steps,
complete declaration examples and downloading PR verification packages.

Before submitting to this official repository, add locale files for `zh-CN`,
`en`, `ja` and `ko`, covering plugin text and tool descriptions. Follow
[`CONTRIBUTING.md`](./CONTRIBUTING.md). You can open a PR
to obtain a test package from CI; automated tests and CI packaging are the merge
gates, while manual Cindy client testing is recommended for brand-new plugins or
major host-capability integrations rather than a hard merge gate.

`taptap-maker/vendor/taptap-maker/` ships the official `@taptap/maker@0.0.48`
with the plugin. When upgrading, replace the published npm package content
wholesale and bump the plugin version accordingly. Preserve these reviewed Cindy
compatibility patches until the official package includes equivalent fixes:

- `normalizeRemoteProxyExecutionState` accepts `executed`, preserving confirmed
  execution through the new state aggregator too (original patch: `ff54f59`); conflicting states become `unknown`.
- The BLACKLISTED `tools/call` rejection includes `structuredContent` with
  `success: false`, its message, and `execution_state: "not_executed"`, so Cindy's
  error sanitizer retains the execution state.
- The BLACKLISTED `tools/list` response retains the restricted tool list and adds
  `_meta.maker_access` with the original code and message. Cindy returns the account
  restriction and `not_executed` before dispatch rather than a generic missing-tool error.
- `user-skills pull` rejects existing symlinks in all project/client skill roots before any write.
- `tools/list`, `resources/read`, and `tools/call` check account access per request
  instead of using a startup-only `accessStatePromise`; PAT changes take effect
  without waiting for the old Runtime process to expire. This adds an authentication
  check to each of these requests; it does not change the upstream access policy.
- MAC-expiry recovery retries only explicitly `not_executed` requests, once;
  executed, unknown and unstated results are not replayed.
- Cindy console identity includes its distribution and entry path, preventing
  reuse of a same-version standalone or different plugin Runtime.
- In Cindy distribution, the console hides model settings, rejects custom API
  configuration and uses Server API recognition only; unavailable service reports an error without provider fallback.

- Preserve unknown cloud Git commit outcomes when verification fails, suppress
  blind retry guidance, recognize both cloud-blocking messages, and distinguish
  completed cloud commits from unfinished local steps.
- Keep uncertain canvas requests protected from automatic resubmission; waiting
  limits pause the 015 workflow, whose stop control also covers preparation and
  recovery waits without cancelling submitted remote tasks.

Apart from these patches and the retained `LICENSE`, vendor files must match the
official npm package. Recheck the patch list and regression tests on every upgrade;
do not add unrelated manual bundle edits.

Historical failures, superseded fixes and upgrade checks are recorded in the
[Maker maintenance checklist](./docs/taptap-maker-maintenance.md).

Plugin 2.1.25 raises the request window for all dynamic Maker tools, tool discovery
and long-running account operations from 60 to 120 seconds. Existing progress-based
renewal and the 15-minute total ceiling remain unchanged; no periodic heartbeat is
added. Requests without progress can still time out after 120 seconds, so this is
not an unlimited wait or a guarantee that large generation requests will finish.

Plugin 2.1.17 adds `maker_validate` for local Lua checks/screenshots through the
trusted current workspace and bundled Runtime. Cindy's Manual supplies the workflow
without requiring a project Skill. It does not install Runtime, submit or build;
original reports and Skill-maintenance warnings remain separate from game PASS.

Plugin 2.1.19 also checks that validation evidence is ignored and untracked in Git,
rejects incompatible mode arguments, removes structured Runtime paths from responses,
and returns bounded summaries for large reports with links to the full evidence.

## Community

Read [`CONTRIBUTING.md`](./CONTRIBUTING.md) before opening a PR — it covers
the PR title convention, versioning (auto-incremented patches on `main` without
manual PR bumps), the localization check, how to rebuild the bundled Node
Workers, and the [DCO](./DCO) sign-off required on every commit (`git commit -s`).

Participation is governed by
[`CODE_OF_CONDUCT.md`](./CODE_OF_CONDUCT.md). For usage questions and what
to include in an issue, see [`SUPPORT.md`](./SUPPORT.md).

Please do not disclose security vulnerabilities in public issues — see
[SECURITY.md](./SECURITY.md) for the reporting channel.

## License

The code in this repository is open-sourced under the
[Apache License 2.0](./LICENSE).

Copyright 2026 心动网络股份有限公司 (X.D. Network Inc.) — see
[`NOTICE`](./NOTICE).

Third-party open-source components contained in bundled artifacts are
attributed in the corresponding plugin directories:

- `qq-mail/THIRD-PARTY-LICENSES.txt` — full license texts of the dependencies
  embedded in `node/worker.cjs`
- `163-mail/THIRD-PARTY-LICENSES.txt` — same, for the 163 Mail plugin
- `icloud-mail/THIRD-PARTY-LICENSES.txt` — same, for the iCloud Mail plugin
- `yahoo-mail/THIRD-PARTY-LICENSES.txt` — same, for the Yahoo Mail plugin
- `taptap-maker/vendor/taptap-maker/LICENSE` — vendored `@taptap/maker` (MIT)

Apache-2.0 grants no trademark rights. These plugins are unofficial integrations
with the services they connect to; third-party names and logos belong to their
owners — see [`TRADEMARKS.md`](./TRADEMARKS.md).
