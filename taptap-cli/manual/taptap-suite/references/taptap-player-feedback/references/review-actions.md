# 评价流、点赞与官方回复

## 评价流

```bash
taptap-cli player-feedback list-review-feed \
  --dev-id <id> --app-id <id> \
  --data '{"sort":"new","limit":10,"is_collapsed":false,"filter_platform":"mobile"}'
```

- `sort`：`new` / `hot` / `spent`；`filter_platform`：`mobile` / `pc` / `web`。
- 首请求省略 `cursor`，后续原样传 `next_cursor`；scope 和筛选保持一致。
- `has_more=false` 时不再传 cursor；空页但 `has_more=true` 仍有后续。
- `total` 可能包含过滤前条目，不能用 list 长度推断结束。

## 点赞

```bash
taptap-cli player-feedback like-review \
  --dev-id <id> --app-id <id> \
  --data '{"review_id":"<review_id>"}' --idempotency-key "<key>" --yes
```

点赞不是状态切换；只有 `executed=true` 且 `vote_value=up` 才算成功。重复调用是再次执行。

## 官方回复两步

```bash
taptap-cli player-feedback reply-review \
  --dev-id <id> --app-id <id> \
  --data '{"review_id":"<review_id>","contents":"<text>","confirm_high_risk":false}' \
  --idempotency-key "<evaluate-key>" --yes
```

1. 低风险会直接发送；中/高风险返回 `sent=false`、`need_confirmation=true`、`draft`，此时没有发送。
2. 把 `draft` 原文展示给用户，等待对完全相同正文的明确确认。
3. 确认后用另一个幂等键提交 `confirm_high_risk=true`，正文必须完全一致；正文变更重新评估。
4. `sent=true` 且 `need_confirmation=false` 才表示已发送。
5. `result_unknown` 先读回核对，不换 key 重发，也不重复发送。
