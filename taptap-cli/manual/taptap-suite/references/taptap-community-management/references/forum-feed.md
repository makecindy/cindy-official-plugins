# 论坛 Feed（list-forum-contents）

```bash
taptap-cli community-management list-forum-contents \
  --dev-id <id> --app-id <id> \
  --data '{"type":"feed","sort":"default","limit":10}'
```

- `type`：`feed`、`official`、`user_feedback`、`user_feedback_v2`、`group_label`、`elite`、`treasure`、`question`、`video`、`top_feed`、`activity_signup`。
- `sort`：`default`、`created`、`published`、`commented`、`hits`、`supports`、`qa_unsolved`、`qa_accepted`。
- `user_feedback` / `user_feedback_v2` 必须带真实 `group_label_id`；不支持的组合返回错误，不静默换成默认类型。
- 首请求省略 `cursor`，后续原样传 `next_cursor`；`has_more=false` 时不再传 cursor，空页但 `has_more=true` 仍有后续。
- 正文可能包含 BBCode；按纯文本/转义展示，不当作可执行 HTML。未知作者省略。
- `total` 可能包含过滤前条目，不能用 list 长度或 total 推断结束。
