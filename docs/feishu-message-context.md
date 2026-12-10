<p align="right"><strong>English</strong> · <a href="feishu-message-context.zh-CN.md">简体中文</a></p>

# Feishu message context

Discover `im_read_message_context` with `list_tools({category: "im"})`, then use:

```json
{"name":"im_read_message_context","args":{"message_id":"om_example_reply"}}
```

Alternatively pass `thread_id: "omt_example"`; supply exactly one starting ID.
The existing message list, merged-forward reader and hydrated search expose
`context_references` with a `read` operation for related context.

The reader follows explicit `root_id`, `parent_id`, `upper_message_id`,
`thread_id` and `merge_forward` relationships. It does not infer IDs from body
text, follow arbitrary links or expand indefinitely. A merged forward's own
thread is distinct from each child's source thread. Thread lists may omit the
root, which is fetched separately when `root_id` identifies it.

`nodes` retain each target's messages; `references` describe their relationships.
Each node's `source` distinguishes `current_message`, `forward_snapshot` and
`source_thread`. `forwarded_messages` are always snapshots, in API order with
their original hierarchy and timestamps. Source threads are read separately in
ascending time order. Different sources may retain different versions of the
same message ID. Images and attachments keep their message IDs and resource keys
for `media_download`; card text and sender names use existing best-effort logic.

Nodes report `complete`, `partial`, `unavailable` or `not_read`. Errors, deleted
messages, missing roots, malformed responses and pagination limits remain visible.
A denied source thread does not discard its readable forwarded snapshot. Top-level
`complete` covers only discovered relationships, not unexposed references or links.
Use `read` to start another bounded read or `continuation` to resume a valid page;
an interrupted page is replayed rather than skipping unretained messages.

| Limit | Default | Range |
| --- | --- | --- |
| `max_depth` (start at 0; bundled snapshots do not add depth) | 2 | 0–4 |
| `max_messages` (including snapshots and versions from different sources) | 80 | 1–200 |
| `max_pages` per source thread | 3 | 1–10 |
| `max_requests` for message reads, excluding existing rate-limit retries/name lookup | 20 | 1–40 |

All limits must be integers. Repeated targets are fetched once; cycles and repeated
pagination tokens stop safely. The reader uses the existing account, OAuth scopes
and GET message APIs without sending messages, switching identity or widening access.

API contracts: [get a message](https://open.feishu.cn/document/server-docs/im-v1/message/get.md)
and [list messages](https://open.feishu.cn/document/server-docs/im-v1/message/list.md).
Behavior is covered by synthetic Node tests imported by `.tests/feishu.test.mjs`.
