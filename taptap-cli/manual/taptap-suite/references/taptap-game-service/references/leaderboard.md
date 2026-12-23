# 排行榜资源

## 创建与发布

```bash
taptap-cli game-service leaderboard +create --title "最高分" --publish --yes --idempotency-key "<create-key>"
taptap-cli game-service leaderboard +publish --leaderboard-id <leaderboard-id> --idempotency-key "<publish-key>" --yes
```

- 默认：`period_type=always`、`score_type=numeric`、`score_order=desc`、`calc_type=best`、`display_limit=100`。
- **默认可见性（高频踩坑）**：新建榜单默认 `whitelist_only=true`，**普通玩家不可见，但客户端上报成绩仍会返回成功**。确认上线测试时务必加 `--publish`，或创建后立即执行 `+publish` 将 `whitelist_only` 设为 `false`。
- **单 ID 契约**：`leaderboard_id` 为 18 位小写字母数字串（与客户端 SDK `SubmitLeaderboardScores` / `OpenLeaderboard` 使用的 `leaderboard_open_id` 相同）；过渡期 CLI 与服务端仍兼容旧版十进制 uint64 管理 ID，始终使用接口真实返回值。
- **字段约束与上限**：
  - `title`：1–10 个 Unicode 字符；
  - `score_unit`：最多 3 个 Unicode 字符，仅 `score_type=numeric` 允许（`time` 榜单必须省略）；
  - `display_limit`：1–1000（默认 100）；
  - 非永久榜省略 `period_time` 时默认 `08:00:00`；永久榜（`period_type=always`）必须省略 `period_time`；
  - 单应用最多创建 100 个榜单；单次批量上报最多 5 条；分数绝对值上限 `|score| <= 9007199254740991`（`2^53 - 1`）。
- **`calc_type` 不可修改与重试幂等**：`calc_type` 建榜后锁定不可改。`best` 幂等、适合配合客户端网络重试/补交；`sum` 重试会重复累计、`latest` 重试会覆盖最新值，均不可配合盲目重试。
- 创建与发布使用不同步骤幂等键；发布失败只重试发布。

## 查询与更新

```bash
# quality-gate: dry-run-skip=live-read
taptap-cli game-service leaderboard list --dev-id <developerId> --app-id <appId> --page-size 100
# quality-gate: dry-run-skip=live-read
taptap-cli game-service leaderboard get --dev-id <developerId> --app-id <appId> --data '{"leaderboard_id":"<leaderboard-id>"}'
taptap-cli game-service leaderboard update --dev-id <developerId> --app-id <appId> \
  --data '{"leaderboard_id":"<leaderboard-id>","title":"赛季最高分","display_limit":200}' \
  --idempotency-key <update-key> --dry-run
```

- `update` 可改 `title`、`display_limit`、`score_unit`、`extra_description`，以及成对的 `has_min_score` / `min_score`、`has_max_score` / `max_score`；不要只传 `min_score` 而不打开 `has_min_score`。
- 删除榜单是高影响写操作：先 `get` 读回，再预览确认；删除后不能恢复。

## 白名单

```bash
# quality-gate: dry-run-skip=live-read
taptap-cli game-service leaderboard list-whitelist --dev-id <developerId> --app-id <appId> --page-size 100
taptap-cli game-service leaderboard add-whitelist --dev-id <developerId> --app-id <appId> \
  --data '{"user_ids":["123456789"]}' --idempotency-key <whitelist-key> --dry-run
taptap-cli game-service leaderboard remove-whitelist --dev-id <developerId> --app-id <appId> \
  --data '{"user_id":"123456789"}' --idempotency-key <whitelist-key> --dry-run
```

- `add-whitelist` 单批最多 100 个 `user_ids`，玩家 ID 必须是正十进制 uint64 字符串。
- `remove-whitelist` 只移除一个玩家；移除前先读白名单确认。
- 榜单是否只对白名单可见仍由 `+publish` / `set-whitelist-only` 控制，白名单成员和可见性开关是两件事。

## 分数记录

```bash
# quality-gate: dry-run-skip=live-read
taptap-cli game-service leaderboard list-scores --dev-id <developerId> --app-id <appId> \
  --data '{"leaderboard_id":"<leaderboard-id>"}' --page-size 100
# quality-gate: dry-run-skip=live-read
taptap-cli game-service leaderboard list-scores --dev-id <developerId> --app-id <appId> \
  --data '{"leaderboard_id":"<leaderboard-id>","user_id":"123456789"}'
# quality-gate: dry-run-skip=live-read
taptap-cli game-service leaderboard list-scores --dev-id <developerId> --app-id <appId> \
  --data '{"leaderboard_id":"<leaderboard-id>","is_blocked":true}' --page-size 100
taptap-cli game-service leaderboard set-score-blocked --dev-id <developerId> --app-id <appId> \
  --data '{"leaderboard_id":"<leaderboard-id>","score_id":"<score-id>","blocked":true}' \
  --idempotency-key <block-key> --dry-run
taptap-cli game-service leaderboard clear-score --dev-id <developerId> --app-id <appId> \
  --data '{"leaderboard_id":"<leaderboard-id>","user_id":"123456789"}' \
  --idempotency-key <clear-key> --dry-run
taptap-cli game-service leaderboard clear-score --dev-id <developerId> --app-id <appId> \
  --data '{"leaderboard_id":"<leaderboard-id>","clear_entire_period":true}' \
  --idempotency-key <clear-period-key> --dry-run
```

- `list-scores` 用真实的 `leaderboard_id`，可按 `user_id`、`period_token` 或 `is_blocked`（默认 `false`，传 `true` 仅查已屏蔽成绩）过滤；按返回的 `total` 逐页读取。
- `score_id` 用当次列表返回的真实值；`set-score-blocked` 只改封禁状态，不删除分数。
- `clear-score` 必须二选一：传 `user_id` 清除单个玩家，或 `clear_entire_period=true` 清除整个周期；同时传两者或都不传都会被拒绝，不会默认扩大清除范围。
- 清分与封禁都是破坏性或高影响操作：先读回、预览，用户明确确认后才执行。

## 失败恢复

- 创建结果未知：先 `leaderboard list` 读回，不把最新一条当作本次创建结果。
- 发布失败：保留真实 `leaderboard_id`（18 位统一 ID），用 `+publish --leaderboard-id <leaderboard-id> --idempotency-key <publish-key> --yes` 重试。
- 客户端错误码速查：`taptap-cli development docs --errno 500001`（支持 500000/500001/500002/500101/500102/500198/500199/500200/500201）。
- 409 `stale_state`：重新读取当前状态，不强制覆盖。
- 409 `conflict`（幂等键冲突）：同一 key 已用于不同正文；重试复用原正文/key，新意图才换 key。

客户端接入与官方文档入口：`taptap-cli development docs --sources leaderboard`。
