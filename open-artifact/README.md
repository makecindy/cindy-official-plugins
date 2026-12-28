# Open Artifact for Cindy

In a local desktop task with a writable workspace, type `/artifacts` and describe what to make. Open Artifact can produce documents, slides, design canvases and systems, whiteboards, spreadsheets, dashboards and animated work. The editor opens in the task sidebar. Reopening the same URL reuses its tab.

Edit and export in the editor. Works stay in the task workspace. After restarting Cindy, reopen the artifact from its original chat. Collaborator feedback and system notices stay in Open Artifact.

## Sending comments and change requests

When you choose **Send to Cindy**, the plugin asks Cindy to queue your message for the task or companion that owns the artifact. Queue acceptance does not mean the work is done.

- **No automatic wake was attempted.** A tool already waiting in the original chat can still receive the message directly. If there’s no response, ask Cindy there to check the artifact’s feedback. The next artifact tool call can pick up pending messages from the local inbox.
- **Queue status is unknown.** Check progress in the original chat first. After a timeout the same message may be in both the delivery queue and the local inbox. Avoid resending it.

Cindy tries to show an in-app notice for these outcomes without including the message, artifact title or session ID. If the plugin is offline or notices are rate-limited, check the original chat directly. A waiting label or a successful page request does not confirm a wake.

## Transfers and local runtime

To adopt a folder or move an existing work to another task, run `adopt` in the destination task and confirm in Cindy. Comments and edit requests go to the destination task after the move succeeds.

The plugin starts its bundled Open Artifact runtime on first use. No Node installation, runtime download, external account, or automatic cloud publishing is needed. The plugin needs approval for its local Node worker, localhost previews, task delivery and in-app notices. Disabling it stops the worker and its daemon.

Artifact folders and tool-supplied import and export paths must resolve inside the task workspace. The editor remains bound to the workspace registered for the work as long as the page is open. Earlier `open-artifact://` links still open the same work. New links use `open-artifacts://`.

The plugin bundles the official Open Artifacts 0.26.3 runtime and verifies its files before use. See [build and provenance](vendor/BUILD.md), [third-party licenses](THIRD-PARTY-LICENSES.txt), [Open Artifacts](https://github.com/openartifactsai/open-artifacts), and the [original Cindy integration](https://github.com/makecindy/cindy/pull/12226).
