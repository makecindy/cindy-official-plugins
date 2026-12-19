# OpenCode (`cindy-opencode-acp`)

Local OpenCode ACP execution harness for Cindy 0.1.170 or later (distinct from the marketplace `opencode-acp` plugin).

## Features

- **Local-only ACP harness**: Runs `<opencode> acp` on this computer via `node/opencode-acp.cjs`, preserving ACP capabilities such as `_meta.steering` and `sessionCapabilities`.
- **Mode compatibility**: Bidirectionally maps OpenCode's `build` mode <-> Cindy's `default` mode in `configOptions`, `session/set_config_option`, `session/set_mode`, and `session/update` notifications (`config_option_update`, `current_mode_update`), keeping `plan` and Cindy's unified auto-approve compatible without altering `thought_level` `"default"` values.
- **Fast zero-token model discovery**: Discovers models (keeping clear provider prefixes and clustered/sorted by provider), provider groups, reasoning efforts (`minimal` / `low` / `medium` / `high` / `xhigh` / `max`), and modes in seconds via a single lightweight `opencode acp` handshake (`initialize` + temporary `session/new` + immediate `session/delete` cleanup) combined with `opencode debug config` and `opencode models`.
- **Balanced provider filtering & search-filter curation (200-model limit)**: By default, keeps up to the first 5 models per provider (`DEFAULT_PER_PROVIDER_LIMIT = 5`) so every provider appears cleanly within Cindy's 200-model limit. Plugin settings (`settingsHtml` + `/kv`) group models into collapsible provider headers (collapsed by default, clickable to expand/collapse per group, remembering last expand/collapse state and search keywords in `/kv`) with per-group top-N presets (3 / 5 / 10 / all), multi-term search filtering with batch match actions (select matches / keep only matches / clear matches), and real-time 200-model cap validation.
- **Cross-platform CLI lookup**: Checks `CINDY_OPENCODE_PATH`, `PATH`, `~/.opencode/bin`, `%APPDATA%\npm`, and common Node version manager directories, with Windows `.exe`/`.cmd` shim support.
- **Subscription quota lookup (`reportsUsage`)**: Reads active local OpenCode credentials read-only in milliseconds via `node:sqlite` (`$XDG_DATA_HOME/opencode/opencode.db`, with `auth.json` and environment variable fallbacks, never leaking secrets outside the Node worker), concurrently queries OpenCode Go, Kimi Code, Zhipu GLM, MiniMax, and toggleable GitHub Copilot (`copilot_internal/user`, undocumented internal API) with independent 5s per-provider timeouts, binds model IDs per window (≤ 24 total windows), and provides master/per-provider toggles plus sanitized status display in the settings page. (Xiaomi Token Plan has no official API-key quota endpoint and Magpie is handled by the `magpie-usage` plugin.)

## Icon Attribution

`assets/icon.png` (256×256 PNG) is sourced from the official OpenCode repository (`anomalyco/opencode`, MIT License) at commit `e160cfd4488c3f75e425267d35228d0c5f1e4340`:
`https://github.com/anomalyco/opencode/blob/e160cfd4488c3f75e425267d35228d0c5f1e4340/packages/desktop/icons/prod/128x128@2x.png`
