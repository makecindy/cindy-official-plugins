<p align="right">
  <a href="plugin-authoring.zh-CN.md">简体中文</a> · <strong>English</strong>
</p>

# Plugin authoring and migration reference

Before choosing manifest fields or sketching UI, read
[Plugin Design Principles](plugin-design-principles.md) — give Cindy eyes
(read tools), ears (silent `routineEvents`), and hands (safe write tools),
rather than rebuilding standalone app UIs or pushing noisy messages directly
into user conversations.

This reference works with any coding Agent, editor, or human developer. Cindy
Forge and a particular harness are not prerequisites. See the
[README](../README.md#local-development) for the minimum layout, complete starter
Manifest, and package format, and [Contributing](../CONTRIBUTING.md) for official
publishing requirements. This document adds migration mappings and common runtime calls.

Mail plugins should reuse the [shared compose workflow](mail-compose.md) for
editable draft cards, autosave, unified sends and task continuation. Keep
provider account, MIME and transport differences in adapters.

## Target Host reference and capability map

When authoring inside Cindy, start with the built-in `cindy-plugin-creator` Skill.
`ghost_forge_guide` is a compatibility reader for that same bundled reference,
not another SDK. Outside Cindy, use this repository's quick path and the matching
Host reference; no Cindy-specific tools or client checkout are required.

The [Host Skill and reference index](https://github.com/makecindy/cindy/tree/main/apps/desktop/resources/system-skills/cindy-plugin-creator)
and its [version verification guide](https://github.com/makecindy/cindy/blob/main/apps/desktop/resources/system-skills/cindy-plugin-creator/references/plugin-source-verification.md)
are navigation links. Determine the executing computer's Cindy version and
verified release tag or build commit, then read those files at that ref. `main`,
an unmerged PR, or a development-only chapter does not prove installed support.
When source verification is unavailable, state the limit and use the target
Host's bundled guide and actual runtime results without inventing API support.

Use the matching reference index to find the capability before implementing it:

| Need | Declarations / interfaces | Host reference sections |
|---|---|---|
| Agent tools and workflows | `tools`, `manual`, bundled `skill` | §3, §3.5, §3.6, §4.16 |
| UI and interaction | `panel`, `mainView`, `taskView`, `settingsHtml`, cards, `mcpApps.ui` | §4.5, §4.8, §4.20, §4.22, §4.23, §5 |
| Models and media | model catalog / picker, `models`, `cindy`, Agent Core `media` | §4.0.3, §4.0.4, §4.6.3 |
| Host interaction | public context, `notify`, `badge`, `confirm` | §4.1, §4.9, §4.18 |
| Tasks and coordination | `agent`, `cindy.tasks`, `cindy.targets` | §4.11 |
| Events and routine triggers | `subscribe`, reply hooks, control points, `routineEvents` | §4.6 and routine-event reference |
| Files and project context | `fs`, `library`, `sessionContext`, `pick`, `preview`, `workspace` | §4.10, §4.13–§4.17 |
| Bundled code, CLI and stdio MCP | top-level `node`, declared entries and secret bindings | §4.12 |
| Browser integration | `browserExtension` | §4.24 |
| Mobile pages and desktop synchronization | `mobile`, `deviceSync` | §5.1, §4.10.2 |

This is a reading map, not a minimum-version or availability guarantee. Check
the target Host's capability results and the relevant chapter's release status;
experimental or unpublished interfaces are not a stable compatibility promise.
Repository validation and publication rules remain defined here; runtime API
parameters, return values and authorization come from the matching Host contract.

### Icons

Use a user-supplied image, or generate one only after the user's consent.
Do not draw or keep a solid-color placeholder, including one from an older
scaffold. If no icon is supplied, omit `icon` and the unused file as described
in the README; let the Host render its default symbol. Do not package that
default symbol as an image. A declared `icon` must reference a real package file.

## Capability declarations are not a client support gate

Plugin development must not wait for Cindy client capability releases. Within a
supported manifest format, unfamiliar declarations are data, not a reason to
reject publication or installation. The validator preserves unknown top-level
fields, extension fields in capability objects (mainView, panel, card, agent,
node and secret bindings, preview, skill/manual and their items, subscribe),
Cindy categories/actions, and subscription topics/hooks. Legacy v2 slot names
are not checked against a repository-specific capability allowlist.

This does not implement an API or grant permission. Known-field types, safe
package paths, format constraints, and runtime account/credential/session
authorization remain enforced. Unknown declarations stay inert until a Host
implements them; an unresolved credential reference must fail at use time,
never fall back to another credential or account.

Authors must detect unavailable APIs or handle unsupported-operation results,
disable only the affected functionality, and offer a clear upgrade prompt or
a supported fallback. Never bypass a permission denial or silently claim success.
`minCindyVersion` remains required where applicable for distribution/version
selection, but is not proof of runtime support: users may directly install a
package on an incompatible client. Test that case and keep the remaining
supported functionality usable.

## Derive changes from the task

The author describes the desired functionality. The implementing Agent reads the
existing `ghost.json`, entry code, and relevant resources, then handles format
conversion, declarations, versions, localized text, and validation. Do not hand
the field-mapping checklist back to the author or require them to paste this
reference into every task.

- New plugin: start with the README's v3 example and add only declarations and
  resources required by the functionality.
- Existing plugin: preserve its ID, entry points, tool interfaces, and existing
  capabilities. If package content changes and the manifest is v2, apply the
  table below. Do not replace an existing Manifest with a minimal example or
  migrate unrelated plugins.
- Ordinary HTTPS, workdir writes, and CLIs: use the existing interfaces below;
  do not add Slots, client allowlists, or execution APIs for particular hosts,
  paths, or commands.
- Resolve facts available in the implementation yourself. Surface only genuine
  product choices, an unconfirmed target client version, or missing real-device
  verification evidence. Never guess a minimum version or claim an unperformed check.

## Manifest v2 to v3: preserve behavior, change representation

`schemaVersion` identifies the manifest format; `minCindyVersion` identifies the
client version this particular package needs. They are not interchangeable.
Set `schemaVersion: 3`, establish the package's minimum version, apply these
mappings, and only then remove `slots`. These are equivalent representations of
existing capabilities, not a requirement to add capabilities the plugin never had.

| v2 slot / field | v3 representation | Preserve during migration |
|---|---|---|
| `tool` | `tools` | Entire tool list, parameters, and descriptions; retain the existing field |
| `card` | `card: {}` or existing `card` object | Empty object for basic rendering; retain `externalLinks` when present |
| `agent` | `agent: {}` or existing `agent` object | Empty object for basic click-triggered use; retain optional fields without adding background access |
| `panel` | `panel` | HTML path, title, position, and sizing |
| `main-view` | `mainView` | Application-level view; not interchangeable with `panel` |
| `cindy`, legacy alias `model` | `cindy` | Action declarations; rename a lone `model` field, keeping the original `cindy` when both exist |
| `subscribe` | `subscribe` | topics/hooks and associated `launch` configuration |
| `node` | `node` | entry/entries, protocol, lifecycle, `childSpawn`, and secret bindings |
| `network` | `network` | hosts, secrets, connections, and their injection boundaries |
| `preview` | `preview` | Original hosts, without broadening allowed URLs |
| `skill` | `skill` | items and bundled SKILL.md files; do not rename or replace them with Manual |
| `notify` | `notify: true` | Notifications |
| `badge` | `badge: true` | Unread badge; still requires `panel` |
| `confirm` | `confirm: true` | Plugin business confirmation, not installation authorization |
| `fs` | `fs: true` | Plugin-private data directory access |
| `library` | `library: true` | Persistent user works; do not substitute `fs` |
| `session-context` | `sessionContext: true` | Host-injected trusted session context |
| `pick` | `pick: true` | User directory picker |
| `workspace` | `workspace: true` | Workspace session entry |
| `ios-simulator` | `iosSimulator: true` | Retired Host embedded simulator; current Hosts reject new installs that declare it. Kept only for reading legacy manifests |

Boolean capabilities must be literal `true` when present; omit unused ones rather
than setting `false` or `null`. Keep independent fields such as `manual`, `setup`,
`locales`, `settingsHtml`, `showTaskPreferences`, `releaseNotes`, `command`, and `keywords`; their absence from `slots`
does not make them disposable. A format-only migration does not change tool
behavior or execution paths. Historical empty slot names without declarations
should not be filled with new permissions; inspect their actual usage. Do not
guess mappings for unfamiliar declarations or silently drop them: establish the
target Host's actual contract.

For example, migrate `slots: ["tool", "card", "node", "session-context", "pick", "preview"]`
by keeping `tools`, `node`, `preview`, and the existing `card` (or adding `{}` when
absent), then adding `sessionContext: true` and `pick: true`. Merely deleting
`slots` loses those presence-only capabilities.

The validator preserves unknown v3 top-level fields. Preservation neither grants
permission nor proves Host implementation. Business functionality built on
existing network, file, or Node interfaces does not require client-side business
registration. An invented field or method cannot create an unimplemented Host API.

## Release notes (optional, strongly recommended)

In this official repository, `ghost.json.releaseNotes` is optional in both v2
and v3, and strongly recommended for version updates. Keep the plugin's purpose
in `description` and use release notes for changes users will notice in this version.

```json
{ "releaseNotes": "Added batch processing.\nFixed result display for empty input." }
```

If you provide release notes, write one plain-text original in a single language.
Enter translations separately on the marketplace platform for each version and
language. Keep other languages and language-specific fields out of the plugin package.
Validation preserves the original
verbatim, including line breaks, without trimming or truncation. It is not an
HTML or Markdown execution surface. Omitting it or leaving it empty does not
block repository validation or publication. Existing plugins need no historical
backfill or separate version bump just to add release notes; include them with
the next actual update, following the existing package-version rules.

### Prompt for drafting release notes

```text
Draft release notes in [language] for [plugin name] [new version]. Compare this
version with [last version listed on the marketplace], using the actual changes
in the diff, tests, or release materials. If the comparison point is unknown or
an important change cannot be verified, ask for the missing information.

Describe what users can now do, what specific problem was fixed, and any
compatibility change that affects them. Put the most important change first.
If users need to take action after updating, say what to do. Combine related
changes. Omit internal refactoring, test-only changes, commit IDs, PR numbers,
and vague claims such as “optimized the experience”. Do not invent benefits.

Return only the plain-text release notes in the requested language, with one
concise change per line. Omit headings, JSON, and translations.
```

## Host default settings card

The top-level `showTaskPreferences` field is an optional boolean display setting,
not a presence-only capability. Both `true` and `false` are valid in v2 and v3.
Omitting it or setting it to `true` keeps the existing capability-based visibility
of Cindy's **Model and tasks** card. A plugin providing its own settings UI can declare:

```json
{ "showTaskPreferences": false }
```

Supporting clients hide the Host's default card on Desktop and mobile. This field
only controls visibility; task APIs, model precedence, saved defaults, permission
checks, and installation confirmation keep their existing behavior.
Plugins can still select models through the existing `tasks.models`, explicit
creation `route`, and `tasks.setModel` interfaces; check `tasks.capabilities`
before using incremental operations.

Older clients that do not recognize the field still show the original card.
Establish stable/Beta release evidence before relying on the hidden card or setting
`minCindyVersion`; do not infer a supporting version from a merged PR.

## Version and installation facts

- A `schemaVersion: 3` manifest must declare `minCindyVersion`. It governs distribution and version selection, not runtime support.
- For editor checks, use the public v3.15.0 [TypeScript declaration](https://raw.githubusercontent.com/makecindy/cindy/main/packages/plugin-protocol/author/v3.15.0/ghost.d.ts) and [JSON Schema](https://raw.githubusercontent.com/makecindy/cindy/main/packages/plugin-protocol/author/v3.15.0/ghost.schema.json). The schema checks structure only; packaging and installation also check package files, cross-field references, byte sizes, and Host approval.
- Determine `minCindyVersion` from the package's manifest format, required Host
  interfaces, and stable or Beta release evidence. Keeping the old v2 value is not
  automatically correct; merged code is not proof of release. The README's
  `1.2.3` is a placeholder, not a repository-wide client floor.
- Current official CI requires v3 for new plugins and changed package content,
  including descriptions, icons, and bundled documentation. Root `LICENSE`,
  `NOTICE`, `TRADEMARKS.md` and `TRADEMARKS.zh-CN.md` ship with each plugin's
  next release. Editing root files or only files excluded by `export-ignore`
  does not trigger automatic submission or a version bump. PR verification
  still tests changes inside the plugin directory.
- Routine official plugin updates may leave the source `ghost.json.version`
  unchanged. On `main`, the [official packaging script](../.github/scripts/package-plugin.sh)
  calculates and writes an increased patch version into the archive. Keep source
  versions at or above `main` and set an explicit version for minor or major
  releases. The Server uses the version inside the archive. The XD repository
  uses its own [version check](https://github.com/xindong/cindy-xd-plugin/blob/8b3c37ce4b7f2bbf38fc80dce56bd82152088611/.github/scripts/check-plugin-release-version.sh).
- After moving to v3, only claim support for clients that recognize v3. Server selects a
  compatible historical release using the package's minimum version, or hides
  the plugin if none exists. If the task explicitly requires new fixes for
  v2-only clients, the current repository gate does not support that path:
  explain the conflict instead of lowering metadata or changing CI yourself.
- Repository validation and publication do not grant Host permissions. Installation,
  updates, and any capability confirmation follow the target Host version and
  installation source; consult its matching guide. Development-tool packaging only
  produces an artifact, and installation needs an appropriate user request.
  Runtime Agent authorization, account connection, credential setup, and user
  directory selection remain separate steps.
- Package manifests accurately describe contributions and autonomous Host use.
  Do not introduce an installation gate treating market summaries as the actual
  package's capability ceiling. Host support, credential boundaries, and existing
  runtime authorization govern actual use.

### Install policy is not in the package

- `defaultInstall`, `installAudience`, and `visibilityAudience` are server and platform policy fields, not `ghost.json` fields. If written into a manifest they are kept as unknown extensions, but they do not trigger default installation or change visibility.
- A first release defaults to `defaultInstall=false`. Public-market default installation is configured by operators with `plugin.write`; organization plugins are configured by organization admins for members, departments, and other conditions. The package only supplies versions and capabilities and cannot decide whether it is installed by default.
- Repository-level default distribution via root `provisioning.json` (`audience`) has been **retired**. Official plugins merged to this repository are listed on the marketplace as opt-in installs by default; if a plugin needs default distribution, please open a separate [issue](https://github.com/makecindy/cindy-official-plugins/issues/new).
- First installation lists the plugin's declared permissions for user confirmation. An update asks again only when permissions grow; market updates without new permissions may install silently. Local `.cindy` packages do not auto-update. Trusted `defaultInstall` delivery does not ask the first-install confirmation.

## Runtime interfaces: choose the execution boundary first

`main.js` runs in a browser sandbox, not Node. It cannot directly
`require('node:fs')`, launch a CLI, or bypass Host networking. The code below runs
inside the plugin; the authoring Agent does not need Cindy tools of its own.

### Tool calls and completion

Host sends `{ type: 'tool-call', tool, args, callId }`. Dispatch by `tool`, use that
call's `callId`, complete operations dependent on it, then return exactly one
`tool-result`. Never persist, forge, or reuse the ID after completion, and never
reroute an operation to bypass a permission denial.

```js
cindy.onHostMessage(async function (msg) {
  if (msg.type !== 'tool-call' || msg.tool !== 'hello') return;
  await cindy.send({
    type: 'tool-result', callId: msg.callId, ok: true,
    result: { message: 'The plugin is working.' }
  });
});
```

Return failures as `{ type: 'tool-result', callId, ok: false, errorCode, message }`
with actionable text, not raw stacks, credentials, or sensitive request content.
Timeouts after sends/deletes may mean the external action already happened:
report an unknown outcome requiring verification, rather than blindly retrying
as if it were a read-only operation.

### Ordinary HTTPS

Call this helper inside the relevant `tool-call` handler and put its return value
in the final `tool-result.result`; catch failures there and send the failure reply
described above. Replace the placeholder `example.test` with
the actual business endpoint before use.

```js
async function readRemoteText(msg) {
  const response = await cindy.fetch({
    url: 'https://example.test/info', method: 'GET',
    headers: { Accept: 'text/plain' },
    as: 'text', timeoutMs: 30000, callId: msg.callId
  });
  if (!response.ok) throw new Error(response.message || 'Request incomplete; check networking or authorization.');
  // ok means the Host completed the request, not that HTTP succeeded.
  if (response.status < 200 || response.status >= 300) {
    throw new Error('The remote service rejected the request; check service status and account permissions.');
  }
  if (response.truncated) throw new Error('Response too large; narrow the query.');
  return { text: response.body };
}
```

Ordinary HTTPS during an in-flight Agent call does not need host pre-registration.
Host still enforces URL, SSRF, timeout, and redirect checks. Autonomous networking
outside the call needs `network`. Host-managed credentials, OAuth, and dynamic
connections also need declarations matching the target host; `callId` does not
authorize credential access or injection to arbitrary domains. Do not put tokens
in `headers` or chat arguments. A text request's `body` is a string, used only
with methods supporting request bodies. HTTP 4xx/5xx can return `ok: true`, so
check `status` explicitly.

### File operations

| Target | Operations | Authorization and lifetime |
|---|---|---|
| `root: 'workdir'` | Only `write` | Current `callId`, following session permission mode; no `fs: true` needed |
| `root: 'save'` | Only `write` | Host-injected `args.save_deposit.token`; no `fs: true` needed |
| `root: 'data'` | `write/read/list/delete` | Requires `fs: true`; plugin-private directory removed on uninstall |

```js
// Complete inside tool-call, before sending tool-result.
const written = await cindy.fs({
  op: 'write', root: 'workdir', path: 'output/summary.md',
  content: '# Summary\n', callId: msg.callId
});
if (!written.ok) throw new Error(written.message || 'Write incomplete; check workdir and authorization.');
// Success includes op, path, and bytes; return the actual result to the Agent.
```

`cindy.fs(options)` is shorthand for `cindy.send({ type: 'fs-request', ...options })`.
`path` is relative: absolute paths, `..`, and symlink traversal are rejected.
Content defaults to UTF-8; binary data can use `encoding: 'base64'`. Session
workdir writes are denied in plan/read-only mode; remote workspaces are not local
directories. Save tickets must exist and remain valid; never fabricate a token.
Reading/deleting workspace files is not supported by changing the workdir `op`:
use existing Agent file tools or a genuinely needed Node worker, respecting that
execution route's authorization and scope. Preserve `library` for persistent
user works rather than moving them into uninstall-deleted private `data`.

Declaring `sessionContext` can provide a trusted `args.session_context.workdir`
path. Location metadata grants no file access: check `workdir_is_local` and
`workdir_is_read_only` before passing it to a Node worker, following Host §4.13.

### Bundled Node / CLI

Bundled code, CLIs and stdio MCP always require the top-level `node` field,
including when called by the current Agent. Add this field fragment to the
existing Manifest and declare the actual tool
(for example `git_version`). `entry: 'main.js'` remains the sandbox entry;
`node.entry` refers to a different, real bundled file.

```json
{
  "node": {
    "entry": "node/worker.cjs",
    "protocol": "json-rpc-stdio",
    "lifecycle": "on-demand"
  }
}
```

This example requires Git installed and available on the worker's PATH. It runs
only `git --version` with fixed arguments, without shell interpolation or an extra
Node dependency. Missing Git is a setup failure, not success:

```js
// node/worker.cjs: stdout is newline-delimited JSON-RPC only; log to stderr.
const readline = require('node:readline');
const { execFile } = require('node:child_process');
const reply = (value) => process.stdout.write(JSON.stringify(value) + '\n');
readline.createInterface({ input: process.stdin }).on('line', (line) => {
  let request;
  try { request = JSON.parse(line); }
  catch { reply({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }); return; }
  if (!request || request.id === undefined) return;
  if (request.method !== 'cli/git-version') {
    reply({ jsonrpc: '2.0', id: request.id, error: { code: -32601, message: 'Method not found' } });
    return;
  }
  execFile('git', ['--version'], { timeout: 5000 }, (error, stdout) => {
    reply(error
      ? { jsonrpc: '2.0', id: request.id, error: { code: -32000, message: 'Git check failed; ensure Git is installed and available on PATH' } }
      : { jsonrpc: '2.0', id: request.id, result: { version: stdout.trim() } });
  });
});
```

```js
// main.js: complete tool reply; Manifest tools must include git_version.
cindy.onHostMessage(async function (msg) {
  if (msg.type !== 'tool-call' || msg.tool !== 'git_version') return;
  let result;
  try {
    result = await cindy.node.request({ method: 'cli/git-version', params: {}, timeoutMs: 10000 });
  } catch {
    result = { ok: false, message: 'No result from the local worker; check plugin runtime status.' };
  }
  await cindy.send(result.ok
    ? { type: 'tool-result', callId: msg.callId, ok: true, result: result.result }
    : { type: 'tool-result', callId: msg.callId, ok: false,
        errorCode: 'NODE_REQUEST_FAILED', message: result.message });
});
```

The worker has no global `cindy` or Electron IPC; return data to `main.js` for
Host operations. `cindy.node.request.timeoutMs` is 1000–120000, default 30000.
Optional `entry` must name an extra entry declared in `node.entries`. `mcp-stdio`
uses the same request entry; Host handles MCP initialization, so plugins do not
call `initialize` themselves. A particular CLI needs no client registration or
new `cindy.process.run` API. Verify installation, platform support, and argument
safety for real external CLIs.

`node.childSpawn: true` enables the Host's `globalThis.__CINDY_NODE__.spawnEntry`
bridge for JS files listed in `node.entry` / `node.entries`. It is not a switch
for ordinary `child_process.execFile` and is not needed by this Git example.
Do not use `process.execPath` as a Node executable: packaged Cindy disables
Electron RunAsNode. Use the Host bridge for a bundled JS subprocess instead.
Node workers have the current OS user's permissions, not the browser sandbox;
keep commands and file/network access within the requested task's scope.

Use `network.secrets[].inject` / `network.connections[].inject` for managed HTTP
credentials. If a worker genuinely needs plaintext, restrict methods and entry
using `node.secretBindings`; Host injects `cindy.secrets` into the request.
Never send it through ordinary `params`, cache it, return it, or log it. Keep
credential setup separate from business calls: installation success is not
proof of account connection.

### Media generation and task coordination

For new image/video functionality, the plugin returns business parameters and
model preferences. The current Agent calls Cindy Core `media`, then explicitly
hands results to the plugin through `ghost_call.attachments` if needed. The Host
does not automatically invoke the plugin after generation. Legacy
`cindy-request` image/video generation is for existing-plugin compatibility;
do not copy it as the new-plugin path. See Host §4.0.4 for the full flow.

For independent Agent work, use the target Host's §4.11 task interfaces and their
declared capabilities. Check `cindy.tasks.capabilities()` before incremental
operations. `archive({taskId})` applies only to the plugin's own idle local tasks;
busy tasks return `TASK_BUSY`. Sending to projects, existing tasks or companions
requires the separately declared and approved `agent.targets` together with
`agent.tasks`; it does not confer ownership of every task. Newer observation and
companion interfaces must follow their own release status and Host checks;
their presence in a guide does not establish stable support.

## Validation and delivery: handled by the Agent

1. Compare existing declarations and code with the migration; preserve resources,
   tool parameters, and four-language text. Change behavior only when requested;
   do not drop permissions merely to satisfy validation.
2. `node scripts/validate-plugin-manifest.mjs ./<directory>` checks JSON/Manifest
   shape only, not file existence, package contents, actual client support, or
   every official publishing rule.
3. Run the repository gates and relevant plugin tests from Contributing. You can
   use PR CI verification artifacts directly; the [dependency guide](binary-dependencies.md)
   covers local development, migration and downloading packages. For optional
   local CI reproduction, `.github/scripts/package-plugin.sh <directory> <output.cindy>`
   archives that plugin's committed **HEAD** content and adds fixed repository
   legal files; it does not include uncommitted plugin changes. It also collects
   [declared binary dependencies](binary-dependencies.md) into the same package
   (Python 3.11+ for local collector reproduction; no plugin build hooks).
   Local Forge packaging instead requires prepared dependency outputs; it does
   not download them. Never recursively
   ZIP a working directory: a local credential file can enter the archive. A harness
   packaging uncommitted work must use an explicit reviewed file list. Inspect
   every final archive for expected files, no outer plugin directory, and no
   credentials; verification evidence must apply to the submitted contents.
4. Run the repository contract checks and the plugin's automated tests, and
   record the commands/results in the PR description (see the
   [review contract](../.greptile/rules.md)). Manual Cindy client testing is
   encouraged for brand-new plugins or major host-capability integrations, but
   is not a hard merge gate for routine updates — release QA happens on Global
   Plugin Platform after merge.

## Interpreting documentation and comments

Runtime examples are a convenience for any harness; consult the
[matching Host reference](#target-host-reference-and-capability-map) for current
API details instead of treating an old single-file guide as the whole SDK.
Invoking Forge or checking out the client is unnecessary. The pinned validator
records its source in the header of
`.tests/contracts/plugin-manifest.*.mjs`. It is generated, not hand-edited, and is
not a complete SDK manual. Historical v2 slot/installation-confirmation comments
do not authorize reinstating installation permission gates. Use this reference,
Contributing, and the target Host's actual interfaces for current behavior.
Official repository plugins are published through PRs and the repository workflow.
Client community submissions use their separate contribution flow; Forge
`intent: 'publish'` targets the current organization. Packaging alone does not
select any of those destinations or publish a plugin.
Keep both languages synchronized; correcting wording does not require changing
plugin packages, Host behavior, or CI restrictions.

### Settings pages stay open to agents

An agent must be able to read and change every preference a user can change on the settings page. When you add or change a settings page:

- Declare setting groups in `agentSettings` and serve them with one `read_settings` / `update_settings` tool pair, selected by `key`. Write through the settings page's own save function, check `revision` in the same transaction, and apply each update as a whole or not at all.
- Mark the update tool `approval: "each-call"`. A new plugin may mark the read tool `approval: "auto"`. When you add the read tool to a published plugin, leave `approval` out: a newly declared `auto` tool makes every existing user confirm permissions again on update.
- Check external references before saving, for example that a model is offered at the selected location. When an update cannot be saved, return an `errorCode` and a reason, and change nothing.
- An agent can read and turn off a switch that widens authorization, such as auto-merge. Turning it on still needs the user's own confirmation in the interface; return `USER_CONFIRMATION_REQUIRED`.
- Keep passwords, tokens and account connections out of `agentSettings`; they stay in the protected connection flow.

`.tests/plugin-contract.test.mjs` checks every settings page. List a page that only holds sign-in and credentials under `connectionOnly` in `.tests/fixtures/agent-settings-coverage.json`. `pending` is the debt that existed when the check was added: remove an entry once the plugin is connected, and never add one for a new plugin. See `cindy-github` and `cindy-gitlab` for examples.

### Current declarations and future synchronization

The fields below reference [Host `v0.1.216-beta` (`12624c9ee5`)](https://github.com/makecindy/cindy/blob/12624c9ee50777eb64dd33d794fb9673fdd8c2d5/packages/plugin-protocol/src/manifest.ts)
(2026-12-30) and its runtime references. They help locate capabilities;
availability still depends on the target Host.

| Capability | Declaration |
| --- | --- |
| Tool approval and startup exposure | `tools[].approval` (`auto / each-call`), `tools[].exposure: "startup"` |
| Tasks and companions | `agent.tasks / hiddenTasks / targets / delegation / observe / companions` |
| Host tool groups | `agent.hostTools`. See the [Host tool reference](https://github.com/makecindy/cindy/blob/12624c9ee50777eb64dd33d794fb9673fdd8c2d5/apps/desktop/resources/system-skills/cindy-plugin-creator/references/plugin-host-tools.md) for supported groups and approval. |
| Views and navigation icon | `mainView.open / side / multiple / navIcon`, `taskView`, `taskView.remote: true` (requires `liveScreen: true`), `mobile` |
| Configuration and prerequisites | `showTaskPreferences`, `setup.requires[].anyOf` |
| Settings page height | `settingsHeight` (optional, 160–800 px; requires `settingsHtml`) |
| Introductions and mail | `readme`, `mail`, `mailReader` |
| Models and Routine events | `models.types`, `cindy.models` (`decisions`, `rerank`, `media_request`), `routineEvents.events`. Direct media requests use the Host's existing model action approval. |
| Plugin task engines | Manifest v3 `harnesses` declares engines. Each `entry` points to `node.entries`, and `PUT /harnesses` reports runtime availability. Optional `hostModelRouting` (`protocols`: `openai-responses` / `openai-chat` / `anthropic-messages` / `google-generative-ai`, optional `providers`), `standaloneProvider`, and `byokModelRelay: { protocol: "anthropic-messages" }`. The Host runs `acp`. See the [engine reference](https://github.com/makecindy/cindy/blob/12624c9ee50777eb64dd33d794fb9673fdd8c2d5/apps/desktop/resources/system-skills/cindy-plugin-creator/references/plugin-harnesses.md). |
| Form dialogs | Manifest v3 `form: true` declares the form capability. The Host handles `form-request` and returns the user's response. See the [form reference](https://github.com/makecindy/cindy/blob/12624c9ee50777eb64dd33d794fb9673fdd8c2d5/apps/desktop/resources/system-skills/cindy-plugin-creator/references/plugin-form-dialog.md). |
| Event subscriptions | `subscribe.topics` values `turn`, `session`, `activity`, `message`, `task-state`, `tool-execution`, `native-recovery`, `composer-state` |
| Tool lifecycle hooks | `subscribe.hooks` values `will-tool-call`, `did-tool-result` |
| Host preferences and UI | `agent.modelPreferences`, `mainView.preferredIcon`, `mcpApps.ui.resources[].assetRoot / localOnly / browserFeatures / hostFullscreenButton / initialHeight`, `composer.header` contribution position |
| File opening | Manifest v3 `fileOpener.extensions` declares file extensions and requires `node`. See the [file opening reference](https://github.com/makecindy/cindy/blob/12624c9ee50777eb64dd33d794fb9673fdd8c2d5/apps/desktop/resources/system-skills/cindy-plugin-creator/references/plugin-file-opener.md). |
| Working directory menu, status bar, message actions, and composer pet | `mcpApps.host.contributions` supports `workdir.menu`, `statusbar.trailing`, and `message.selection` (floating action bar on selected assistant reply text), optional status bar `status` / `button` `remoteSessions: true` (requires `history` approval) and button `fontSize: 12 / 13 / 14`, and optional `message.actions` tool button `messageAccess: "read" \| "append" \| "transform"` with `iconOnly: true`; `mcpApps.host.capabilities` supports `draft` / `context`; `mcpApps.host.composerPet` declares an interactive composer pet. See the [Host UI reference](https://github.com/makecindy/cindy/blob/12624c9ee50777eb64dd33d794fb9673fdd8c2d5/apps/desktop/resources/system-skills/cindy-plugin-creator/references/plugin-host-ui.md). |
| Credential capacity, multi-header injection, OAuth device code, scope param, and public Cindy identity | `network.secrets` allows up to 6 entries on the Host and server, and `network.secrets[].inject` accepts a single object or a 1–4 item array (injecting distinct headers across matching `hosts`; `oidc-token` and `gh-cli` remain single-object; this repository's pinned validator still caps `network.secrets` at 4 and requires a single-object `inject`); `oauth.deviceAuthorizationUrl` selects device-code login (keep `authorizeUrl` for older Hosts); `oauth.scopeParam` accepts `"scope" \| "user_scope"` (default `"scope"`); `network.secrets[].source: "oidc-token"` is open on the server for pilot official public plugins (still rejected by this repository's current contract test). See the [network reference](https://github.com/makecindy/cindy/blob/12624c9ee50777eb64dd33d794fb9673fdd8c2d5/apps/desktop/resources/system-skills/cindy-plugin-creator/references/plugin-network.md). |
| IM integration | `imEntrance` requires `agent.tasks` and `agent.targets` when enabled; optional `imEntranceMetadata: { name }` (1–80 character platform name) |
| Local updates | `githubRelease` selects a GitHub.com `owner/repository` for a local plugin with `settingsHtml` |
| Static system prompt | `systemPrompt` (v3, `scope: "selected-task"`) |
| Event hooks | `subscribe.hooks` values `will-start-turn`, `will-model-request`, `will-compose-context`, `will-search-memory` |
| Credential checks | `network.secrets[].check` |
| Desktop synchronization and device screens | `deviceSync`, `liveScreen` |
| Source checks | `agent.checks: true`, optional `agent.checkSources` (1-16 short lowercase names; requires checks). Does not grant tool calls. See the [control-point reference](https://github.com/makecindy/cindy/blob/12624c9ee50777eb64dd33d794fb9673fdd8c2d5/apps/desktop/resources/system-skills/cindy-plugin-creator/references/plugin-control-points.md). |
| Node environment | `node.inheritEnv: true` inherits the host process environment; the default keeps only the base environment. See the [Node reference](https://github.com/makecindy/cindy/blob/12624c9ee50777eb64dd33d794fb9673fdd8c2d5/apps/desktop/resources/system-skills/cindy-plugin-creator/references/plugin-node-worker.md). |
| Connection source | `network.connections[].source` defaults to `user`; `glab-cli` falls back to the local glab login when that host was not added. See the [network reference](https://github.com/makecindy/cindy/blob/12624c9ee50777eb64dd33d794fb9673fdd8c2d5/apps/desktop/resources/system-skills/cindy-plugin-creator/references/plugin-network.md). |
| Agent-visible settings | Manifest v3 `agentSettings`: `key`, `scope` (`device` / `account`), `readTool`, optional `updateTool`. See the [manifest reference](https://github.com/makecindy/cindy/blob/12624c9ee50777eb64dd33d794fb9673fdd8c2d5/apps/desktop/resources/system-skills/cindy-plugin-creator/references/plugin-manifest.md). |
| Composer and task pages | `composerAction: "inline"`, `concurrency` (`queue` / `replace`), `visible`, `dynamicItems`, and task-view `readyWhen: "document-load"`. See the [Host UI reference](https://github.com/makecindy/cindy/blob/12624c9ee50777eb64dd33d794fb9673fdd8c2d5/apps/desktop/resources/system-skills/cindy-plugin-creator/references/plugin-host-ui.md). |

- `subscribe.topics` adds `activity` (activity-boundary metadata only) and `composer-state` (local task composer snapshots; requires `mcpApps.host.capabilities: ["draft", "context"]`). Server publish keeps them under the existing event-name rule and does not filter by name.
- `subscribe.defaultOn: true` applies a plugin that declares only optimization hooks (`will-model-request`, `did-tool-result`) to every local task after install approval. The Host rejects other values or hooks on a new package. Server publish and the pinned validator still keep the field as an unknown extension and do not reject it. See the [event subscription reference](https://github.com/makecindy/cindy/blob/12624c9ee50777eb64dd33d794fb9673fdd8c2d5/apps/desktop/resources/system-skills/cindy-plugin-creator/references/plugin-event-subscriptions.md).
- `tools[].exposure: "startup"` is optional in Manifest v3. At local task
  startup, the Host exposes model-visible tools by name if their plugins are
  available in the working directory, enabled, and approved for installation.
  Omission keeps on-demand
  discovery. Market installation reads the original package manifest. Server
  normalization omits the field, so repository release preflight does not
  recognize a change to this field alone as changed runtime content. See the
  [tool reference](https://github.com/makecindy/cindy/blob/12624c9ee50777eb64dd33d794fb9673fdd8c2d5/apps/desktop/resources/system-skills/cindy-plugin-creator/references/plugin-tools.md).
- `mainView.navIcon` specifies a safe in-package `.svg` relative path (raw ≤64 KiB, sanitized ≤6144 bytes, valid `viewBox` or positive dimensions, non-empty vector geometry; scripts, external refs, and raster-only SVGs are rejected; contrast/dark-scheme/animation issues emit warnings only). Server upload requires `minCindyVersion >= 0.1.92`. Clients on `0.1.92–0.1.171` ignore `navIcon` and display the fallback system icon `mainView.icon`; clients render `navIcon` from `v0.1.172`.
- `mcpApps.ui.resources[].initialHeight`, `assetRoot`, `browserFeatures` (`worker` / `wasm`), and `localOnly` are validated by the Host's new local package validator and dropped if invalid on stored snapshot reads. Server uploads and the pinned official repository validator preserve these fields. Market packages and installed snapshots use their existing read paths. The Host ignores an invalid `initialHeight` hint when rendering the page and clamps a valid hint to 80–720 CSS pixels; changing `localOnly` from `true` to non-`true` counts as permission expansion. See the [page declaration reference](https://github.com/makecindy/cindy/blob/12624c9ee50777eb64dd33d794fb9673fdd8c2d5/apps/desktop/resources/system-skills/cindy-plugin-creator/references/plugin-host-ui.md).
- For `harnesses[]`, `hostModelRouting.protocols` supports `openai-responses`, `openai-chat`, `anthropic-messages`, and `google-generative-ai` (`v0.1.172+`; Hosts below `0.1.172` silently drop `google-generative-ai` and fall back to the engine's own account without blocking install). `byokModelRelay: { protocol: "anthropic-messages" }` enables enterprise BYOK routing; pure BYOK ACP bridges are hidden from member markets and delivered by plugin ID under enterprise BYOK provider bindings (with strict upload allowlist validation on the server).
- The Host uses `fileOpener` after existing installation approval. It offers only local files the user opens from Cindy and falls back to the system default app when the plugin does not handle a file. The Host's new local package validator requires a Node worker. Server uploads and the pinned validator pass through the field. The Host ignores invalid declarations when reading historical snapshots.
- The Host mounts the working directory menu, `statusbar.trailing`, remote-session status bar items (`remoteSessions: true`), floating assistant reply selection actions (`message.selection`), per-reply read/append/transform actions (`messageAccess` / `iconOnly`), and `mcpApps.host.composerPet` according to approved permissions. Older Hosts ignore unrecognized positions or fields; `composerPet` and `messageAccess` are included in Host install/update approval. Server uploads and the pinned validator preserve `mcpApps.host` (and top-level `imEntranceMetadata`). The Host uses the default status bar button font size when a supported value is missing.
- The Host and server allow up to 6 `network.secrets` entries, and `network.secrets[].inject` accepts either a single object or a 1–4 item array (case-insensitive distinct headers per credential, keeping single-object normalization unchanged; `oidc-token` and `gh-cli` remain single-object); this repository's pinned validator snapshot currently still caps `network.secrets` at 4 entries and requires a single-object `inject`. The device authorization endpoint (`deviceAuthorizationUrl`) must use HTTPS and match a declared domain, and is mutually exclusive with `tokenBroker` and `brokerBounce`. `oauth.scopeParam` accepts `"scope"` or `"user_scope"` and cannot collide with `extraAuthorizeParams`; `"tokenBroker": "slack"` is available to the verified public/built-in official `slack` plugin. Server publish normalization and the pinned official validator omit `deviceAuthorizationUrl` and `scopeParam` from the parsed result while official packaging preserves them in the archive, so server same-version preflight does not recognize a change to either field alone as changed runtime content.
- The server accepts `network.secrets[].source: "oidc-token"` on public plugins only for pilot official repository publishers (and forbids combining it with `source: "login-email"`, using shared-hosting suffixes in `inject.hosts`, or claiming the reserved `mivo-canvas` ID; tokens carry `ctx` as `personal` or `org`, and include signed `org` and `orgSlug` when `ctx` is `org` via enterprise adoption). However, this repository's contract test (`.tests/plugin-contract.test.mjs`) currently still rejects `oidc-token` on every official plugin manifest, so plugins declaring `oidc-token` cannot yet be published from this repository until that repository gate is lifted.

- The Host type-checks `agent.checks`, `agent.checkSources`, and `node.inheritEnv`. Server publish and stored reads still keep them as unknown extensions, so a non-boolean currently passes. This update does not turn that into a rejection.
- The Host accepts only `user` / `glab-cli` for `network.connections[].source`. Server publish normalization and the pinned official validator omit `source`, so a same-version preflight cannot see a change to that field alone. Market installation still reads the original manifest.
- The Host keeps valid `agentSettings` and drops invalid ones without failing the manifest. The server preserves the authored object, including values the Host would drop. This update does not change that difference.
- Known `agent.hostTools` groups now include `github`. The Host grants runtime authority only for known groups. The server still accepts a string array and does not keep a group allowlist.
- The Host new-package entry validates composer `composerAction`, `concurrency`, `visible`, `dynamicItems`, and task-view `readyWhen`. Server uploads and the pinned validator still preserve `mcpApps.host` whole and do not reject these fields.
The server reserves `cindy-org-*` for platform-managed common plugins. Official
repository submissions cannot create plugins with that prefix. Existing plugin
identities continue to use their current IDs. See the [server publishing contract](https://github.com/xindong/cindy-server/blob/6979dc749a49dba5222044bec9579a51e1458548/docs/plugin-server.md).

Page resources remain under `mcpApps.ui`: `resources` and `tools` must not both be
empty. A page opened only through a named entry may use empty `tools: {}`.
Host v0.1.148 allows up to 48 top-level tools and 48 UI tool links, with up to 16
page resources. The pinned official-repository validator still caps top-level tools at 16.

The Host accepts exact HTTP(S)/WS(S) origins in `network.hosts`, including
non-default ports. Domain patterns match HTTPS on the default port, and exact
origins match scheme, host and port. The four CSP lists under `mcpApps.ui.resources[].csp` (`connectDomains`, `resourceDomains`, `frameDomains`, `baseUriDomains`) use the same exact-origin rule; the pinned repository validator still accepts domain patterns only.
The pinned repository validator still requires domain patterns. See the [Host network reference](https://github.com/makecindy/cindy/blob/12624c9ee50777eb64dd33d794fb9673fdd8c2d5/apps/desktop/resources/system-skills/cindy-plugin-creator/references/plugin-network.md)
for runtime request and credential rules.

Host resource languages include `zh-CN / zh-TW / en / ja / ko / es / fr / de / pt-PT / pt-BR`.
Host capabilities and official repository admission are maintained separately.
This documentation update keeps the repository's existing four-language policy,
pinned validator, file checks and package budgets, and changes no plugin manifest
or runtime behavior.

For future updates, record the target Host commit, fields and reference sections,
then synchronize declaration types and both language guides. Preserve unknown
capability extensions instead of adding a whitelist of implemented capabilities.
Any validation, normalization or stored-package read changes need their own
behavioral diff; documentation updates do not replace the validator snapshot.
No cross-repository build dependency is needed.

## Same-account device synchronization

The optional `deviceSync: true` capability uses `cindy.deviceSync` on supporting
Hosts. Probe the function before use; older Hosts keep local functionality.
`status` lists online desktops, `request` sends bounded JSON to the same plugin
(namespace + id), and the peer receives a `device-sync-request` message and calls
`reply` only after committing its data. Each envelope is at most 64 KiB; timeout
returns `SYNC_RESULT_UNKNOWN`, so only idempotent operations may be retried after
reconciliation. The Host encrypts transport and binds account, peer, installation
revision and plugin identity. The plugin owns persistence, conflict resolution
and tombstones. Use `launch: resident` when automatic reception is required.
Both computers need a Host implementing this API; this declaration alone does
not add support to released clients. Mobile remains a controller of a desktop.

Contacts uses this optional capability with an explicit per-device setting.
Local data remains usable on its existing minimum Cindy version. Synchronization
needs two online same-account desktops with the new Host API, and the exact
Host/plugin combination still requires stable/Beta two-device verification.

## ACP plugin task engine (`harnesses`) authoring & review checklist

When adding or updating an official plugin that declares `harnesses` (`protocol: "acp"`, such as
`cindy-antigravity-acp` or `dsh-acp`), verify these operational invariants in addition to the Host
`plugin-harnesses.md` contract:

1. **Drain stdout before exiting**: when the external CLI exits, wait for `agent.stdout` to flush completely before exiting the relay entry so the final JSON-RPC response or error is never dropped.
2. **Remote and guest workspace isolation (`remoteWorkspace` / `guestWorkspace`)**: on `--cindy-remote-workspace`, disable the CLI's built-in file and command tools for that launch only (never mutate the user's global config) and exit non-zero if isolation cannot be guaranteed; when `--cindy-guest-workspace` is also present, isolate the sharer's personal config, skills, custom commands, memory, and session list and disable built-in web fetch. If the entry warms remote HTTP MCP handshakes for a CLI with short preload timeouts, close failed streams promptly and propagate broken streams.
3. **Never fabricate ACP capability advertisements**: only advertise top-level `_meta.steering` (`injected` / `queued` / `promptRequired`) or `_meta.permissionGate` (echoing `turnId` and requesting permission on every tool call in scoped turns) in `initialize` when the underlying CLI genuinely implements them.
4. **Throttle usage probes and cancel configuration probes**: throttle worker `usage` probes persistently (short active TTL + longer idle cooldown, coalescing in-flight probes) so menubar, widgets, and mobile refreshes do not trip upstream rate limits; bound model/config probes with hard timeouts, stop them on bridge cancellation, and reclaim retired CLI installs.
5. **Strict multi-account directory isolation**: when declaring `accounts.methods` and launched with `--cindy-account-dir <dir>`, keep credentials, written settings, and session history strictly inside that directory; exit non-zero on failure and never fall back to the default sign-in.
6. **No reliance on interactive shell env**: harness entries run in Cindy's stripped plugin Node environment without user shell proxy or custom directory variables; expose explicit settings (such as a custom CLI path) in the plugin settings page when needed.
