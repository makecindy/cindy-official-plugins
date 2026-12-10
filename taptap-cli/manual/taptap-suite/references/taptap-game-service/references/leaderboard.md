# 排行榜资源

## 创建

```bash
taptap-cli game-service leaderboard +create --title "最高分" --publish --yes --idempotency-key "<create-key>"
```

- 默认：`period_type=always`、`score_type=numeric`、`score_order=desc`、`calc_type=best`、`display_limit=100`。
- 非永久榜省略 `period_time` 时使用 08:00:00；永久榜必须省略。
- 创建与发布使用不同步骤幂等键；发布失败只重试发布。

## 失败恢复

- 创建结果未知：先 `leaderboard list` 读回，不把最新一条当作本次创建结果。
- 发布失败：保留真实 `leaderboard_id` / `leaderboard_open_id`，用 `+publish --leaderboard-id --idempotency-key <publish-key>` 重试。
- 409 `stale_state`：重新读取当前状态，不强制覆盖。
- 409 `idempotency_conflict`：同一 key 已用于不同正文；重试复用原正文/key，新意图才换 key。

## 当前边界

协议未提供玩家排名/分数记录查询或任意字段更新；不能用配置列表代替排名。

客户端接入与官方文档入口：`taptap-cli development docs --sources leaderboard`。
