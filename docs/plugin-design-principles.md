<p align="right">
  <a href="plugin-design-principles.zh-CN.md">简体中文</a> · <strong>English</strong>
</p>

# Plugin Design Principles: Give Cindy Eyes, Ears, and Hands — Not Another App

Before choosing manifest fields or sketching a UI, align on one core mindset:
**a Cindy plugin is Cindy's sensory and execution layer, not a second standalone app stuffed inside chat.**

Great plugins expand what Cindy can **see** (eyes), **listen to** (ears), and **safely act on** (hands) — then step back so Cindy and the user's teammates can decide *whether*, *when*, and *how* to talk to the user.

---

## 1. Give Cindy senses and capabilities, not duplicate software

The most common instinct when building a plugin is to port an external service's web pages, cards, buttons, and notification feed directly into Cindy. That turns Cindy back into a noisy inbox of mini-apps.

Design around three clean roles instead:

- **Eyes (Read & Context):** clean, structured read tools that let Cindy inspect external state, records, timelines, files, and permissions without dumping raw frontend payloads into the model context.
- **Ears (Silent Awareness):** quiet background listeners (`routineEvents`) that observe external changes and deliver structured facts to Cindy Host without interrupting any conversation.
- **Hands (Safe Execution):** atomic, well-guarded write tools (prechecks, optimistic concurrency / drift checks, explicit failure states) that Cindy can execute autonomously when authorized, or invoke after confirming with the user.

---

## 2. Do not build custom UI or cards by default

Cindy already has native conversational reasoning and rich interactive UI rendering. An Agent can naturally aggregate eight hardware requests into a single concise summary with one-click actions, or handle routine items silently with zero visual clutter.

Hard-coding a plugin-owned card (`card`) or panel (`panel` / `mainView`) for every record:

- **Constrains the Agent** from grouping, prioritizing, or summarizing across multiple items.
- **Re-creates notification fatigue:** if a manager receives 30 approvals a day, 30 plugin cards in their teammate chat is no better than checking the original IM notification feed.
- **Increases maintenance and security surface:** extra HTML/CSS, localization, dark-mode parity, and CSP boundaries for workflows that work better as pure tools.

**Start headless (tools + optional `routineEvents`).** Only add custom plugin UI when a workflow genuinely cannot be served by conversation or Cindy's native interactive capabilities — for example:

- High-density visual canvases or live surfaces (design editors, device simulator screens, rich previews).
- Specialized media/file workflows where direct visual manipulation is the core product.
- Minimal setup/connection controls when Host-managed OAuth or OIDC alone cannot cover configuration.

---

## 3. Protect conversation boundaries: wake AI silently, never spam the user's chat

Plugins should **not** claim direct session intrusion (`agent.tasks` / `agent.targets`) just to push every external notification into a user's conversation or teammate chat.

- **Use `routineEvents` for external triggers.** When something happens upstream (a new approval, ticket, email, PR review, or mention), publish a quiet, structured event to Cindy Host with stable deduplication IDs and rich filterable metadata.
- **Let the AI and the user own the interruption budget.** A silent automation or teammate wakes up in the background, calls the plugin's read tools to inspect the details, and acts according to the user's preferences:
  - Routine items within the user's rules → handle silently and log, with **zero notifications**.
  - Items needing human judgment → batch them for a single daily check-in, or interrupt immediately only when urgent or high-risk.
- **Zero-subscription idle behavior:** do not declare `launch: "resident"` just for polling. Cindy Host automatically keeps a `routineEvents` plugin running while at least one enabled automation subscribes to it, and leaves it dormant otherwise.

---

## 4. Design tools for Agents, not for pages

- **Keep payloads lean and semantic.** Strip giant frontend layout trees, redundant read-only option lists, and internal UI noise before returning tool results.
- **Make writes safe enough for autonomous delegation:**
  - Bind writes to current task/version IDs to prevent silent drift (`TASK_CHANGED` / conflict error).
  - Surface precheck warnings explicitly so the Agent knows when human confirmation is required.
  - Distinguish `not_executed`, `executed`, and `unknown` outcomes on irreversible writes; never recommend blind retries on `unknown`.
- **Minimize permissions and prompt footprint:**
  - Declare only capabilities the plugin genuinely needs (`tools`, `network`, `routineEvents`, etc.). Omit unused `card`, `panel`, `mainView`, `settingsHtml`, `agent`, and `launch`.
  - Keep `whenToUse` short and discovery-focused (when to recall this plugin). Put detailed operational rules in an on-demand `manual`, never stuffed into global prompt surfaces.

---

## 5. Pre-design checklist

Before writing code for a new plugin (or adding UI/push features to an existing one), check five questions:

1. **Can this work as pure tools + silent `routineEvents`?** If yes, skip `card`, `panel`, `mainView`, and `settingsHtml`.
2. **If we remove custom cards, can Cindy itself present or batch the interaction better?** Almost always yes for lists, approvals, tickets, and notifications.
3. **If 30 events arrive in one day, will this plugin flood the user's chat or teammate inbox?** If yes, replace direct chat injection with silent `routineEvents`.
4. **Is every declared permission (`card`, `panel`, `agent`, `launch`, `network`, `node`) strictly irreplaceable?** Remove anything added "just in case".
5. **Can an AI safely act on these tools unattended when the user authorizes it?** Ensure read-before-write, drift guards, prechecks, and clear receipts.
