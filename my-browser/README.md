# Cindy Chrome

[简体中文](README.zh-CN.md)

A unified Cindy browser companion candidate. **0.4.10** brings compact reading controls and automatic in-player translation to browser control. The Chrome extension is **Cindy**; the Cindy plugin is **Cindy Chrome**, both using the official Cindy icon. The `my-browser` identity, extension key and five existing tools are preserved. Chrome installation uses the published Chrome Web Store listing and still requires a running Cindy client.

## Reading and learning

- The selection popup is off by default. In the extension panel, open Settings and check “Show Cindy button when selecting text” to enable it. The choice is saved across page loads and synchronized between tabs; unchecking it immediately removes any visible selection button. The selection context menu remains available.
- Cancellation also applies while discovering the local connection. Request deadlines include serialized task execution and repair attempts; completed response receipts no longer consume running-request capacity. Browser and plugin updates are both required for this fix.
- Player controls adapt to narrow widths and long language names. Menus stay within the visible player, keep their close button available while scrolling, and do not overprint subtitles; long captions shrink to fit small players.
- Cindy subtitles also work on X videos: hover a video that has captions and click the Cindy icon beside the CC button in the control bar. Text comes from X's own caption track (usually auto-generated); videos without one can import an SRT / VTT file. X feeds autoplay, so nothing is translated automatically: each video starts from your click.
- Captions move toward the bottom when YouTube controls hide and make room when controls reappear. Preparation details, blockers and cache status live inside the subtitle menu. The preparation bar measures playback readiness and reaches Ready once buffered; whole-video translation percentages never float over the video.
- Compact webpage panel, selection translation, contextual explanation, summary and reading aloud; bilingual pages with dynamic content and restore. Closing the panel keeps page translations.
- YouTube automatically shows captions inside its player. The player menu offers bilingual, translation-only, original-only and off; video language is independent of webpage language. Native HTML5 captions, SRT/VTT import, sentence navigation, loop, pause and bilingual export remain under More. Live services have not been individually verified; universal coverage is not claimed.
- Common languages are listed first; “Try other languages” opens a searchable language directory and custom names. This directory is **not a verified model support list**. Available languages and quality depend on the selected text model; the host currently does not provide verified per-language capability metadata.
- Speaking practice, collections and review controls are removed at the user's request. Existing Library records and legacy API operations are preserved. This package is not a full Trancy replacement.
- New Cindy task: uses the ordinary task API, creates an explicitly owned task and separates user instructions from quoted webpage material. It never takes over an unrelated active task; uncertain submissions retain their request keys.

Requires **Cindy 0.1.140+**, an available task model and Library. The plugin logic and local bridge remain resident to receive user clicks. Model credentials stay in Cindy. Task permission follows the existing Host approval flow; refusing it prevents model translation but does not prevent browser reading/control.

Shortcuts: `Alt+Shift+T` toggles page translation; `Alt+Shift+C` opens Cindy. Pages open before installation need a user refresh to load content scripts and establish current-document address evidence.

New plugin versions negotiate the 0.3.x extension control protocol. New extensions connected to an old plugin keep control working and require a plugin update for learning. Pairing and site policies retain their existing storage. Chrome handles incremental extension permissions through its normal update flow.


## Reading vs interaction

- Public page: use the host's ordinary public reader; no extension required.
- Signed-in page: `browser_read` directly extracts bounded DOM content. Default `content` returns main text and links; `extract` returns records. Readiness is awaited inside the extension, not through repeated model calls.
- X replies/mentions: `browser_read({recipe:"x_mentions",limit:5,maxChars:4000})` combines destination, waiting, text, author, time and links in one call. No home/menu snapshots, private API tokens or UI clicks. This is the rendered slice, not all history or necessarily unread-only.
- Interaction: request a scoped `snapshot` for fresh refs, then `browser_act` with site authorization. Reading does not require an interaction grant.
- Multiple connected profiles: pass the `browser` connection id; ambiguity returns `BROWSER_REQUIRED`, never a guessed account. Tab listing supports `host` and `limit`.
- `after` returns rows before a previously seen permalink in newest-first lists. `cursorFound:false` and `truncated:true` prohibit completeness claims. No automatic scrolling.

The on-demand workflow manual is `manual/browser/MANUAL.md`. Parameter names and enums remain stable across locales.

## Browser support and installation readiness

| Browser | Code/artifact | Verification and release status |
| --- | --- | --- |
| Chrome | Shared MV3 extension, Chrome 120+ | Real Chromium integration; everyday Chrome 0.2.0 reads verified. 0.3.0 real Cindy/everyday Chrome X extraction also verified. |
| Edge | Shared Chromium extension, separate store artifact and profile routing | Protocol and Windows launcher tests; no real Windows/Edge device verification yet. |
| Safari | WebExtension adapter + generated macOS container app | Universal arm64/x86_64 Release build and identity-pairing tests; no signed consumer installation or real Safari extension execution yet. |

Settings opens the official Chrome Web Store as the primary Chrome installation route. Finish the store install; the extension connects automatically while Cindy Chrome is enabled. Developer directory loading remains an explicit fallback; it is not the normal consumer path.

Safari still requires a store release or signed/notarized app, neither configured yet. Chrome Web Store installation uses the published extension identity and receives browser-managed updates. Official extension identities connect automatically after their key challenge succeeds; no connection button or pairing dialog is required. Existing custom identity bindings remain usable; new unknown identities are not automatically trusted. Developer installations remain separate and should keep only one copy.

Installation cards appear only for connected browsers or installed browsers with a published store route. Unpublished browsers and browsers absent from this device are hidden, with no coming-soon placeholder. The official `.cindy` package includes directory loading as its only developer fallback; it does not ship a ZIP installer.

## Security and limitations

- No site lists: the agent can read and act on any website, including local and intranet pages, like Cindy's own browser. Safety is the task's permission mode and review in Cindy (since 0.4.54 / host package 0.4.75; restrictions saved by older versions no longer apply).
- Loopback only. New official profiles register their public key through Native Messaging before the signed handshake grants a session. Self-reported extension ID/Origin over HTTP is insufficient. The native executable checks its browser caller (macOS signature, Windows Authenticode, or Linux root-owned supported installation), then uses a private per-user bootstrap credential; that credential never reaches the browser, logs or Cindy KV. Existing saved bindings remain usable without reapproval. Single-use signatures, session binding and no CORS remain. This does not protect an OS account/browser already controlled by malware or an attacker able to read/alter its private credential files.
- Jobs and acknowledgments/results are bound to one profile. Delivered actions are never replayed. `execution:executed` proves DOM dispatch, not successful sending/purchase; `unknown` requires checking before repetition.
- The plugin has no cookie-export or credential-extraction feature of its own, and sets no limits on the agent beyond Cindy's task permissions and review (since 0.4.57: password, payment and one-time-code fields work like any field; hidden inputs stay out of reads). Cindy's `browser` tool with extension 0.4.43 or later can run page scripts (`evaluate`), so arbitrary page content, including private information, may reach the agent. The extension has no Chrome debugger access, so recipes cannot read cookies or network traffic through it. AI may receive this data off-device. Visits/reads contact websites and may affect server-side notification read state.
- Page access follows the browser’s current document identity. Proxy endpoints, missing peer IPs, cache hits and restored tabs no longer block normal reading or translation. For translation and subtitles, local/private IP URLs, Chrome-protected pages, and hostnames that the browser’s DNS reports as private/loopback/link-local/ULA remain denied; agent jobs from Cindy's `browser` tool may reach local and private pages, like Cindy's dedicated browser. Public IPv6 literals are allowed. Connection-peer IP is not used: a local proxy’s address is not the website. When DNS is unavailable or fails (typical of system/remote-DNS proxies), that hostname is not treated as private. No proxy permissions or settings changes are required. The extension targets the exact current `documentId`; no cookie/header capture.
- Pages the agent opens go to a separate, unfocused Cindy window; in macOS ego lite they go to that task's own ego lite TaskSpace instead, never mixed into the user's spaces or windows. There is no fixed tab limit; tabs the agent opened are reclaimed after ten idle minutes. User-owned/focused/navigated tabs are not reclaimed. Safari without session storage keeps the ownership ledger in memory rather than persisting tab ids across browser restarts.
- Refs are isolated-world Element maps, not page-writable attributes, and expire on navigation/new snapshots. Synthetic keys/hover may be ignored. Snapshots read iframes (including cross-site ones) and open Shadow DOM, but not closed Shadow DOM; `evaluate`, `extract` and selector-addressed actions stay on the top document. Form submission uses one mechanism only.
- Text/record values default to a 6000-character budget; JSON/link overhead is additional. Tabs default to 20, max 100, with an additional aggregate budget. Overlong tab URLs are not exported. A timeout/empty shell is not proof of no results.

## Build and verification

The official settings flow does not open a ZIP. The contributor-only `package-my-browser-zip.py` helper can create a development archive with the local `key`; do not present or upload that archive as a user installation. For Chrome Web Store releases, use `node scripts/build-my-browser.mjs /absolute/new-output-directory chrome`: its upload ZIP omits `key`. The published Chrome extension ID and store URL are already recorded in `distribution.json`; keep them unchanged for future releases and keep the local development key unchanged.

The bridge uses first-party JS and Node built-ins. The extension bundles no third-party browser components; no runtime dependency installation or CDN code loading. `node/worker.cjs` activates unconditionally because Cindy requires the entry rather than running it as `require.main`. Runtime subprocesses are restricted to fixed browser/app launchers and Safari signature checks.

```sh
python3 scripts/package-my-browser-zip.py
node scripts/validate-plugin-manifest.mjs ./my-browser
node --test .tests/my-browser.test.mjs .tests/my-browser-multibrowser.test.mjs .tests/my-browser-tabs.test.mjs .tests/my-browser-orchestrator.test.mjs
PLAYWRIGHT_CORE=/absolute/path/to/playwright-core node --test .tests/my-browser.browser.test.mjs
# macOS build host with Xcode; fresh output directory (existing builds are never overwritten)
node scripts/build-my-browser.mjs /absolute/output/directory all
```

The builder creates Chrome/Edge store ZIPs and a Safari Xcode project/universal app. Without signing credentials, it clearly labels the Safari artifact **not consumer-ready**. Optional `MY_BROWSER_SIGN_IDENTITY` and `MY_BROWSER_DEVELOPMENT_TEAM` enable signing; `MY_BROWSER_NOTARY_PROFILE` names an existing Apple notarytool keychain profile for notarization. No credential values belong in source, plugin settings or artifacts. Only after successful notarization/assessment copy the output `native/` into the plugin for packaging. Signing/notarization paths are not verified on this machine because it has zero available signing identities.

2026-09-15 local evidence:
- Manifest, 58 Node/HTTP/localization/provisioning/workflow tests plus the isolated Chromium integration suite passed (59 total).
- Real Chromium suite covers read/extract/interaction, waiting for hydration, one-call X-shaped fixture extraction, cursor bounds, stale refs, denial/revocation, redirects, tab cleanup, popup, pairing cancellation/persistence, settings failures and 330px layout.
- X-shaped **fixture**, not a real X latency claim: 5 records in 1 read call, 714ms, 792 bytes of result JSON in the recorded run.
- Safari universal Release build succeeded. No Safari signature, notarization, App Store release or real Safari runtime claim.
- Installed Cindy is 0.1.82; minimum remains 0.1.64 (Manifest v3). Manual support predates that minimum (first containing stable tag v0.1.48).
- Previous 0.2.0 real Cindy/everyday Chrome checks passed for example.com and the user's X notifications; interactions remained denied. 0.3.0 was subsequently installed in Cindy and reloaded in everyday Chrome: the real signed-in X mentions page returned 5 structured replies in one call (bridge total 4329ms, including 1785ms readiness wait). A second incremental read found its anchor and returned zero preceding rendered rows in 22ms; this is not a fresh-network or all-notifications completeness claim. The installed on-demand manual was also read successfully. Existing site permissions were preserved.

0.3.1 fixes repeated tab creation after redirected load timeouts, lost aliases after focus, and eviction that discarded bookkeeping without closing the actual tab. Protected tabs stay counted; unexpected navigation and exhausted capacity stop with non-retryable errors. Five regression tests plus the real Chromium redirect-retry test cover these paths.

0.3.8 closes a permission-ordering race found in review: `sync()` read the stored policy and applied it to the worker in two separate steps, so a settings save landing between them could be overwritten by the stale snapshot, leaving a site the user had just revoked actionable until the next sync. Reading and applying now share one critical section with `save()`. Two regression tests exercise the real `main.js` orchestrator with stubbed host APIs: one stalls a sync between the read and the apply, lets the save overtake it, and asserts the revocation both survives in storage and stays denied for later tool calls; the other checks concurrent saves and tool calls neither fail nor deadlock. Both fail against the pre-fix `sync()`.

0.3.9 covers the two remaining review findings on the declared contract. A transport failure while reading (timeout or broken stdio) used to escape `node()` and land in the generic handler, which only knew about interactions, so `browser_read` claimed `not_executed` even though the worker may already have accepted the job and visited the page. `node()` now converts a rejected host request into the same structured `NODE_UNAVAILABLE` as a returned worker error, so reads report `unknown`. A third orchestrator test throws from the stubbed host request and asserts `unknown`; it fails against the pre-fix `node()`. Second, the agent-facing `description`/`whenToUse` and all four locales no longer claim Safari as a connectable browser: this package ships no signed Safari app and no store entry, the settings page already hides the Safari card, so an agent following the old text would have driven users into an install that cannot complete. Safari implementation, pairing, the build script and the README/Manual notes are unchanged; only the overstatement is removed, and the Manual now says explicitly that Safari cannot be installed from this package.

0.3.10 closes two credential-exposure findings. Tab URLs used to be returned verbatim, so a tab sitting on an OAuth callback, password reset or magic link handed `?code=…` or `#access_token=…` straight to the model; the public-address check and host filter did not remove them. A shared `redactUrl` now masks credential-named query parameters and long opaque token values, masks a fragment only when it carries `key=value` data (a plain route fragment such as `#/home` is kept so tabs stay identifiable), and is applied both when the extension builds a tab row and as the bridge's last gate before any result reaches the model — including read and navigation results, not just tab lists. Second, sensitive-field detection matched `autocomplete` exactly, so real checkout and OTP markup (`autocomplete="section-checkout billing cc-number"`) slipped through and stayed visible as refs and typable; detection now token-matches the standard keyword list (`cc-number`, `cc-csc`, `cc-exp*`, `one-time-code`, `current-password`, `new-password`, `type=password`, `type=hidden`). Both tool contracts and all four locales were updated with the new behaviour. Regression coverage: a policy unit test for `redactUrl` (masked code/state/token/fragment, preserved `q=cats` and `#/home`, unchanged unparsable input) and two real-Chromium checks — the fixture now carries multi-token card/OTP fields that must be refused and absent from snapshots, and a callback tab with `code`/`state`/fragment tokens must list with the credentials removed while still being listed. Both new Chromium checks fail against the pre-fix build (`an OAuth code must never reach the model`).

0.3.11 completes that sanitizer. The first exit gate only covered the page URL and tab rows, but content reads also return page links, so a link containing a reset token or magic link still reached the model. The gate now covers every URL-bearing shape — page URL, tab rows, `links[].url`, and any extracted field value that is itself an http(s) URL (field names are caller-chosen, so they cannot be matched by key). Test placeholders in the fixture and tests were also switched to obvious fake UUIDs so no credential-shaped literal remains in the repository. Regression coverage: the fixture carries a `/reset?token=…` link, and a content read must still list it while the token is absent and ordinary links stay usable; removing just the links branch reproduces the failure (`a magic-link token in a page link must never reach the model`).

0.3.12 widens both boundaries. Credentials in password-reset and magic links usually sit in a path segment (`/reset/<token>`, `#/verify/<token>`), which the query/fragment sanitizer never inspected, so those URLs still reached the model while the contract claimed magic links were redacted. Segmentation now masks a token-like segment (>=16 chars, punctuation-free, contains a digit) only when it follows a credential-context word such as reset/verify/invite/auth, which keeps ordinary deep paths intact: `/commit/<sha>`, `/user/12345`, `/reset-password/success` and `/notifications/mentions` are unchanged in the unit test. Separately, field detection relied on standard `autocomplete`, so `<input name="card-number">` or `<input name="otp">` with no `autocomplete` stayed visible as refs and typable. Detection is now conservative: `type`, multi-token `autocomplete`, and the element's own naming (name/id/placeholder/aria-label/data-testid, camelCase- and separator-aware) all feed one predicate used by snapshot, extract and act. The naming rule is scoped to form-like elements, so a button or link that merely mentions a card stays visible and actionable (covered by an assertion). Fixture and assertions cover both: a `/reset/<fake-uuid>` link must list with the token absent, and unlabeled-by-autocomplete `otp`/`card-number` fields must return `SENSITIVE_FIELD` and stay out of snapshots. Reverting only the naming clause reproduces `undefined` instead of `SENSITIVE_FIELD`; reverting only the path rule reproduces the path-segment assertion failure.

0.3.13 clears URL userinfo. A page-supplied link or extracted `href` can be `https://user:password@example.test/`; task URLs are rejected by `check`, but page content never passes through it, and `redactUrl` only rewrote query, fragment and path, so Basic Auth credentials in a link reached the model. The sanitizer now strips `username`/`password` (verified to yield `https://example.test/private`), and the tool contract lists userinfo alongside the other redacted forms. Coverage: a unit assertion on the parsed result plus a fixture link carrying userinfo, asserted absent from a content read. Both fail against the pre-fix sanitizer.

0.3.14 closes a percent-encoding bypass and bounds the payload. A reset/magic-link token containing an encoded character (`/reset/Abc%2F1234567890`) kept its `%2F` in `pathname`, so the segment charset test judged it a normal path word and returned the whole credential; segments are now decoded before the token test (an all-digit token still matches, so decoding does not require a letter). Separately, `document.title` and every `links[].url` were unbounded: the fixture page now returns a 600000-character title and a 120000-character href, which exceeds the bridge's 512000-byte request limit, so the extension discarded the result and the caller waited out a 45-second `BROWSER_TIMEOUT`. Titles are capped at 300 characters, link URLs at 2048 with a 20000-character link budget, and the response sets `truncated` when a title, link or text is cut. Coverage: unit assertions for the encoded segment in both path and fragment, and a real-Chromium read of the oversized page that must return `ok` with a bounded title and `truncated:true`. Reverting only the decode yields the encoded-token assertion failure; reverting only the bounds reproduces `BROWSER_TIMEOUT` after 45s.

0.3.15 makes sensitivity follow real editability. The naming rule was gated on the literal selector `[contenteditable=true]`, but `contenteditable=""` and `contenteditable="plaintext-only"` are editable too, so a `<div contenteditable role="textbox" name="otp">` was judged a normal field, appeared in snapshots through `role=textbox`, and was accepted by the `type` branch (which already used `el.isContentEditable`). The predicate now uses `el.matches('input,textarea,select') || el.isContentEditable`, so the sensitivity check and the action branch agree, and the snapshot selector enumerates `[contenteditable]` rather than only the literal `true`. Coverage: the fixture carries an empty-attribute OTP region and a `plaintext-only` card region, both of which must return `SENSITIVE_FIELD` and stay out of snapshots; restoring the literal selector reproduces `undefined` instead of `SENSITIVE_FIELD`.

0.3.16 fixes the order of redaction and truncation, and replaces the encoding-chasing heuristics with one normalized rule. Links used to be cut to 2048 characters in the injected function before the bridge redacted them, so a page could place a credential across the cut and leak its prefix; the transfer cap is now applied to the redacted string, in the service worker where the policy module is available. The injected function never cuts a URL at all: a link longer than 8192 characters or beyond a 200000-character page budget is dropped whole, which bounds the payload without ever splitting a credential. On the sanitizer side, a percent-encoded context word, a double-encoded token and an encoded `=` in a fragment each used to evade a single-pass, charset-based check; every judgement now runs on a bounded, repeatedly decoded form (up to four passes) and a credential is identified by length alone after a context word, because a charset heuristic is exactly what repeated encoding kept defeating. Coverage: a fixture link places a credential so that a 2048-character cut would retain its first 12 characters, asserted absent; unit assertions cover an encoded token, an encoded context word, a double-encoded token and an encoded fragment key/value. Truncating before redaction reproduces `truncation must not expose a credential prefix`; disabling normalization fails the encoded-token assertions. Test placeholders are fake UUIDs only, as the fixture rule requires.

0.3.17 stops text dumps from returning a value held in a region that is already treated as sensitive. `password`, `autocomplete` and naming detection excluded such elements from snapshot refs and from `extract`, but `text`, `content` and the snapshot text field serialized `root.innerText` unfiltered, so an OTP or card value inside a `contenteditable` region was returned even though the field itself was hidden. Text is now read from a clone with the sensitive descendants removed; the clone is only built when the region actually contains one, and ordinary text is unchanged. Coverage: the fixture's named OTP region now carries a value, asserted absent from `content`, `text` and snapshot text while ordinary page text still appears. Restoring the unfiltered read reproduces `sensitive contenteditable text must not be returned`.

0.3.18 closes two gaps in that sanitizer. The transfer cap shortened a link without marking it, so a URL between 2049 and 8192 characters came back silently cut while the contract promised `truncated:true` marks cuts; the flag is now set whenever the cap actually shortens the redacted URL. And the text scrubber only looked at descendants, so targeting the sensitive region itself with `selector` returned its unfiltered `innerText`; the root is now checked too and a sensitive root yields no text. Coverage: a `long.test` page whose single link has a 2500-character path must report `truncated:true` with every returned URL within the cap, and reading `#otp-region` directly must return no credential. Removing the flag reproduces `a capped link URL must set truncated`; removing the root check reproduces `targeting a sensitive region directly must return no credential`.

0.3.19 fixes two more output boundaries. The sensitive-region scrubber read text from a detached clone, and a detached `innerText` falls back to textContent, so `display:none` or script content leaked into the text whenever the page also had a sensitive field; the subtraction now happens on the live tree by briefly detaching the sensitive subtrees, reading rendered text, and restoring them synchronously in reverse order, so rendered semantics are preserved and page scripts never observe the gap. Separately, the snapshot text cap cut at 6000 characters without setting `truncated`, so an agent could read a clipped body as complete; the flag is now set when that cap applies. Coverage: the fixture carries a `display:none` marker that must stay out of the text, and a `long.test` snapshot with a 7000-character body must report `truncated:true`. Restoring the clone-based read reproduces `hidden content must not be returned when a sensitive region is filtered`; removing the flag reproduces `a capped snapshot text must set truncated`.

0.3.20 stops reading from mutating the page. Briefly detaching the sensitive subtrees fixed the hidden-content leak but still touched the live DOM: a custom element fired `disconnectedCallback`/`connectedCallback` and a page `MutationObserver` recorded the change, so a "read" was observable as a write. Text is now extracted with a `TreeWalker` over the live tree that skips non-rendered subtrees (`display:none`, `visibility:hidden`, `hidden`, script/style/template) and sensitive elements, walking at most the requested length; nothing is inserted, removed or reordered. Coverage: the fixture defines a custom element with lifecycle counters plus a `MutationObserver`, and a text read must return the sensitive value neither and leave both counters at zero. Restoring the detach-based implementation reproduces `a read must not fire custom element lifecycle callbacks`.

0.3.21 moves `extract` onto the same rendered-text path. Attribute-less extract fields fell back to `textContent` when `innerText` was empty, so a visible wrapper whose children are all `display:none` or script returned hidden data such as a CSRF value; fields now read through the same TreeWalker-based extraction as `content` and `text`, and hidden descendants are skipped there too. Coverage: a fixture wrapper containing only a hidden span must yield nothing through extract, while an ordinary element still returns its rendered text unchanged. Restoring the `textContent` fallback reproduces `extract must not return hidden descendants`.

0.3.22 restores rendered-text fidelity in the filtered path. The first TreeWalker collapsed every text node separately and joined with a space, so `<span>A</span><span>B</span>` became `A B` and `<br>`/block breaks disappeared; it also rejected a `visibility:hidden` subtree outright, dropping descendants that explicitly restore `visibility:visible`. A region with no sensitive descendant now returns `innerText` untouched (exact), and only a region that actually contains one is walked: adjacent inline runs join with nothing, a differing nearest block ancestor or `<br>` emits a line break, `white-space: pre` keeps its whitespace, and visibility is judged per text node so a re-shown descendant survives while hidden text stays excluded. Coverage: fixture probes for `AB`, block breaks, `<br>`, and a re-shown span; the previous implementation reproduces `adjacent inline runs must not gain a space`.

0.3.23 also rejects a non-rendered root. A `TreeWalker` never runs its filter on the root it is given, so a `selector` that matched a `display:none` wrapper (or an element under a hidden ancestor) fell through to `innerText`, which on a non-rendered node degrades to `textContent` and returned hidden values. The root is now checked with `checkVisibility()` (display:none on itself or an ancestor) before any text is produced; a `visibility:hidden` root is deliberately still handled by `innerText`, because that keeps descendants which restore `visibility:visible`. Coverage: a `display:none` wrapper probed through both `text` and `extract` must return nothing; removing the check reproduces `a display:none root must not return its text`.

0.3.24 fixes two fidelity regressions in the filtered path. A whitespace-only text node was skipped outright, so `<span>Signed</span> <span>in</span>` came back as `Signedin`; such a run is now kept as a separator between inline content and cleaned up at block boundaries, so `Signed in` survives while block breaks stay tidy. And the root check used `checkVisibility()`, which reports false for a `display:contents` wrapper even though its children render; non-rendered is now computed from `display:none` on the element or an ancestor, so a `display:contents` wrapper is read normally. Coverage: fixture probes for `Signed in` and for a `display:contents` wrapper read through `text`. Restoring the whitespace skip reproduces `a visible inline space must be preserved`; restoring the `checkVisibility()` check reproduces `a display:contents wrapper must still be readable`.

0.3.25 replaces the per-property visibility chasing with one conservative predicate. `content-visibility:hidden` keeps `display:block` and `visibility:visible` while not rendering its contents, so a hidden verification code or private text inside such a subtree was still returned. There is now a single `notRendered` rule — the element or an ancestor has `display:none`, or `content-visibility` is `hidden` (or `auto` and currently skipped) — used for the root, while the walker only needs each element's own state because a suppressed ancestor is already rejected. `display:contents` stays readable, since such a wrapper has no box of its own but its children render. Coverage: a `content-visibility:hidden` fixture probe must stay out of the text; removing the check reproduces `content-visibility:hidden content must stay excluded`.

0.3.26 removes the Chrome-version dependency from that rule. The `auto` case used `checkVisibility({contentVisibilityAuto:true})`, an option a Chrome 120 engine ignores while the extension still declares `minimum_chrome_version: 120`, so skipped off-screen content could still be returned there. It now asks the browser's own rendering-aware `innerText`: an `auto` element that has text content but renders none of it is skipped. That uses no version-dependent option, needs no minimum-version bump, and is evaluated only for `auto`/`hidden` elements so the cost stays bounded. Coverage: a `cv.test` page carries a password field so the filtered path runs, with an on-screen `content-visibility:auto` element that must stay readable and a below-the-fold one that must stay excluded; removing the `auto` rule reproduces `engine-skipped content-visibility:auto content must stay excluded`.

0.3.27 applies the redact-then-cap rule to the last two boundaries. `extract` cut every value to the remaining `maxChars` before the bridge redacted it, so when the budget left only a short prefix of a reset token the path redactor no longer recognised it; URL attribute values (`href`/`src`) now travel whole and are only dropped when longer than the hard cap, so redaction always sees the complete string, while text values keep the budget cut. And a content read that stopped at the requested link count returned `truncated:false`, so a caller could not tell "the page had these links" from "the list was cut"; the count branch now sets the flag. Coverage: an extract of a long-labelled link whose token would previously be cut short, and a `links.test` page read at `limit:2` (must report truncation) versus `limit:10` (must not). Removing the URL branch reproduces `a credential URL must be redacted before any budget cut`; removing the count flag reproduces `a count-limited link list must set truncated`.

0.3.28 fixes two consequences of that change. Keeping a URL whole let it subtract from `remaining` without a floor, so a later text field saw a negative budget and `slice(0, negative)` returned text from the *end* of the string — the exact opposite of the intended cut; an over-budget URL is now dropped whole instead of spending the budget, and the text clamp is floored at zero. Separately, the link-count check ran before the `http(s)` eligibility filter, so a page whose last `http` link exactly filled `limit` and then offered only `mailto:`/`tel:` links was reported as truncated; eligibility is now tested first. Coverage: an extract ordering a long label before an over-budget URL and a text field after it (the field must stay within the remaining budget), and a `links.test` page read at `limit:4` with trailing non-http links (must not report truncation). Reverting either change fails those assertions.

0.3.29 keeps extract URL values inside the declared per-value limit. After the URL was made to travel whole, its only remaining bounds were the 8192 hard cap and the total budget, so a 4001–6000 character `href` was returned even though `ghost.json` declares each field value at most 4000 characters. A URL value is now dropped whole when it exceeds 4000 (or the remaining budget) and the result reports `truncated:true`, so the declared limit holds without ever cutting a URL before redaction. Coverage: a fixture link with a 4100-character URL must come back as `null` with `truncated:true`; restoring the 8192-only cap reproduces `a URL over the declared 4000-character value limit is dropped`.

0.3.30 enforces that limit on the redacted string. The extension checked length before the bridge redacted, but masking a short credential lengthens the value (`code=x` becomes `code=REDACTED`), so a URL just under 4000 could be returned overflowing the declared limit. The result exit now re-checks the limit after redaction and drops an over-long value whole, marking the result truncated. Coverage: a fixture URL padded to just under the limit carrying `code=x` must come back as `null` with `truncated:true`; removing the post-redaction check reproduces `a URL that grows past the limit during redaction is dropped`.

0.3.31 widens credential matching instead of listing key names, and bounds the page URL. Query keys are now judged per word, so composite names such as `reset_token` or `magic_link_token` are masked even when the value is short, and a parameter whose value is itself a URL or path is analysed recursively (`?next=%2Freset%2F<token>`). Separately, a redirect or `history.replaceState` can stretch the page URL far past the bridge's request limit, which used to make the result unpostable: the URL sent for authorization, the URL handed to the injected function, and the URL in the result are each bounded, and the injected navigation check compares the bounded prefix rather than the whole string. Coverage: unit assertions for the composite keys, the nested URL and an untouched `?page=2&sort=name`; a `pageurl.test` page that rewrites itself to a 600000-character path must read successfully with a URL within 8192 characters. Reverting the caps reproduces `BROWSER_TIMEOUT` on that read.

0.3.32 restores exact page identity. Bounding the URL handed to the injected function had been done by comparing a prefix, which also accepted a same-document navigation to a URL sharing that prefix; the injected code now fetches the exact target URL from the worker over a message and requires `location.href` to match it fully. The URL is deliberately not passed as an `executeScript` argument (that never settled for a very long URL) nor read from a capped copy. Coverage: the whole existing Chromium suite runs through this path, including the `pageurl.test` read whose URL is 600000 characters, and the redirect-denial case that depends on the identity check.

0.3.33 makes sensitivity follow the editing host. Naming was read from the element itself, so a child span of `<div contenteditable name="otp">` was judged ordinary while the host was protected: `extract` could return the code and `type` could accept the child. Sensitivity now resolves the nearest `[contenteditable]` ancestor-or-self and applies the naming rule to that host, so reading, snapshots and interactions all inherit the boundary. Coverage: the fixture's OTP value now sits inside a nested span, which must neither be readable through `extract` nor accept `type`; restoring own-attribute-only detection fails those assertions.

0.3.34 keeps that boundary across nesting. Resolving only the nearest `[contenteditable]` let an inner unnamed region, or a `contenteditable="false"` node, mask an outer host named like a credential, so its descendants were readable and typable again. Sensitivity now walks the entire ancestor chain and treats the element as sensitive when any ancestor-or-self is an editable host with a credential name (the unused `isField` helper is gone). Coverage: the fixture's OTP host now contains both a `contenteditable="false"` span and an unnamed inner editable region holding values, neither of which may be read through `extract` or accept `type`; restoring the nearest-host lookup fails those assertions.

0.3.35 applies the same inheritance rule to the text projections and corrects the installation wording. The root guard still required the root itself to match `TEXT_SCOPE`, so `mode:"text"` with `selector` on a plain span inside a sensitive editing host returned the credential through the exact-`innerText` path; the guard now uses the shared sensitivity rule, so every projection inherits the same boundary. On installation: the previous note promised "no unzip or directory selection needed", but a dropped ZIP is accepted only where the build and policy allow it and that path is not verified on every build, so the note, the `browser_status` instructions and the Manual now say a refusal is expected and point at Load unpacked on the bundled directory, which also needs no manual unzip. Coverage: a text-mode read of the nested span must not return the value; reverting the guard fails that assertion.

0.3.36 stops the link scan at the requested count. The loop materialised and visibility-filtered every anchor first, so a page with tens of thousands of links paid a full layout sweep even for `limit:1`; eligibility, visibility and the count are now checked in that order per candidate and the loop exits as soon as the limit is met. Coverage: a 20000-link fixture page read at `limit:1` must return exactly one link and report truncation. This is a structural change — at that size the previous scan is not slow enough for a timing threshold to be discriminating, so none is asserted.

The official `.cindy` package does not include a ZIP installer. Local contributor builds may generate a ZIP for development checks, but that archive is not part of the plugin's installation flow; use the bundled directory fallback when the store is unavailable. Browser developer-mode/policy requirements still apply, and this is not a store-signed release or an automatic-update promise. A self-packed CRX may be blocked rather than merely showing a dismissible warning.

Provisioning retains an empty staged audience. The Chrome Web Store listing is already public; repository maintenance and the new package submission are tracked separately. The four HEAD-based package-contract tests also passed against the committed snapshot containing the new plugin and provisioning entry.

Review regressions: public hostname served by a real loopback fixture returns no DOM/title; positive fixture IPs are simulated at the browser API boundary in the isolated Chromium suite. Navigation/reload identity, late responses and unknown address paths are covered by unit tests.

### 0.4.11: Chrome Web Store installation path

The published Chrome Web Store listing is now the normal Chrome installation route. Plugin settings opens the listing, then verifies the live extension handshake when the user returns. Directory loading is the only developer fallback included in the plugin package; local ZIP generation remains a contributor-only build step. The Chrome store package uses version 0.4.13; the store requires a higher version for every update.

## Runtime source evidence

`node/worker.cjs` is the reviewed first-party source entry, shipped byte-for-byte without transpilation or a separate generated/vendor copy. Its dependency graph is `worker.cjs` → `node:readline`, `node/bridge.cjs`, `node/installation.cjs`, `extension/policy.js` and `extension/learning-core.js`; these require only Node built-ins and the bundled manifest/distribution JSON. There is no external package name/version or upstream binary to reconstruct. `.github/scripts/package-plugin.sh my-browser <output.cindy>` packages the committed source; compare the extracted entry with `git show HEAD:my-browser/node/worker.cjs` to verify provenance.

Network/launch inventory: the worker creates only a loopback HTTP listener on 18810–18819; the extension polls those exact ports. Website navigation is HTTP(S) for the requested browser task. Installation opens fixed extension-manager URLs, bundled files, or configured store URLs validated against `chromewebstore.google.com`, `microsoftedge.microsoft.com`, `apps.apple.com`; the Chrome store URL is configured; Edge and Safari store routes remain unset. Installation/signature checks use fixed executables and argv, not shell commands. Source inspection found no eval/Function/string-code execution or Math.random; the browser extension keeps a non-exportable WebCrypto identity key in IndexedDB and signs bridge challenges for paired learning access.

Status tool output explicitly selects connection and installation fields; local paths, policy and pairing-origin details stay in the settings response. Extract attributes are limited to href/src/datetime/title/alt/aria-label/role before dispatch. Arbitrary token attributes are rejected, but site text and links can still contain private information.

Read failures after starting navigation report `execution: unknown`: the website may already have received the visit. A lost acknowledged read also reports unknown; jobs that expire before acknowledgement remain not executed.

0.3.37 applies the extraction character budget at the Node result exit after URL redaction, shared across all fields and records. Over-budget URLs are omitted whole; ordinary text uses the remaining budget. Truncation is reported. HTTP regression tests cover single/multiple records, default/custom budgets and caller-defined field names.

0.3.38 invalidates affected acknowledged jobs on revocation (unknown outcome), including their authorized redirect destination, and rechecks authorization from the injected document before returning its target. A DOM action already past that final check may still finish; revocation cannot roll back an executed action.

0.3.39 checks both original and redirected URLs on revocation. Once the injected document has obtained its final dispatch permission, saving a revocation waits for completion and discards the result. A disconnected or timed-out dispatch returns an unconfirmed outcome; repeated saves cannot turn that uncertainty into success. Already executed effects cannot be rolled back.

0.3.40 separates uncertain dispatch history from the 16 live-job slots. At most 128 compact records retain authorization metadata, not interaction payloads. Overflow keeps a conservative uncertainty flag. Applied permissions permit fresh authorized work even while an earlier action remains unconfirmed; saving permissions still reports uncertainty.

0.3.41 distinguishes applied permissions from uncertain earlier actions: saving an applied policy succeeds with an explicit warning, updates the settings baseline and clears unsaved changes. It does not claim the earlier action completed. Text, content, snapshot and link projections share one sensitive-subtree walk, so a named credential descendant inside an unnamed editing host is not returned via innerText.

0.3.42 lets `remove` and the settings chips delete a saved `interact.block` exclusion. Upgrade leftovers could not be cleared before: `P.check` still denied the site, and the settings page only rendered the list as text. Removing an exclusion still requires confirmation.

0.3.43 redacts a credential that shares a path segment with a reset/verify context word (`/verify-<token>`, `/reset-token-<id>`). Ordinary context-only segments such as `/reset-password/success` stay intact. A KV save that the worker does not confirm still updates the settings baseline so the next save is not blocked by `POLICY_CHANGED`.

0.3.44 keeps descriptive same-segment paths. A remainder sharing a context word is masked only when it is long and contains a digit, so `/login-account-settings-tab-details` stays identifiable while UUID/reset tokens are still redacted.

0.3.45 honors `maxChars` on snapshot text, scopes default `from` readiness to the selected extract region, and lets a single already-saved long domain be unblocked instead of failing `TOO_MANY_GRANTS`.

0.3.46 also masks a long alphabetic token sharing a context segment (`/verify-abcdefghijklmnop`) while keeping multi-word descriptive slugs.

0.3.47 treats the leftover after a same-segment context word as one credential string, so hyphenated alphabetic tokens (`/verify-abcdefghijkl-mnopqrstuv`) are masked without enumerating shapes.

0.4.0 reports local `browser_act` validation failures as `not_executed`. Only worker transport failures after an act request remain `unknown`.

## 0.4.0 verification and dependency review

2026-10-06: 77 targeted/localization/provisioning/workflow tests passed. Isolated Chromium control and learning suites passed separately. Learning tests exercise the actual extension, bridge, DOM and local OCR/PDF engines, with explicit model/Library fixtures; this is not installed Cindy, real model billing/permission, or public video-site validation. Screenshots cover light/dark reading and Library, plus PDF.

PDF.js uses the official legacy build and `isEvalSupported:false`. Only user-selected local PDFs are opened; its Worker, CMaps, fonts and WASM resolve inside the package. Tesseract uses bundled workers, core and language files with persistent OCR cache disabled, never the default CDN. Extension CSP enables local WASM, not remote scripts or `unsafe-eval`. Unmodified Tesseract Core reads `navigator.languages` solely to build Emscripten C-runtime LANG; it does not select the UI or user-chosen OCR language. The localization check permits only that exact expression in that SHA-256-pinned vendor file and continues checking all other reads.

Upstream packages contain unused Node/download/dynamic-execution branches. No provider credentials, arbitrary remote document URL or server execution entry is exposed to them. Sources, npm SHA-512 integrity and full licenses are recorded in `THIRD-PARTY-LICENSES.txt`.

## 0.4.2 subtitle workflow fix

Opening Subtitles now reads and translates automatically, starting near the playhead; delayed captions and imported SRT/VTT continue without refreshing the page or pressing Translate. Invalid model formatting or item counts get one automatic repair attempt. If that fails, original and completed lines remain with an inline retry action; the selected model is never silently changed. Closing the panel or cancelling stops translation.

Reloading the same URL in the same tab restores subtitle mode. Explicit close, changing modes, or navigating elsewhere clears that choice. This state lives only in extension session storage, and resumed learning still uses the existing site and document authorization checks.

## 0.4.3 in-player bilingual subtitles

Subtitles are injected into the YouTube player: original above translation, on a content-sized translucent background. They follow playback, seeking, player resizing and fullscreen; the right floating panel is no longer the default subtitle surface. Language, repeat, import, export, transcript and saving remain in the in-player Subtitle settings.

The YouTube caption container is hidden only while a current injected caption is available. Closing, switching modes or leaving the page restores original visibility and HTML5 track modes; replacement caption containers are handled too. Extension 0.4.3 can connect to plugin 0.4.2, so this display fix does not require a simultaneous host plugin upgrade. Isolated Chromium validates player/timeline fixtures, not the user's live YouTube video.

## 0.4.4 Full-transcript semantic segmentation

YouTube now loads the complete transcript before removing repeated rolling fragments and jointly regrouping and translating coherent clauses. Long videos use bounded windows with surrounding context, prioritizing the current playback position. HTML5 tracks and imported SRT/VTT use the same pipeline.

The model supplies word-index ranges and translations only. Code reconstructs the original text and validates complete, ordered coverage, pause/speaker boundaries and caption length. Display timing uses JSON3 word offsets where present, otherwise estimates within original cue bounds, then adjusts ending times for readability without overlap (maximum 8.5 seconds). This is not audio forced alignment and cannot guarantee word-accurate sync when source timing is wrong. Invalid output gets one repair attempt; missing translations are never silently discarded.

**Both the Chrome extension and Cindy Chrome plugin need version 0.4.4 for semantic segmentation.** The new host retains older extension support. A new extension connected to an old host shows an update message instead of sending an unsupported operation; normal browser control stays compatible.

Validation uses isolated Chromium with the actual extension and bridge, fixture media and explicit model responses: five source fragments become two bilingual captions; playback, fullscreen and retry work; the complete YouTube JSON3 is fetched even when a partial native track exists. The user's actual video and selected model have not been validated in this environment.

## 0.4.5 Subtitle recovery and accurate version reporting

Fixes the 0.4.4 behavior where one invalid segment stopped the entire subtitle workflow after the model had returned content. Format/index repair now includes the specific reason. A short caption can use direct translation without model-generated word indices. Larger failed passages are split near pauses/punctuation and retried with surrounding context; completed captions stay intact and original text remains visible while translation is unavailable. Manual retry targets unfinished passages only. Recovery is bounded to eight splits and four levels per original window; two persistently failing passages stop automatic model calls with an actionable reason. The chosen model, word coverage and overlap checks are preserved.

Errors distinguish structure, coverage, missing translation, pause boundaries, duration and text length, without logging model/page content. Connection `version` is now the explicitly reported installed extension version; compatibility negotiation is separately reported as `protocolVersion`. Older extensions without installation-version reporting return `null` instead of a misleading installation number.

Both the Cindy plugin and Chrome extension are packaged as 0.4.5. Targeted tests and isolated Chromium verify recovery from invalid groups in valid JSON, retention of completed captions, original-text display, retry of unfinished passages, cancellation and compatibility. Model responses and website data are explicit fixtures; the user's live video and configured model remain unverified.

## 0.4.6 Whole-transcript editing and preparation ahead of playback

The full transcript is collected and standalone arrow/music formatting markers are removed. Consecutive text pages are read in full to build an accumulated editorial brief covering names, terminology, argument flow and tone; later pages are not silently discarded. Continuous long passages then use this brief and surrounding context to reconstruct faithful polished source prose, translate naturally and map readable viewing captions to source-word timing. Punctuation, capitalization, meaningless stutters and formatting noise may be cleaned; facts, negation, jokes and intentional emphasis must remain. Displayed source text no longer has to be a verbatim word concatenation. Older subtitle clients retain their existing contract.

Two workers prepare adjacent passages, each bounded to 360 words and a text-size limit. Initial playback and seeks wait for at least 45 seconds of prepared coverage at the current playback speed, or all remaining content. During playback, preparation below three seconds triggers buffering rather than allowing untranslated playback. The rest of the transcript continues preparing in the background. Only pauses owned by subtitle buffering are auto-resumed; user pauses and sentence-end pause remain respected, and closing subtitles releases their owned pause. Display gaps of at most 0.7 seconds can join, while genuine longer pauses remain.

Subtitle settings now include a paragraph-based Read transcript view with cleaned source and translation as preparation progresses. Both the extension and host plugin require 0.4.6 for this workflow. Isolated Chromium with deliberately delayed model fixtures verifies concurrent preparation, playback after the first long passage, buffering when seeking into unfinished content and the prose view. Targeted tests cover complete transcript pagination, word anchors, cleanup, playback rate, user pauses and closing recovery. The user's live video and configured model have not yet been verified.

### 0.4.7: JSON3 interview timing and speaker-aware editing

A real 66-minute YouTube interview exposed overlapping display holds, newline append events, explicit speaker flags and inline laughter. JSON3 parsing now preserves word offsets and speaker flags, removes speaker arrows before distributing time, caps the final text span at the next speech event, and keeps genuine repeated speech. Inline sound descriptions no longer imply a new speaker in editorial mode.

Long passages still share the full-video brief and prepare concurrently. The host groups true speaker/pause turns into one editorial request; the model returns cleaned bilingual captions per turn without word indices. Monotonic source-word alignment determines timing. Successful turns are cached and only failed turns are repaired; split recovery retains the same contextual brief. Actual transcript parsing/alignment and isolated Chromium tests passed. The current provider's live generation and installed-video playback require separate validation; package generation does not mean installation or that live validation passed.

### 0.4.8: incremental preparation without a whole-video model pass

Read the transcript once, then translate near the playhead immediately. Each editorial window is capped at 180 words / roughly 45 seconds. Two workers prepare the current and next passages, with a 90-second look-ahead window that advances during playback; they do not translate distant future or past passages by default. Title, opening text, surrounding source and recently prepared bilingual wording supply context without a blocking full-document model analysis. Playback can begin with 15 seconds ready. Seeking outside pending work cancels obsolete requests and prioritizes the new position. The previous full-document operation remains supported for older extensions.

Verified with the supplied real transcript and isolated Chromium slow-model/seek tests. These checks do not attest installed playback with the configured live model.

### 0.4.9: compact reading and player controls

The extension icon opens a 336 px reading panel on ordinary pages and player settings on YouTube. Captions start automatically on YouTube without opening the panel. The 292 px player menu follows fullscreen, supports four display modes, independent video language and subtitle size, and remembers preferences. Original-only and off stop translation requests. Additional language entries are explicitly experimental, not a promise that a model supports 185 languages. Model settings identifies the actual route in Cindy and provides an app link; it does not claim a model-settings deep link or a verified model language list.

Preparation remains incremental: the current passage and its successor run concurrently, within the existing look-ahead window. No full-video model prepass is reintroduced. Same-document YouTube navigation uses the live URL plus document/origin identity; old-route requests still cancel. Browser control, pairing, site grants and existing saved data are retained. Both the Cindy plugin and Chrome extension are 0.4.9; unpacked Chrome installations must reload the updated extension directory and existing tabs once. That update step is not a subtitle workflow requirement.

Validation uses an isolated real Chromium extension, bridge and local PDF/OCR components, with fixture pages and model responses. It covers automatic/SPA video startup, persisted preferences, fullscreen, four modes, independent languages, buffer/seek, bounded failure recovery and read-only mode, alongside existing browser-control regressions. This is not an installed Cindy or live YouTube/provider acceptance claim. Light and dark panels were inspected from rendered screenshots. No new third-party dependencies or model credential storage were added.

### 0.4.10: report failures without guessing the cause

Unclassified errors no longer tell users to check their Cindy connection. Model/internal failures, permission denials, concurrency limits, invalid parameters, missing captions and actual bridge failures have distinct messages, with the returned error code visible. Unknown free-form exception text is not exposed in the UI. Timeout wording refers to retrying unfinished translation, not resubmitting a transaction. This fixes misleading diagnosis; it does not claim to resolve an unknown remote machine's underlying failure or increase the host's model timeout.

0.4.10 also hardens recovery without changing the version again:
- The listener tries the ten compatible loopback ports (`18810–18819`). Discovery probes those fixed ports; generic HTTP services are never accepted. Occupancy, listen denial, pairing and compatibility failures remain distinct. No firewall changes or permission bypass are performed.
- Only learning start/result transport failures get two bounded retries, using the same request id and session. Browser actions are never replayed. A changed bridge session invalidates the old request.
- At most two model calls run across all profiles. The queue is bounded to eight and 30 seconds; cancellation cannot free an upstream call before it finishes, and cancelled queued calls never dispatch. The outer learning deadline is five minutes (three legacy repair calls plus bounded queues); the Host's individual model timeout remains unchanged, and results expire after five and a half minutes.
- Transient subtitle failures retry with bounded backoff; a first timeout splits a passage once. Completed passages remain. Exhausted or permanent failures release only pauses introduced by Cindy, keeping manual pauses intact. Caption reads cannot overlap.
- Reader/PDF results are scoped to their document and translation attempt, preventing slow old files or repeated translations from overwriting the latest view.

Verification uses isolated Chromium with the actual extension, bridge, PDF and OCR code; model and website inputs are fixtures. It includes occupied-port recovery, permission-denied listener simulation, lost result polls, cancellation/concurrency, seek buffering, model failures and stale PDF completion. This is not validation of a coworker's environment or live provider availability, and the rebuilt package has not been installed into the running Cindy application.

### 0.4.10: subtitle progress and persistent cache

A compact in-player progress card reports the completed share of source words, completed passages, prepared coverage ahead, active video range, elapsed stage time and processing stage. Cache reads, queueing, waiting for previous model requests, model response, timeline validation and cache writes have distinct states. Elapsed time never invents model-generation percentages. Finished progress follows the player controls; errors keep their stage and retry action visible.

Validated bilingual captions are cached incrementally in the declared plugin Library at `browser/subtitles/<hash>.json`, keyed by video and target language; browser profiles share them. Reopening a video or restarting the plugin can reuse it; changed source text or timing misses the cache. Each file is limited to 8 MB. Unavailable, corrupt or full storage keeps the current translation with an explicit persistence warning; corrupt files are not automatically overwritten. Internal files are JSON, and existing SRT export remains available. More → Clear this video's cache and translate again clears the current video and target language, for example after choosing another model. Already-running writes cannot restore entries from before that clear.

The former background short-text path could not cancel a dispatched request. It has been replaced by the ordinary task execution path described below.

Both packages remain 0.4.10; full progress and persistence require updating the Cindy plugin and Chrome extension. Targeted tests cover restart reuse, isolation, corrupt/full storage, clear-versus-stale-write protection, timeout stages and old calls occupying slots. Isolated Chromium verifies the actual extension/bridge progress and light/dark rendering using fixture model responses. The package has not been installed into the running Cindy, and these checks do not establish live model latency.

### 0.4.10: translation runs in one visible task

Browser translation now uses the existing public `cindy.tasks` APIs only: create/get/send/getRun/readMessages/cancel. There is no client patch, new Host API, `oneshot_control`, log-only session, or separate harness tunnel. A single visible **Browser translation** task is persisted in plugin KV and reused across videos, passages and plugin restarts. Its real user-facing requests and agent replies remain in ordinary task history. Model and reasoning settings belong to that task; no synthetic per-request model settings are advertised.

Requests are serialized into this one task. Playback uses ready captions while subsequent passages are prepared ahead. Requests waiting inside the plugin are checked for cancellation before dispatch; a new video cancels the old owned run before its next request is sent. Pending request keys/input/revisions are persisted before submission. Unknown delivery is reconciled with the exact same key, not retried as a new run. A plugin restart first settles/cancels its stored unfinished run. A user-archived/deleted task is not silently replaced. Task completion must reference the exact outputMessageId; the plugin never treats the most recent assistant message as the result of an unrelated request.

The existing incremental Library cache remains. Playback progress describes actual task phases, not guessed model-token progress. Public API failures are reported explicitly without falling back to background short-text calls or requiring a new client API. Final production playback must be checked with the updated plugin on an installed Cindy build; fixture tests alone do not prove live provider behavior.

After an extension reload, stale page scripts stop URL polling and event listeners, remove Cindy panels and overlays, and restore native captions. Synchronous invalid-context errors no longer repeat. Refresh already-open pages once to load the new script. Temporary messaging failures do not disable a valid extension context.

A reconciling task status during startup is polled against the same run within the existing deadline; it does not immediately fail or cancel the run to start prefetch. Public history replies support JSON objects as well as strings and text blocks, still matched by outputMessageId. A recorded task response was replayed to verify its shape; this is not installed end-to-end verification.

### 0.4.10: remove the sidebar entry and strengthen task binding

The mainView declaration, Cindy-only reader page and learning-panel message branch are removed. PDF/text reading remains in the Chrome extension. Translation binds to the existing Browser translation task by identity, never by its title or whichever task is selected.

A lost creation acknowledgement reuses the original creation key. Archived, deleted or invalid bindings do not silently create replacement tasks. Uncertain inputs are identified by browser profile, page, input and model revision; retries resume the same receipt despite a changed playback position. Other passages wait for the previous run to settle; a changed video in the same browser confirms cancellation first. Cancellation intent survives restart and blocks new sends until confirmed. Returned task/run identities are checked, and reply-read failures retain the original receipt. Existing bindings and keys migrate without deleting history or caches.

Network verification survives extension service-worker restarts for the same document using browser-session storage. Reloads and other documents still require fresh public-address evidence. Chrome Web Store domains are protected by Chrome itself; the extension reports this restriction directly rather than suggesting a refresh. The Chrome store item ID and published install link are registered in `distribution.json`; the 0.4.13 update supersedes the previously submitted 0.4.12 package.


## YouTube's new transcript panel (0.4.35 / Chrome 0.4.22)

YouTube now marks many caption tracks as requiring a player-issued proof token, so the caption endpoint returns HTTP 200 with an empty body to the extension and the transcript fallback is the only source. Some videos open a new transcript panel (`PAmodern_transcript_view`) whose rows are `transcript-segment-view-model` elements instead of `ytd-transcript-segment-renderer`. Earlier versions waited for the old rows, timed out and reported `SUBTITLE_EMPTY`. The fallback now reads both panel types; in the new panel it takes the visible timestamp and text, skips chapter headers and the accessible duration label, and still rejects any row whose timestamp or text cannot be read. Opening, closing and restoring the panel and description are unchanged.

## Model switches no longer stop translation (0.4.33 / Chrome 0.4.20)

Switching the model during translation (the plugin's model card or the task's own model menu) made the in-flight passage fail or hit a revision conflict, and the whole video stopped at "retry". The passage is now resent with the current settings only after the Host has rejected the old request or the old run is terminal and the task configuration revision actually changed, at most twice per passage. Runs the user cancelled or interrupted from the task, video switches and uncertain deliveries keep their existing rules and are never sent twice. Failures without a configuration change are still reported; the subtitle loop retries them twice with the existing backoff before stopping.

Following the plugin model setting before each new input requires a Cindy host that declares `pluginDefaultModel` (Cindy releases after 0.1.110). On those hosts the plugin setting is authoritative: a temporary switch in the task menu is synced back to the plugin setting before the next input (including the resend above), so change the plugin setting to switch models for good. Older hosts keep the task's existing model (including task-menu switches); the plugin never guesses or reads private preferences.

When YouTube's caption endpoint returns an empty body, the fallback "Show transcript" entry is only rendered inside the expanded description. Earlier versions reported `SUBTITLE_EMPTY`; the description is now expanded temporarily, the transcript read, and the description collapsed again unless the user interacted, along with the transcript panel the plugin opened. Videos without a transcript entry still return an empty result.

## Trusted automatic binding (0.4.32 / Chrome 0.4.19)

New installations require both the Cindy plugin and Chrome extension update; the extension declares `nativeMessaging`. Enabling the plugin installs a user-level native host automatically. Users need no Go/Node installation or pairing button; existing saved bindings remain valid. Any browser-mandated permission confirmation remains browser-managed and is not bypassed. Signed Chrome, Edge and Brave releases support binding; Linux supports system-installed Chrome/Chromium/Edge/Brave at the listed trusted paths. Nonstandard installations fail closed. Safari continues to restore existing bindings only.

Private host files: macOS `~/Library/Application Support/Cindy/browser-native`, Windows `%LOCALAPPDATA%/Cindy/browser-native`, Linux `~/.local/share/Cindy/browser-native`. Host manifests are written to browser user-profile `NativeMessagingHosts`; Windows uses fixed HKCU browser keys only. Stopping the plugin deletes its instance bootstrap credential; shared launch files remain for other active instances. The host only binds identity: it cannot read pages or invoke a model. Repository Go sources build with pinned Go 1.27.2 for x64/arm64 on all three systems; no runtime download/compiler is needed.

Windows/Linux device execution and stable/Beta Cindy package installation remain supplemental acceptance gaps; cross-compilation and mocked registration are not device evidence.

## 0.4.18 review follow-up (host package 0.4.31)

Restoring an in-flight page translation no longer leaves the previous generation's run lock blocking the next translate. Switching from a pending selection translation to the page panel keeps the new page work running, but a late selection success or failure cannot write into a missing result node or surface as a page-panel error. Host-filtered tab lists omit tabs whose destination DNS is private; unfiltered lists still show those rows as redacted diagnostics.

## 0.4.17 review follow-up (host package 0.4.30)

Panel initialization is shared by waiting clicks, but model requests never block restore or other menu actions. Closing the panel invalidates older waiting clicks; only a new click can reopen it. Public IPv6 literals pass both shared site policy and document checks; private, loopback and reserved addresses remain blocked. Destination DNS is resolved again on each access, so a previous public answer or DNS failure cannot authorize a later private result. Failed/unavailable DNS remains the existing remote-proxy exemption. No DNS result is cached by the extension.

## 0.4.16 review follow-up (host package 0.4.29)

Panel actions wait in order for config, so a full-page translate issued while the first open is still loading is not dropped. After a service-worker restart, already-interactive documents are asked for `document.readyState` on the current `documentId` instead of waiting 25 seconds. Public IPv6 literals are allowed. Destination DNS, when the browser reports it, must be public; connection-peer IP remains unused so local proxies still work. Failed/unavailable DNS is the narrow exemption for system/remote-DNS proxies and does not admit a hostname that resolved private.

## 0.4.15 browser recovery (host package 0.4.28)

Removes the public-peer IP gate, including its stored receipts and `webRequest` permission: normal browser proxies, cached documents and restored pages use the current browser document identity. Local/private IP URLs, site restrictions and protected Chrome pages remain blocked. Destination DNS public-address checking lands in 0.4.16. No proxy settings are added.

Allowed-site tab failures stay visible as redacted diagnostic rows. Page loading accepts current-document DOM readiness without waiting for stalled images, waits up to 25 seconds otherwise, and retains the tab on timeout. Document error reasons reach the panel. The 0.4.14 named-slot translation, responsive opening and YouTube transcript fixes are retained; the signed wire protocol remains 0.4.13 for existing hosts.

## 0.4.23 toolbar badge recovery (host package 0.4.36)

A failed panel-open click now marks only the affected tab. Opening the panel successfully, refreshing or navigating clears that document's warning and restores the shared connection badge. A disconnected Cindy still shows its warning; page recovery does not pretend to reconnect it. Update the Chrome extension to receive this fix. Permissions and the signed wire protocol remain unchanged.

## Host-owned bridge (host package 0.4.37)

Cindy hosts that implement the `browserExtension` plugin capability now own the extension bridge: pairing, native binding, job dispatch, site-policy enforcement, result redaction and the learning relay (translation, subtitles) all run in Cindy, and the bundled worker no longer binds a loopback port on those hosts. The signed wire protocol stays `0.4.13` / protocol 3, so installed extensions keep connecting without an update, and `/health` still reports `plugin: "my-browser"`. On those hosts the extension also becomes the "My browser" target of Cindy's `browser` tool: the agent can read and operate the pages you are using, within the same site permissions this plugin keeps. Older hosts reject the pipe type and the bundled worker bridge keeps serving exactly as before; a refusal is never reported as a connection. Permissions of the extension are unchanged.

## 0.4.24 YouTube captions through the player's own request (host package 0.4.37)

YouTube's timedtext endpoint now answers an extension's direct request with an empty 200 unless the page player's proof-of-origin token is attached, so the reader reported `SUBTITLE_EMPTY` on videos that clearly have captions. When the direct read is empty, the extension now asks the player for the wanted track inside the verified video document, reads the URL of the request the player makes itself, fetches that same-origin URL with `fmt=json3` and no cookies, and restores the player's caption state. The transcript-panel fallback also recognises the newer "In this video" panel, which carries no `target-id`. No new permissions; the request stays on youtube.com and the signed wire protocol is unchanged.

## 0.4.47 the agent can do in your browser what it does in Cindy's dedicated one (host package 0.4.67)

Which browser the agent uses is your choice, so "My browser" now offers the same actions as Cindy's dedicated browser: screenshots, file upload, page scripts (`evaluate`), console messages, network requests and response bodies, answering the page's next alert/confirm/prompt, switching and closing tabs, waiting for text, URLs or load states, coordinate, double, right and modified clicks, drag and drop, and resizing. What it must not do is disturb your own browsing: pages the agent opens go to a separate Cindy window that never takes focus, a screenshot never switches the tab you are looking at, and only Cindy's window can be resized. Jobs address tabs by id, so a tab that navigates keeps working. Agent jobs may reach local and private pages, as in the dedicated browser; translation and subtitles keep their local-address guard.

Differences that remain: pointer and keyboard input are synthetic, so a site that insists on trusted input may ignore it; a page whose Content Security Policy forbids scripts refuses `evaluate`; console capture starts at the first call; requests come from the page's resource timing; an alert that is already open must be answered by you.

A few actions need Chrome's debugger and are not available: PDF export and site recipes that read cookies or network requests. Chrome does not allow an extension to ask for the debugger when needed, so there is no switch to turn on; the agent says so and can offer Cindy's dedicated browser. Full-page and element screenshots fall back to the visible area and say so, and a background tab in one of your windows is not captured.

On these Cindy hosts there is one way to drive your browser: Cindy's `browser` tool with the My browser target. The plugin declares that its own `browser_status`, `browser_read`, `browser_act` and `browser_tabs` tools and their manual are replaced (`browserExtension.pageControlReplaces`), so the host hides them from the agent while it provides My browser. If the host bridge is not running, and on older Cindy hosts, the plugin's tools remain available as before.

You can tell what the agent works on. A page the agent acts on, including one of your own tabs, shows a thin Cindy-red glow around the page and a small "Cindy is working on this page" label at the top until about 20 seconds after the last action (long enough to bridge the agent's thinking between steps), then fades; the Cindy toolbar icon shows an AI badge on that tab for the same time. The mark never takes clicks, sits in a closed shadow root so page reads do not see it, and is hidden while a screenshot is taken. Pages opened by Cindy have a `[Cindy]` title prefix by default until you take over. Pages Cindy opens can also go into a red "Cindy automation" tab group in Cindy's window: tab groups add a Chrome install warning, so this is an optional permission you turn on from the extension's Options page; your own tabs are never moved.

When the agent's task stops, Cindy clears the mark on the pages it worked on right away instead of letting it fade. On pages whose Content Security Policy blocks Cindy's scripts (for example Play Console and X), `evaluate` does not work; snapshots and refs do. A page Browser Use opened keeps a small "Opened by Cindy" label in its corner and an AI badge on the toolbar icon, across the agent's own navigation, until you act on it yourself (a real click or key press; scrolling and the agent's simulated input do not count). From then on it is your tab and is no longer closed as an idle agent tab. If you have Cindy's window open, new pages open behind the one you are on. Cindy's window is created minimized, so it never appears over your work; you can open it from the Dock or taskbar to watch. Screenshots of its pages show it unfocused just for the capture. Every browser call and every job has a time limit, so one page that stops responding can no longer stall the extension and make it look disconnected. Nothing the agent does changes what you are looking at: it never switches a tab in your windows and never brings a window to the front. When it needs you on a page in Cindy's window (to sign in or pass a check), `focus` shows that page inside Cindy's window and flashes the browser icon, and the agent tells you where to look. Cindy's window is remembered across extension updates and forgotten when the browser restarts.

Permissions: `<all_urls>` is added next to the http/https host permissions because Chrome's visible-tab capture requires it, and the extension does not declare `debugger`. Chrome shows the same install warnings as before (checked with `getPermissionWarningsByManifest`), so an update does not disable the extension. Older Cindy hosts and older extensions keep the previous behaviour, and Cindy asks you to update the extension when an action needs it.

## 0.4.41 player button shows Cindy (host package 0.4.58)

The subtitle button in the player's control bar is no longer a box with "译" or "CC". It is Cindy's silhouette with a caption bubble, the same mark as the toolbar icon, and it works in any interface language. The bubble is white while Cindy subtitles are off and Cindy red while they are on, and it now follows the on/off switch (it used to look active after subtitles were turned off).

## 0.4.40 bare toolbar icon that follows light and dark (host package 0.4.57)

The toolbar icon drops the white tile and the silhouette fills the icon. It comes in two versions, near-black for light toolbars and near-white for dark ones, both with the Cindy-red earring. Open pages report the browser's appearance (`prefers-color-scheme`) to the background, which switches the icon; no permission is added. The extensions page and store keep the white-tile icon.

## 0.4.39 white icon everywhere, and the learning list no longer overlaps (host package 0.4.56)

The mark moves to a white rounded tile with a light border, the silhouette in near-black and the earring in Cindy red; the full red tile was too loud. Every extension icon now uses it, including the extensions page and store sizes (128 px with the store's 16 px margin). In the learning tab the subtitle list had a fixed 180 px scroll box whose items were squeezed below their text height, so entries overlapped; items keep their height now and the whole panel scrolls, so the controls above scroll away and leave room for the list.

## 0.4.38 toolbar icon (host package 0.4.55)

The toolbar and context-menu icon is a simplified mark instead of the full illustration, which turned into an unreadable block at 16 px. It uses the Cindy desktop menu-bar silhouette (bob haircut in profile, earring, hair strands) in near-black on Cindy red, readable on light and dark toolbars. The 16 px version drops the strands and earring and enlarges the silhouette; 24 and 32 px keep the detail, and 32 px is now declared so Retina screens no longer downscale the 48 px image. The extensions page and store keep the illustrated 48 and 128 px icons. Sources: `assets/icon-source/`.

## 0.4.37 lighter caption text (host package 0.4.54)

Captions used a semibold weight plus an extra outline shadow, so Chinese translations (PingFang SC Semibold on macOS) looked heavy and blurred. They now use the regular weight with a single soft drop shadow over the existing background, matching the source line.

## 0.4.36 Chinese is named by script in language lists (host package 0.4.53)

Language lists no longer use the browser's region-based names for Chinese ("Chinese (China)" / "Chinese (Taiwan)"); they show Simplified Chinese and Traditional Chinese.

## 0.4.35 "Translate ahead" is off by default (host package 0.4.52)

The background completion switch is renamed "Translate ahead" with a one-line explanation (it translates about the next 30 minutes while you watch, so skipping ahead needs no wait, at the cost of more model quota). It is now off by default and follows preference changes from other tabs; a user who switched it on keeps it on.

## 0.4.34 "Wait for subtitles before playing" is off by default everywhere (host package 0.4.51)

The first read of the preferences treated a missing value as off, but re-reading them (after a change in another tab or a panel reopen) treated it as on, so the option could appear switched on without the user turning it on. Both paths now default to off; an explicit choice is kept.

## 0.4.33 subtitle language as a second-level page (host package 0.4.50)

The subtitle language is a row showing the current choice; it opens a full page with search, the common languages, all languages and a custom name, and returns to the subtitle tab after a choice. The "already in this language" notice is one line with an inline "Translate anyway".

## 0.4.32 the caption list is no longer cut at twenty tracks (host package 0.4.49)

With a Chinese interface YouTube orders an auto-dubbed video's 21 caption tracks so that English comes last, and the reader kept only the first 20 tracks. The default caption index then pointed past the list and the first track, Arabic, was read and translated (watch?v=JjbWhEVfOvA). Up to 60 tracks are kept now. When the default caption index is missing, the language of the original audio track (marked default in the streaming formats, e.g. "en-US.4") decides, then the caption track the player is showing.

## 0.4.31 simpler subtitle controls (host package 0.4.48)

The subtitle tab now starts with one switch, "Cindy subtitles". When it is on, "Show" offers Bilingual or Translation; turning it off remembers that choice for next time. Turning Cindy subtitles off no longer hides YouTube's own captions, and caption size and background are hidden while off. The subtitle language can be changed at any time, also when the captions are already in the chosen language; changing it re-checks whether translation is needed. The separate "Original only" mode is retired: a saved "original only" preference becomes off.

## 0.4.30 captions are checked against the chosen language (host package 0.4.47)

On a signed-in account the English track of watch?v=OVwWsdZ-fg8 still came back empty and the transcript-panel fallback returned Arabic, which was then translated. Every caption source (direct read, player-assisted read, transcript panel) is now checked against the chosen track's writing system; a mismatch moves on to the next source, and if all of them disagree the panel reports that YouTube returned captions in another language instead of translating them. The transcript panel is also pointed at the chosen track while it is read, and the player's own choice is restored afterwards.

## 0.4.29 the player-assisted read only takes the track it asked for (host package 0.4.46)

The track was chosen correctly (English), but the player-assisted read captured the first caption request the player made. YouTube remembers the last caption language per account, so a player that had been switched to Arabic requested Arabic first, and the English video was read and translated from Arabic (watch?v=OVwWsdZ-fg8). Only a request whose `lang` and `kind` match the chosen track is taken now. The player's own caption choice is still restored afterwards and never changed by Cindy.

## 0.4.28 longer tasks, and a fresh task sees earlier wording (host package 0.4.45)

A video's task now holds 100 passages (about 75 minutes of speech, roughly 150K tokens of history) instead of 60, which stays below the compaction threshold of any model with a 200K window or more; most videos fit in one task. When a task starts mid-video (a rollover, returning to a video whose task was archived, a plugin restart or model change), the full rules are accompanied by the last twelve captions already translated before the passage, so names and terms keep the wording used so far. Within a task they are not repeated. Needs extension 0.4.28; older extensions simply send no reference.

## Subtitle rules travel once per task (host package 0.4.44)

The 1.5K-character editing and translation rules were resent with every passage, roughly half of each passage's new input, and piled up in the task's history. They are now sent in full on a task's first passage; later passages carry a one-line reminder plus the passage. The full rules are sent again on a validation retry, after the task's model changes, when the rules themselves change (another target language), and every 20 passages, so a history the host has compacted gets them back. No extension update is needed.

## 0.4.27 all-auto-generated track lists, and updates reach open pages (host package 0.4.43)

YouTube now auto-generates a caption track per language on many videos, Arabic first, so "the auto-generated track" was Arabic again (watch?v=3pfnSu6HLB8 has twenty auto-generated tracks and no manual one). The default caption index of the video's default audio track is now the first signal; the single auto-generated track is only used when there is exactly one. After an extension update or reload the pages already open kept the previous, dead copy of the content script, so the toolbar button showed "!" and did nothing until the page was refreshed; the new copy is now injected into every open http(s) page on install and update, and the previous copy leaves.

## Returning to a video no longer fails with TASK_BUSY (host package 0.4.42)

Switching videos archived the previous video's task but kept its binding, so coming back to that video (or to one whose binding had been evicted, since the creation key was the same) read the archived task and failed with `TASK_BUSY`. Two browsers on two videos also retired each other's task because the "current video" was global. The lifecycle is now one rule: a browser that moves to another video archives the task it left once that task is idle and no other browser is still on the video, and forgets the binding. Any later request for a video without a live binding, or whose task is archived or gone for any reason, opens a fresh task under a new creation key; the key is persisted before the call so a lost receipt replays the same creation instead of minting a second task. Nothing is unarchived on the user's behalf. Positions are tracked per browser connection.

## Binding survives a browser update that is not relaunched yet (host package 0.4.41)

Chrome, Edge and Brave replace their bundle on disk while still running. Until the user relaunches, macOS dynamic validation of the live browser process reports "the code on disk does not match what is running", and the native host refused every binding, so the extension showed "Cindy is not connected yet" after any plugin restart until the browser was restarted. The native host now accepts that single condition when the running image carries one of the known browser identities (identifier plus team) and the executable it was started from still satisfies the full signing requirement. Every other validation failure is still refused; argv and ps paths are still never trusted.

## 0.4.26 page UI survives extension updates (host package 0.4.40)

After an extension update or reload, the copy of the content script still running in open tabs kept mounting its player entry and loading the Cindy icon from an extension URL, which Chrome logs as "Unsafe attempt to load URL chrome-extension://…/icons/48.png". A fresh copy now announces itself on the page and the old copy leaves at once, and the icon is inlined (no `web_accessible_resources` at all), so pages never load an extension URL and cannot detect the extension through one. The `'dns' requires dev channel` line on the extensions page is a manifest notice, not an error: the permission backs an optional DNS check that Chrome only exposes on the dev channel.

## 0.4.25 caption track follows the spoken language (host package 0.4.39)

English videos were sometimes read, and translated, from their Arabic captions. The reader asked for language `auto`, no track matched, and the fallback took "the first manual track"; YouTube lists tracks alphabetically by language, so that was often `ar`. The track is now chosen by the spoken language: the language of the auto-generated track, or of the caption the video's audio track points at by default. A manual track in that language wins, then the auto-generated one; an explicit language request is still honoured, and only a video with neither signal falls back to the first manual track. The player-assisted read also passes the track kind, so the manual and auto-generated tracks of one language are no longer confused.

## One task and one cache per video, across browser profiles (host package 0.4.38)

A video's background task and its subtitle cache are now keyed by the video alone (`youtube:<id>`, or the page URL without its fragment), no longer by the extension connection. Two connections watching the same video (two Chrome profiles, or a second copy of the extension) share one task and one cache instead of translating twice. Cache files move from `browser/<client-id>/subtitles/` to `browser/subtitles/`; videos cached before translate once more.

## Subtitle cache file names (host package 0.4.37)

Subtitle cache files are now named with a 48-character digest. The previous 64-character digest plus `.json` exceeded the host Library's 64-character segment limit, so every cache write was rejected with `PATH_INVALID` and translations were never reused. Existing videos translate once more and are cached from then on.

## 0.4.24 connection guide (host package 0.4.37)

When Cindy is not reachable, the panel shows a short guide in the browser's own language instead of one red sentence: what to do, an "Open Cindy" button (`cindy://focus`), "Open plugin settings" (`cindy://plugins/my-browser`, handled by Cindy hosts that ship this deep link; older hosts ignore it), "Check connection again", and a download link for people who have not installed Cindy yet. Nothing from the page is sent while disconnected.

## 0.4.24 instant layer, background completion and whole-video brief (host package 0.4.37)

- **Instant layer.** The caption read also fetches YouTube's own translation of the same track (`tlang=`, through the player's request). It is shown immediately, slightly lighter, wherever Cindy's translation is not ready yet, so playback never waits; each passage is replaced as Cindy's translation lands. Custom language names have no YouTube track and keep the previous behaviour.
- **Background completion.** Once the look-ahead window is satisfied, one worker keeps translating ahead (next passage after the playhead first, then earlier ones, up to 30 minutes past the playhead) and caches it. Switch: Options → "Translate ahead" (off by default since 0.4.35).
- **One task per video, in the background.** On hosts that grant `agent.hiddenTasks`, every video gets its own hidden translation task ("Subtitles · <video title>"), so a passage never carries another video's history and the task list stays untouched; the plugin page lists them under Background tasks. Switching videos archives the previous task when the host offers `archive`, the plugin keeps the 20 most recent bindings, and a long video rolls to a fresh task after 100 passages. Older hosts keep the single visible task.
- **Lean requests.** Translation runs in one persistent Cindy task, so earlier passages and their wording are already in the model's context. Each passage now sends only the title and the few words before it (previously ±120 surrounding words, six earlier captions and the transcript opening). Background completion reaches at most 30 minutes past the playhead. On hosts that ship that default, the task follows the system auxiliary model, runs on the Pi harness when the model is offered there, and uses the lightest reasoning effort available.

## 0.4.24 subtitle experience (host package 0.4.37)

- Playback is no longer paused by default while subtitles are prepared. "Wait for subtitles before playing" is an explicit switch in the subtitle panel; when it holds playback, the player shows what it is waiting for.
- Readiness is a single dot next to the panel title: pulsing while preparing, green when subtitles are ready, red for a problem (hover shows the word). Nothing else is shown by default; click the dot to open the full preparation card (progress, stage, cache state, codes), and problems open it automatically. Status lines are sentences, not counters: "Prepared to 3:20. Safe to keep watching.", a one-line cache warning, and error codes moved to a separate "Details" line.
- When YouTube provides no captions, the panel explains it and offers "Turn on site captions, then retry" and "Import SRT / VTT" directly. Pages without any caption track reach the same state instead of waiting forever.
- Automatically opened sessions whose captions already match the target language skip the model; "Translate anyway" is one click.
- The panel is three short pages (Subtitles / Learning / Options) instead of one long scroll. Modes are grouped by cost (translate with the model / no translation); learning tools (previous, replay, next, speed, repeat, pause after line) are one level deep with their keyboard shortcuts shown, and the shortcuts work while the video is on screen.
- The player entry is a caption glyph instead of an avatar; captions stay visible while the panel is open on wide players; the panel becomes a bottom drawer on narrow players; a light caption style is available.
## 0.4.24 single player icon (host package 0.4.37)

A running subtitle session owns the YouTube control bar: its settings toggle is the only Cindy icon there. YouTube fires `yt-navigate-finish` after an auto-started session may already be running; that event no longer re-inserts the separate entry icon beside the toggle. Update the Chrome extension to receive this fix. Permissions and the signed wire protocol remain unchanged.

## New icon and description (host package 0.4.68)

The plugin icon changes from the Cindy portrait to a Cindy-red browser window holding the toolbar's Cindy silhouette on a white tile, in the single-symbol style of the other official plugins, so it reads as the browser plugin in the plugin list. The description now leads with My browser: once it is selected in Cindy's Settings, the agent reads pages and acts for you with your existing sign-ins; translation, subtitles and PDF reading follow. The extension itself is unchanged and needs no update.

## 0.4.48 recipe cookies stay on the operated site, review fixes (host package 0.4.69)

- **Cookies through the debugger.** A site recipe's protocol session accepts only the DevTools methods Cindy's recipe runtime sends; anything else (for example `Network.getAllCookies` or `Runtime.evaluate`) is refused. Cookie reads cover the site of the tab being operated on only: `Network.getCookies` must name pages of that site, `Storage.getCookies` returns that site's cookies, and sites on the "Blocked from reading" list are never returned. Recorded network events no longer carry `Cookie` / `Set-Cookie` headers. "Same site" is the registrable domain, approximated without a public-suffix list (last two labels, or three under common public second levels such as `co.uk`, `com.cn`, `com.au`, `co.jp`); without a public-suffix list it can be off in either direction for unusual hosted domains.
- **Subtitle tasks per tab.** The video a translation task follows is tracked per tab instead of per browser, so two tabs playing different videos no longer archive each other's task (and resend the full rules) on every passage.
- **The page cannot remove Cindy's mark.** A page script could dispatch the event a reloaded content script uses to retire its predecessor. The event now only retires a copy whose extension context is gone; the live one ignores it.
- Serbian and Kazakh captions in Latin script are no longer refused as the wrong language. The reading panel's model hint points to the plugin's "Model & tasks" setting in Cindy. The tab-limit message states the real limit (12).
- The plugin no longer treats a transient refusal from Cindy's browser-extension slot as an older host, so it does not start its own bridge next to Cindy's; only an older host's rejection of the pipe type selects the bundled bridge.
- **Site lists accept intranet hosts.** Local and private addresses and single-label intranet names such as `jira` or `localhost` can be listed, so an intranet site can be blocked on its own (they have been reachable like any site since October 28).
- **Cindy asks for permissions when it has none cached.** The host refuses page jobs until it has this plugin's stored site permissions and sends a request event; the plugin pushes its permissions and paired browsers at once.
- **No acting on the wrong tab after a browser restart.** The extension sends a per-launch id with each connection. Tab numbers start over when the browser restarts, so Cindy forgets the tabs it remembered and never applies an old number to a tab you restored.

Update both the Cindy plugin and the Chrome extension. Permissions and the signed wire protocol are unchanged.

## 0.4.49 merged with the selection-button option (host package 0.4.70)

Brings in the "Show Cindy button when selecting text" setting (off by default) from the main branch. No other behavior change.

## 0.4.50 review fixes: uncertain results, last authorization check, tab budget (host package 0.4.71)

- **A script that started is never reported as not run.** `evaluate` returns "not executed" only when the page's Content Security Policy rejects the script before anything ran; an error after the function started, or a debugger command that timed out or lost its connection after being sent, now reports an unknown result, so the page is checked before repeating it and the function is not run a second time through the debugger.
- **Revoked permissions stop the remaining actions.** Opening a page, navigating by tab, closing, resizing, focusing, waiting, screenshots, PDF, recipe commands and the main-world actions (`evaluate`, `console`, `requests`, `responseBody`, `dialog`) now take the last authorization check and register as a dispatch, so a site permission revoked after the acknowledgement refuses them or waits for the one already started.
- **`open` shares the 12-tab budget** with page reads, and opening an address again no longer overwrites the record of the earlier tab, so idle tabs can still be reclaimed.
- **Turning Cindy subtitles off restores the site's own caption track** instead of keeping it hidden.

## 0.4.51 changing the subtitle language mid-request (host package 0.4.72)

- A caption reply that arrives after the subtitle language was changed is dropped and read again for the new language, instead of being shown (and cached as complete) under the new language.

## 0.4.52 no fixed tab limit, local pages described correctly (host package 0.4.73)

- **No fixed tab limit.** Like Cindy's own browser, pages the agent opens are no longer capped at 12. Tabs Cindy opened still close by themselves after 10 idle minutes.
- **Tool descriptions match what the tools do.** The `browser_read` and `browser_tabs` descriptions and the manual now say that local and intranet pages are read and listed like any site unless blocked (reachable since October 28), and no longer mention a tab limit.

## 0.4.53 navigation checks the target address (host package 0.4.74)

- **The last authorization check before navigating covers the address being opened**, not only the page the tab shows now, so a site permission revoked after the acknowledgement stops the navigation itself.
- Tabs Cindy opened are all remembered for the "user took over" handling; the list is no longer cut to the last 200 now that opening is not capped.

## 0.4.54 no site lists (host package 0.4.75)

- **No site lists of our own.** The agent already has broad access on the computer, so My browser no longer keeps its own lists: the "Blocked from reading" list, the per-site interaction setting and the `browser_policy` tool are removed, and site recipes may send any DevTools command and read cookies without a per-site filter. Safety is the task's permission mode and review in Cindy, as in Cindy's own browser. Restrictions saved by older versions stay in storage unused; recorded network events still drop raw `Cookie` / `Set-Cookie` headers, and links in results still have their tokens masked.
- With no lists to revoke, the final authorization checks added in 0.4.50 and 0.4.53 and the bundled bridge's revocation handling are gone too.

## 0.4.55 activity mark after a failed screenshot (host package 0.4.76)

- When a screenshot fails, Cindy's "operating this page" mark comes back instead of staying hidden.

## 0.4.56 larger uploads through the debugger (host package 0.4.77)

- **Uploads are no longer limited to about 30 MB once the debugger is allowed.** Newer Cindy sends the checked file paths along with the upload, and the extension has Chrome read the files straight from the computer through its debugger, as Cindy's own browser does. Without the debugger, files that fit still go the plain way; a larger batch opens the page to allow the debugger. The debugger explanation page lists this use.

## 0.4.57 no capability limits of our own (host package 0.4.78)

- **The agent can do what it does in Cindy's own browser.** Password, payment and one-time-code fields can be read and filled; links, tab lists and read results keep their URLs whole (magic and signed links work); extract accepts any attribute; recorded network events keep their headers. Safety is the task's permission mode and review in Cindy. Hidden inputs still stay out of reads, and nothing steals focus or switches the tab you are looking at.

## 0.4.58 upload from network shares, steadier consecutive screenshots (host package 0.4.79)

- Upload paths accept Windows network shares (`\\server\share\file`) as well as drive and POSIX paths.
- A debugger screenshot waits for Cindy's window to go back to minimized before it finishes, so the next screenshot does not start while the window is still moving.

## 0.4.59 tool descriptions match the open abilities; takeover and language fixes (host package 0.4.80)

- Tool descriptions, the plugin description and the settings privacy note no longer say that password/payment fields are unsupported, that interaction needs a site grant, or that cookies cannot be read; they state what the plugin does now.
- A page opened by a read (older Cindy) joins the agent's tabs like one opened with `open`, so a user who takes it over keeps it instead of having it reclaimed as idle.
- Changing the subtitle language in another tab re-judges "already in this language" on this one, so a page that skipped translation starts translating.

## 0.4.61 Removed the debugger switch that could not work; large files upload in pieces (host plugin package 0.4.82)

- Chrome does not allow the debugger as an optional permission: `chrome.permissions.request` refuses without a prompt. The Turn on button therefore never worked for anyone, so that section of the page and the code that opened it are gone.
- With a current Cindy, files over about 30 MB reach the extension in pieces and are assembled in the page before going into the file input. No debugger is needed, up to 1 GB per batch.
- Saving as PDF and recipes that read cookies or network requests are not available here; the agent says so and can offer Cindy's dedicated browser. Full-page and element screenshots fall back to the visible area, and background tabs in the user's windows cannot be captured.
- Snapshots read iframes (cross-site, nested and `srcdoc`) and open shadow DOM, and their refs work directly; uploads reach iframes too. `evaluate`, `extract` and selector-addressed actions stay on the top document.
- Snapshots list the main content and dialogs first and honour `limit` and `maxChars`, so a long navigation no longer crowds out a form (the fixed limit of 80 elements hid the form in the Google Cloud console).
- The extension does not declare `debugger`, so install warnings are unchanged and an update does not disable it. The debugger code runs only in builds that declare the permission (the real-browser tests).

## 0.4.60 another debugger holding the tab fails the attach (host package 0.4.81)

- When DevTools or another extension already holds a tab's debugger, attaching now fails with the usual "Chrome refused to attach" message instead of pretending to be attached. Only the extension's own leftover attachment (after the worker restarted) is accepted.

## 0.4.62 video subtitles on more sites (host package 0.4.83)

- **X:** reads X's own caption track through the player and shows bilingual subtitles in the player, including fullscreen. Each player on a page has its own entry; choosing another moves the session, and a player removed by scrolling ends it without starting another. Nothing is translated automatically on X: each video starts from your click.
- **TikTok, Dailymotion, bilibili:** reads captions these sites publish (TikTok speech recognition, Dailymotion auto captions, bilibili subtitles and AI subtitles). bilibili only provides captions after sign-in, and says so when signed out.
- **TED, Vimeo:** a caption track is no longer the first one listed. The order is a track you turned on, then the page language, then English, with the target language last. When several exist, change "Caption source" in settings.
- **Embedded players:** YouTube, Vimeo, Dailymotion and bilibili players embedded in other pages work too. Scripts are injected only into those player addresses; other frames get none and cannot ask for translation.
- **Video inside web components:** sites such as BBC, Reddit and Archive.org that keep video in shadow DOM are now found. Without a caption track, import an SRT / VTT file.
- Each site's own caption layer is hidden while Cindy subtitles show. Videos are identified by media id, so tasks and caches stay separate under one page address.

Sampled Instagram, Facebook and Douyin videos have no readable captions, and this version does not do speech recognition. Update both the Cindy plugin and the Chrome extension. The new content script match covers only those player addresses; the signed wire protocol is unchanged.

## 0.4.63 clicks open menus that wait for a press (host package 0.4.85)

- A click now sends what a mouse click sends, in Chrome's order: the pointer moves onto the element, presses, releases, then clicks. Before, only `click` was sent, so menus that open on the press (ChatGPT's profile menu, and other sites built on the same kind of menu component) stayed shut while the action reported success. As in Chrome, a page that cancels the press gets no mouse-down and no focus change.
- The extension does not press Enter on its own afterwards: a page can update its state later than the extension can tell, and a second toggle would close what the click opened. If a click leaves the page unchanged, the agent reads the page and presses Enter or Space itself.
- Hover sends the same pointer-enter and move events as a mouse, so menus and tooltips that open on hover respond.
- Input is still synthetic. Sites that accept only trusted input may ignore it; no new permission is requested.

## 0.4.64 a leaner browser panel; the PDF reader is retired (host package 0.4.86)

- **One main button:** the panel opens on "Translate to" and "Translate this page", with a single explanatory line. The heading and the "Model settings" and "Open PDF / text / Markdown" rows are gone. The settings icon is now a set of sliders instead of a sun that looked like an appearance toggle.
- **No duplicate subtitle button:** YouTube, X, Vimeo, TED, Bilibili, TikTok and Dailymotion, and embedded YouTube and Vimeo players, already show the Cindy button in the player, so the panel no longer repeats it. Videos on other sites, and embedded players without a player button (Bilibili, Dailymotion), still get "Translate video subtitles" in the panel.
- **Settings:** a "‹ Settings" back control; every option is a switch; the webpage language that duplicated the home view is removed. "Change in Cindy" opens this plugin's settings in Cindy.
- **Appearance follows the system:** the Appearance option is removed. The panel and the player menu follow the macOS / Chrome light or dark setting instead of the page background; a previously chosen appearance no longer applies. Caption background stays a separate choice.
- **Automatic subtitles on more sites:** "Apply automatically on YouTube" becomes "Turn on subtitles automatically for videos" and covers YouTube, Vimeo, TED, Bilibili and Dailymotion. X and TikTok are scrolling feeds where starting automatically would translate every video scrolled past, so they still start from the player button. Players embedded in other pages still do not start on their own. Automatic subtitles never interrupt a page translation in progress; where "Translate this site automatically" is on, page translation takes precedence, runs once per address, and stays off after you restore the original.
- **PDF / text / Markdown reader retired:** the reader page, PDF.js and Tesseract OCR are removed. The extension bundles no third-party components, is about 7.7 MB smaller, and its pages no longer need permission to run WASM. Chrome's own PDF viewer is unaffected.

Update both the Chrome extension and the Cindy plugin. Verification: the extension unit tests and the plugin package contract pass; the real content scripts were checked in Chromium for the light and dark panel, the settings view, and automatic subtitles per site. `my-browser-learning.browser.test.mjs` is updated for the new interface, but since 0.4.81 moved the extension connection to the host it cannot reach its test double locally (it fails the same way on main); this release does not repair that test environment.

## 0.4.65 X feed videos are recognised, and subtitles survive opening the post (host package 0.4.87)

- **Feed videos are identified by the video:** opening Cindy subtitles in the home feed used to find no video id and fall back to the page address `https://x.com/home`, so every feed video shared one translation task and one cache. The same video was translated once on its post page and again in the feed, a second feed video was translated with the first one's context, and "Clear this video's cache" cleared every feed video. The media id is now read from the poster, the stream address or the thumbnail the feed draws first, then the post id from the post's timestamp link (also when the timestamp is wrapped). A video inside a post no longer borrows the post number in the address bar, so a video in the replies is not taken for the main post's.
- **Unrecognised videos stay separate:** on X and TikTok, where a page holds many videos, a video that still cannot be identified gets an identity of its own for that session instead of sharing a task and cache with the page.
- **Subtitles continue into the post:** opening a post from the feed with subtitles on (or going back to the feed) makes X show the same video in a new player. Within 10 seconds the same video is recognised and its subtitles continue there under the same task and cache, so finished passages are not translated again. A different video, a session you cancelled or that failed, or a page being translated (including one that "Translate this site automatically" starts at the same moment) does not start by itself, and any click on Cindy cancels a pending continuation; matching uses the media id when known, and a post id only when exactly one video on the page matches it.
- No new permission; the signed protocol is unchanged. Only the Chrome extension needs updating.

Verification: `my-browser-x-subtitles.browser.test.mjs` adds feed fixtures (no poster attribute, thumbnail image only, wrapped timestamp, a player with no identifier at all) and the switch to the post page, passing with the real content scripts in Chromium; the same test fails on the code before this change. The fixtures follow X's page structure by hand and were not checked against the live X feed; verify after installing the new extension.

## 0.4.66 Cindy subtitles on X videos without a captions button (host package 0.4.88)

- **The entry no longer needs X's captions button:** on X, the Cindy subtitles button used to sit only beside X's own captions button. Some videos (seen on a portrait video) carry X's auto-generated English caption track while the player shows no captions button, so the Cindy entry disappeared with it. When the video has a caption track and X shows no captions button, the entry now sits in the same row, before the fullscreen button. The position comes from the control bar's structure and its "0:08 / 0:40" time display, not from button labels, so any interface language works.
- **Everything else is unchanged:** X videos without a caption track still show no entry, collapsed controls get no entry, and feed videos still wait for the button.
- No new permission; the signed protocol is unchanged. Only the Chrome extension needs updating.

Verification: `my-browser-x-subtitles.browser.test.mjs` adds fixtures following a real X portrait player (caption track without a captions button, no caption track, collapsed controls), passing with the real content scripts in Chromium; the same test fails on the code before this change. The control bar structure was checked layer by layer on a signed-in X page.

## 0.4.67 the activity mark reaches pages that are still loading (host package 0.4.89)

- **Shown when the page is ready, not only at the moment of the action:** the extension sent the red "Cindy is working on this page" mark once per action. Right after a navigation, a heavy page (seen on chatgpt.com) has no content script yet, so that one message was dropped and the mark only appeared with the agent's next action. The mark is now re-sent for a few seconds until the page receives it.
- **A page the agent's action leads to keeps the mark:** clicking a link or navigating replaces the page and the mark with it. When a tab finishes loading while its mark is still on, the new page gets it back for the time that is left, and "Opened by Cindy" returns on tabs Cindy opened. A mark that has run out or that the task cleared does not come back, and a page loading during a screenshot is not re-marked.
- **Toolbar badge:** a navigation no longer wipes the AI badge from a tab Cindy is working on.
- Marks go to the top page only, so an embedded player frame answering first cannot stop the retries. No new permission; the signed protocol is unchanged. Only the Chrome extension needs updating.

Verification: `my-browser-parity.browser.test.mjs` adds a click that leads to a page answering after 2.5 s; in Chromium the new page shows the mark once it loads, and the same check fails on the code before this change. `my-browser-parity.test.mjs` covers the retry, the re-send after a load, the remaining time, the hidden capture and the cleared or expired mark. On the user's own Chrome (0.4.66), the mark was missing after navigating to chatgpt.com and appeared only with the following action; this version has not yet been installed there.

## 0.4.68 same-language subtitles leave the player alone (host package 0.4.90)

When an automatic subtitle session detects that the source and target are the same language (including Chinese variants), it now hides Cindy captions in both bilingual and translation-only mode and restores the site's native caption visibility and track state. Previously only translation stopped, so source captions could still appear. The inactive subtitle icon and learning shortcuts follow the same state. Changing to another target language or explicitly choosing Translate anyway resumes subtitles; the saved display preference is preserved.

Verification: `my-browser-same-language.browser.test.mjs` runs the real content scripts in isolated Chromium with fixture caption transport/model responses. It covers both display modes, native captions initially showing or disabled, repeated reads and DOM changes, target-language changes and Translate anyway. The regression fails on the previous content script. The broader learning browser test also fails on the unchanged base at “No visible button 翻译此页面”, before subtitle checks. This version has not been installed in the user's Chrome.


## 0.4.69 browser connection recovery (host package 0.4.91)

The worker refreshes the same bridge session independently of page operations. A long wait no longer
expires the host's 35-second connection lease, and the extension API call on each heartbeat keeps an
active connection from relying solely on JavaScript timers for the MV3 worker lifetime. Startup and
alarms remain recovery entry points. This uses the existing `/health` handshake, including on older
hosts; a changed session causes rediscovery, never a replay of the acknowledged page operation.

Idle tab cleanup runs once in the background, so a stalled tabs/storage call cannot stop polling or
spawn duplicate close operations. Request deadlines cover boot identity, response headers and body;
authentication and badge/storage updates are also bounded. Regression tests simulate long operations,
hung cleanup and response bodies, and a lost result without repeating the operation. The real-browser
connection test uses an isolated Chromium profile and a fenced fixture bridge, not a user's browser.

## 0.4.70 Default tab ownership marks (host package 0.4.92)

Pages Cindy opens now carry a `[Cindy]` title prefix by default, without extra permissions. It follows changes to the page title and is removed when you take over with real input or the old extension content script is disposed. Your existing pages are not marked as Cindy-owned. Chrome-protected pages that do not allow content scripts cannot show this prefix. The optional red tab group remains available through **Tab group settings** in the extension panel settings. No permission or host API changes.

Verified with the real content script in isolated headless Chrome, in light and dark modes: repeated ownership messages, dynamic and missing titles, simulated versus real input, late messages after takeover, disposal, and the settings entry. Extension transport is a fixture; this is not installed-Cindy or live-site verification.

## 0.4.73 WebSocket keepalive and last-tab window guard (host package 0.4.96)

- **WebSocket keepalive and instant job wakeup (`ws-v1`):** When the Cindy host advertises `ws-v1` in `/health` capabilities, the extension requests a one-time handshake ticket from `/ws/ticket` on its authenticated session and opens a loopback WebSocket (`ws://127.0.0.1:<port>/ws`). Host-driven 15-second `ping`/`pong` frames keep Chrome MV3's 30-second service-worker idle timer reset without relying on throttled extension JS timers, and queued jobs push `job_available` immediately so the extension pulls via `/poll?nowait=1` while preserving the existing `/ack` → `/authorize` → `/result` lifecycle. Older hosts without `ws-v1` automatically stay on HTTP `/poll` + `/health`. No permission or wire-version (`0.4.13`) changes.
- **Last-tab window guard:** Before `close` or the 10-minute idle tab cleanup removes the last remaining tab across normal browser windows, the extension opens a lightweight `about:blank` placeholder tab in the same window first so macOS Chrome does not drop to 0 windows and unload the Profile (killing the extension and clearing session cookies via `DestroyProfileOnBrowserClose`) and Windows/Linux Chrome does not exit. The untouched placeholder is automatically removed on the next `open` in Cindy's window.

Verification: Node unit tests cover WebSocket ticket authentication, host-driven `ping`/`pong` keepalive, `job_available` wakeup, legacy HTTP fallback, and last-tab placeholder preservation/retirement; isolated Chromium tests verify the real MV3 extension against a fenced local bridge fixture without touching the user's browser.

## 0.4.74 Clickable task link on the activity badge (host package 0.4.97)

- **Jump to the active task:** When Cindy operates a page, the top "Cindy is working on this page" badge now shows a clickable **View task ↗** link. Clicking the badge asks the connected Cindy host (`open-task-v1` / `POST /open-task`) to bring Cindy to the front and open the exact task currently operating that tab, with a `cindy://session/<id>` fallback when no local desktop window is attached. On older Cindy hosts that do not send a task id, the badge remains non-interactive as before.
- **Privacy & non-interference:** Task ids stay inside the extension service worker and never enter the webpage DOM, content script, or `MAIN`-world page scripts. Clicking the badge stops propagation to the underlying page and does not count as taking over a Cindy-opened tab; coordinate clicks/drags (`clickCoords` / `drag`) skip the badge element via `elementsFromPoint`. No new Chrome permissions and no wire-version (`0.4.13`) change.

Verification: Node unit tests cover task-scoped mark/unmark, screenshot mark restoration, authenticated `/open-task` calls, deep-link fallback, and host refusal handling; isolated headless Chromium tests verify the real content script badge in light/dark and zh-CN/en modes, click isolation, takeover exemption, and coordinate hit-testing.

## 0.4.76 Steadier background screenshots, readable Chrome failures, directional scroll (host package 0.4.98)

- **Screenshots of Cindy's background window:** right after Cindy's minimized window is shown for a capture (or a tab is brought to the front there), Chrome often has no painted frame yet and fails the capture at once. Such a failure now gets one more try after 500 ms, inside the existing 12 s capture deadline. Permission refusals, closed tabs and timeouts are not retried. The window is still shown unfocused and minimized again, and Cindy's page mark is restored, however the capture ends.
- **Readable failures without leaking page data:** errors that used to come back as a bare `CHROME_OPERATION_FAILED: Browser access failed` keep that error code but now carry a fixed `cause` (`FRAME_NOT_READY`, `PERMISSION_DENIED`, `TAB_OR_WINDOW_GONE`, `PAGE_UNAVAILABLE`, `CAPTURE_RATE_LIMITED`, `BROWSER_BUSY`, `SCRIPT_CONNECTION_LOST` or `UNKNOWN`) and a matching next step, for example using `snapshot` or a read instead of looping screenshots. Chrome's own error text, which can contain the page URL, is never passed on.
- **Scroll with direction and distance:** `scroll` accepts `direction` (`up`/`down`/`left`/`right`) with `pixels` (default 600), or exact `deltaX`/`deltaY` (±20000). With a `ref` or `selector`, the nearest scrollable box around that element scrolls (across shadow roots); otherwise the page does. The result reports the position, maximum, distance moved and `atTop`/`atBottom`/`atLeft`/`atRight`, so the agent can tell when a list has reached its end. With no amount, scroll still moves 600 px down as before. It runs in the extension's isolated world, so it works on pages whose Content Security Policy blocks `evaluate` (for example X). A `selector` that matches nothing now fails without scrolling instead of scrolling the page.

Verification: Node unit tests cover the retry after a frame-not-ready failure while restoring the minimized state and the page mark, no retry for permission failures, fixed causes without Chrome's text, scroll validation, directional and delta scroll, the nearest scrollable ancestor, and the unchanged default step.



## 0.4.79 macOS ego lite uses its own TaskSpace

In macOS ego lite, Cindy Chrome asks ego lite's bundled automation service to create or reuse an agent-owned TaskSpace for each Cindy task and opens pages there: they stay in that separate space and window instead of appearing next to the user's own windows as an anonymous user space. TaskSpace pages are not put into a named "Cindy automation" tab group, so Chrome does not leave saved-group folders in the bookmarks bar; the tab-group option applies only to the ordinary Cindy background window in other browsers. Each TaskSpace keeps at most 8 open pages; when more are opened, the official `EGO_PAGE_BUDGET_REACHED` budget error is recognized and the oldest inactive agent page that the user has not taken over and whose URL was not protected is closed first, so the new page stays in the TaskSpace instead of falling back to a user space or ordinary window; if no page can be safely reclaimed it falls back to the ordinary window. Concurrent creation of the same named TaskSpace retries and reuses the created space.

When a task's TaskSpace pages have been idle for ten minutes, Cindy finishes the whole space through ego lite's own `task.finish({ keep: [] })`, which closes only agent-opened Pages and leaves user or unknown tabs intact. Before finishing, every managed agent Page in the space must match the extension's live tab ledger (compared by URL with multiplicity); after an extension reload or upgrade clears the session ledger, an older Page outside that ledger keeps the whole space open instead of being closed. A space with a page the user claimed (pointer, keyboard, wheel or touch input, or switching tabs in its visible window), a navigated page, a focused window, audible playback, or an active job stays open; TaskSpace pages are never closed one at a time behind the user's back. If a marker page never appears or the helper fails after reserving a marker, Cindy asks the native host to close only that exact marker page before falling back. The helper runs without credential-looking environment variables, and its timeouts are aligned (8 s helper, 12 s native watchdog, 15 s extension). Window records are cleared when a TaskSpace closes. Other browsers keep the unfocused Cindy background window; `NOT_EGO_LITE`, `UNSUPPORTED`, `NATIVE_BINDING_FAILED` and `BROWSER_CALLER_UNVERIFIED` disable TaskSpace after a single answer, and if ego lite does not provide this service, the call fails, or the space is not visible in the connected profile, Cindy discards the marker page and falls back safely to the existing window behavior. Update both Cindy Chrome and the Chrome extension (0.4.79). No new Chrome permissions and no wire-version (`0.4.13`) change.

Verification: Node unit tests cover TaskSpace creation and reuse, pages opened by reads, exact-marker tab identification, preserving multiple task-space windows across an extension reload, clearing window records when a TaskSpace closes, failure fallback staying out of the task-space window, orphan marker cleanup after a missing marker or helper failure, one probe on non-ego browsers, and that TaskSpace pages do not create a named tab group; they also execute the embedded helper script against the documented public API for creation, same-name retry, 8-page eviction with protected/active/non-agent pages, finish, and discard; extension tests cover ten-minute whole-space finish, keeping spaces with claimed, navigated, focused, audible, or recently used pages open, finish backoff after a failure, retaining ledger records when a native finish reports untracked pages, and passing user-claimed page URLs in the protection list; the helper-script tests also verify that a finish with Pages outside the live ledger (including duplicate-URL count mismatches) is skipped and that user or unmanaged tabs do not block it; Go tests cover helper invocation, caller identity, request escaping and validation, the embedded script, finish/discard payloads, marker cleanup, and credential-environment filtering. An isolated ego lite 0.6.5.30 instance confirmed that nine consecutive pages stay in the same agent-owned TaskSpace (eight remain open after automatic eviction of the oldest inactive page), that a page taken over by the user keeps its whole TaskSpace open during idle cleanup, that an idle unclaimed TaskSpace is finished through the helper and disappears, that an exact marker page is discarded on request, that the main user space and windows stay unchanged, and that TaskSpace pages create no saved tab group.

## 0.4.77 Chrome toolbar icon

The transparent icon switches between a light silhouette for dark mode and a dark silhouette for light mode. If your Chrome theme differs from the reported color scheme, right-click Cindy in the toolbar and choose **Toolbar icon** → **Light icon** or **Dark icon**. Chrome remembers your choice. Choose **Automatic** to follow the color scheme again.

## Chat with the current webpage

Click the extension icon (or press Alt+Shift+C) to open Chrome's native side panel and ask about the page you are on. Each send reads the visible page text (up to 18,000 characters, never form inputs); a partial excerpt is noted. Chats are separate per page, and switching pages cancels pending work.

- **Model picker** beside the send button, matching the Cindy app's composer: recent, favorites, all and per-provider views, search, and a configuration card for effort, Fast and engine; "Default model" at the top of All goes back to the model set in the plugin's settings. Favorites are the app's own and stay in sync both ways; recent models are read-only. Needs a Cindy that offers `agent.modelPreferences` (declared by this plugin; Cindy asks once on install/update). Older Cindy versions show the model list only.
- **Answers** stream in while they are written (Cindy with `runPreview`) and render as Markdown in the app's styles (bundled `marked`, raw HTML dropped, only http(s)/mailto links).
- **Visible in Cindy**: every side panel chat is an ordinary task titled "Webpage chat · <page title>"; the message shows your question, and the page excerpt travels as attached context. Chats are not archived automatically.
- **Translate** in the panel header translates the page in place (or shows the original); no page panel opens. Text blocks built from divs are translated too, and Settings → Display offers bilingual or translation only (in translation only, paragraphs with links or buttons stay bilingual so they keep working).
- **Settings** (gear) hold translation language and display, per-site auto translation, the text-selection toolbar (Translate / Explain), automatic video subtitles, the translation model link, and the optional red tab group with an illustration. The page panel's settings button opens these.

Update both the extension and the plugin. The new Chrome `sidePanel` permission only enables the native panel; site permissions, pairing and model authorization are unchanged.
