# Amap Plugin Manual

This manual defines multi-tool workflows, saved place aliases, location privacy rules, and failure handling for the Amap (`amap`) plugin.

## 1. Core Principles & Location Privacy

- **No device GPS**: This plugin never reads device geolocation or host outbound IP. Always ask the user for an explicit starting point, address, landmark, or saved place alias (`@<name>`) when none is given.
- **Coordinates are GCJ-02**: All coordinate parameters use Amap GCJ-02 `longitude,latitude` strings with at most 6 decimal places (for example `121.445512,31.223681`). Never pass unverified or fabricated coordinates — resolve place names first via `places` or `geocode`.
- **Custom saved places (`@<name>`)**: Users can save any number of custom places in plugin settings (up to 20, such as `家`, `公司`, `健身房`, `爸妈家`, `Home`, `Work`). Pass `@<name>` **only** when the user explicitly refers to a saved place. Call `saved_places` first if you need to check what names the user has saved. Built-in aliases `@home` / `@work` also match `家`/`自宅`/`집` and `公司`/`勤務先`/`직장`. If `PLACE_NOT_SET` is returned, inspect `available_places` or guide the user to add it in plugin settings or provide a one-off address. If `CHOOSE_LOCATION` is returned, show `choices` so the user can pick the exact match.
- **Privacy notice**: Query parameters (addresses, coordinates, keywords, city, or explicitly provided public IPv4) are sent to `restapi.amap.com` over HTTPS. Map links returned by tools contain coordinates; remind users if sharing sensitive personal locations.

## 2. Standard Multi-Tool Workflows

### A. Landmark / Venue Search + Route Comparison
1. Resolve ambiguous place names with `places` (for POIs/stores/landmarks) or `geocode` (for street addresses).
2. If multiple plausible branches or cities match, pause and confirm the exact candidate with the user before routing.
3. Call `routes` with resolved `origin` and `destination` coordinates (or explicit `@<name>` saved places):
   - Include `city` whenever `transit` is requested; add `cityd` for intercity transit.
   - Use `sort`: `fastest` (default), `least_walking`, or `fewest_transfers`.
   - Present the structured comparison clearly (duration, walking distance, transfers, fare, map links) and separately list every entry in `unavailable` instead of hiding failed modes.
   - Note that opening an Amap navigation link (`map_url`) may recalculate routes based on live traffic, and cycling links open best in the Amap mobile app.

### B. Multi-Person Fair Meeting Point (`meetup`)
1. Resolve all 2–4 people's starting locations (`places` / `geocode`, or explicit `@<name>` saved places).
2. Search 2–4 same-city candidate venues with `places` and confirm candidates if ambiguous.
3. Call `meetup` with `origins`, `candidates`, `mode`, and `city` (required for `transit`).
4. Report ranked candidates ordered by **shortest worst-case individual trip** (`max_seconds`), breaking ties by `total_seconds`, and list each person's time plus the venue's `map_url`.
5. Keep every entry in `incomplete` clearly separated — never extrapolate missing legs or rank incomplete venues ahead of complete ones.

### C. Commute Delay Check (Works with Cindy Scheduler)
1. Pass `baseline_min` and `delay_min` together to `routes` (typically with a single mode such as `modes: ["driving"]`).
2. Check `delayed` (`true` when `seconds >= (baseline_min + delay_min) * 60`).
3. This plugin **never creates schedules or background monitors itself**. If the user wants recurring morning commute checks, configure a Cindy schedule/routine separately that invokes `routes`.
4. Never treat an API error or `unavailable` mode as "on time" — report the failure reason directly.

### D. Weather & IP Lookup
- For weather by place name, prefer resolving the district `adcode` via `geocode` or `reverse_geocode` first (or pass the Chinese city name directly to `weather`). Default `type: "both"` returns both live temperature/conditions (`live`) and multi-day forecast (`forecast`).
- `ip_city` only accepts an explicitly supplied public IPv4 address and returns **city-level** precision only. Never use `ip_city` as a substitute for user street location or nearby search center.

## 3. Error Recovery

- `KEY_REQUIRED`: Ask the user to configure their Amap **Web Service** key in Cindy Plugin Settings (never ask them to paste the key into chat).
- `AMAP_ERROR`: Report the Amap error code and advise checking Web Service key type, API entitlements, and daily quota in the Amap Console.
- `PLACE_NOT_SET` / `CHOOSE_LOCATION`: Show `available_places` or `choices`, and ask the user to confirm or update saved places in settings.
- `NO_AVAILABLE_ROUTE` / `NO_COMPLETE_MEETUP`: Show the per-mode or per-leg errors in `unavailable` / `incomplete` and suggest checking city codes, trying another mode, or narrowing candidates.
