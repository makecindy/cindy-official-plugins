# Bundled Open Artifacts runtime

The runtime, Harness Kit and Protocol are the official `@openartifactsai` npm
packages at `0.26.3`. Their npm `gitHead` resolves to the same commit as the
[upstream v0.26.3 tag](https://github.com/openartifactsai/open-artifacts/releases/tag/v0.26.3),
`d1bcf6a9bbd1498fe7dfeeb567f11e59b1acb954`. npm verified the registry signatures
and provenance attestations for all three packages.

| Package | npm SHA-512 integrity |
| --- | --- |
| `@openartifactsai/cli@0.26.3` | `sha512-i5li6LSUg789ZNYwLE6V3uBgJM7mLT/LMUsxeT65GhxOHuZ7gvfQpY1Q4wQ8Yi8l5QAknT/RQQUdNAGSm1nuaw==` |
| `@openartifactsai/harness-kit@0.26.3` | `sha512-BC42s4BLlZeZqTl2MIJS5dUeBZIUiTIiswYW1g1J5xismeMvMBHUzYSmSZngw5xrHYay6ZrmwLDJcmMGGOPDsw==` |
| `@openartifactsai/protocol@0.26.3` | `sha512-bOCyExdM8Htjscwhp8a9EcBiHUz6Y/ZYZH6ntWxVEn4ZS/FBjyCCHm9tL2ydVI/wby/z3eZNycjYiAW20C5lIQ==` |

The repository packager uses `binary-dependencies.json` to download the CLI
tarball, verify its SHA-256 and bundle it unchanged as
`vendor/open-artifact-runtime/runtime.tgz`. For a local Forge build, download
and verify the same tarball before placing it at that path. The installed
plugin extracts the bundled tarball locally to fit the marketplace's archive
entry limit. Its SHA-512 is pinned in `node/worker.cjs`.

The daemon starts through `scripts/open-artifacts.mjs`. It uses the same
instance-specific Cindy data directory as 0.19.2 and enables
`OPEN_ARTIFACTS_WORKSPACE_FOLDERS_ONLY=1`. The worker checks the extracted files
against `runtime-integrity.json`. Upstream parses both spellings of the artifact
link and the worker matches their shared artifact ID before checking the path.
The three tool schemas use the upstream workspace arguments. The worker passes
existing page capabilities to the runtime for validation. The workspace tools
exclude standalone URL import and library placement. The daemon keeps runtime
updates off and publishing in manual mode.

The [0.26.1 to 0.26.3 comparison](https://github.com/openartifactsai/open-artifacts/compare/v0.26.1...v0.26.3)
includes the comment menu pointer-event fix ([#141](https://github.com/openartifactsai/open-artifacts/issues/141))
and whiteboard export notices ([#142](https://github.com/openartifactsai/open-artifacts/issues/142)).
Cindy opens the upstream Shell at its loopback URL. The whiteboard shows
progress while it makes the PNG. When the upstream type server saves the file,
the editor displays the full path from its save response.

To regenerate `adapter.mjs`, copy `adapter.entry.mjs` to a dependency build
directory containing the pinned Harness Kit and Protocol packages, plus tar
7.5.22. Use the existing tar dependency tree (`chownr` 3.0.0, `minipass` 7.1.3,
`minizlib` 3.1.0, `yallist` 5.0.0, and `@isaacs/fs-minipass` 4.0.1). Install the
build dependencies with lifecycle scripts disabled. Run esbuild 0.28.1 with
`--bundle --platform=node --format=esm --target=node22 --minify --legal-comments=eof`.

Use `TOOL_DEFINITIONS` for the schemas and render the bundled Skill with
`localSkill({ command: 'artifacts', agentName: 'Cindy', tools: 'native', opens: 'host' })`.
Apply the Cindy tool names, workspace limits and feedback routing when rendering.
Keep the Skill description in the manifest in sync with its front matter.

When updating the upstream archive, regenerate `runtime-integrity.json`
from regular files in the pinned tarball.
Use each path relative to the archive's package directory and the SHA-256
of its file content. Keep the entries sorted by path.

The 0.26.1 upgrade was exercised on macOS with Node 22.22.3 and both official
runtime archives in disposable workspaces. The previous version created a Design
artifact, two sent comments, a pending comment, and a data record. The new
runtime read them under the original owner and opened the same Design via its
old and new links. The Design editor's comment endpoints delivered a batch to
the plugin's task-queue bridge, and a confirmed transfer redirected later
comments to the new owner. The host bridge in this test supplied simulated
queue and preview receipts. Windows ACP task activation in [#16854](https://github.com/makecindy/cindy/issues/16854)
still needs an on-device check.
