# Bundled Open Artifacts runtime

The runtime, Harness Kit and Protocol are the official `@openartifactsai` npm
packages at `0.26.1`. Their npm `gitHead` resolves to the same commit as the
[upstream v0.26.1 tag](https://github.com/openartifactsai/open-artifacts/releases/tag/v0.26.1),
`f8540f94fe8ace03f28d8ce2962c285ce61f7acb`. npm verified the registry signatures
and provenance attestations for all three packages.

| Package | npm SHA-512 integrity |
| --- | --- |
| `@openartifactsai/cli@0.26.1` | `sha512-xaPpXYACHaHCf6nJO5v15Hqx5qJLzityxT1tN2fCIL9rtOFCEmwECQ3MLBv9eUnDbAlAETY9OZ5sg3yMW6fsVg==` |
| `@openartifactsai/harness-kit@0.26.1` | `sha512-o8ozAiZnUqQJdk1a0yCkKlGmS40ffxchXNkSRF6xtrZ4tt3opvUKbSucpPPrSZb6RlTU9YtsWMOJnp99gYP0tA==` |
| `@openartifactsai/protocol@0.26.1` | `sha512-NDtc1sTSRDKy7mv2QBmLc9m5C8WuZsz5qLXSPUnT5Y8Wm5m8Tc9Tr2HZV5dnflQfWtgikmKCItSzFxE1+DOYTg==` |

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
