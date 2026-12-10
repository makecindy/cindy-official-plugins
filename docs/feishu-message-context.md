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
same message ID. Card text and sender names use existing best-effort logic.

## Images, files, audio and video

Message lists, merged-forward expansion and hydrated search return `resources`.
The context reader returns `resources` on each node. Each resource's `download`
can be passed directly to `call_tool`, for example:

```json
{"name":"media_download","args":{"message_id":"om_example_forward","file_token":"img_example","resource_type":"image"}}
```

`source_message_id` identifies the original message, while
`download.args.message_id` may identify the enclosing merged forward.
`forward_message_ids` retains the explicit ancestry. `message_id_candidates`
lists candidates for the same resource, preferring a successfully read enclosing
forward, then outer ancestors through the original message. Ordinary messages
use their own ID. No IDs are inferred from text or links. Feishu permissions and
message-type restrictions still apply; not every forward or card is downloadable.

- Standalone images, rich-text images and video previews use `resource_type=image`.
  Display the successful response's `xdt_image_url` with Markdown image syntax.
- Files, audio and video use `resource_type=file`. `requires_save_dir=true` means
  the Agent must supply **top-level** `save_dir` on `ghost_call`. When a filename
  is available, the download includes its basename as `filename`; `file_name`
  retains the original display name. Report the actual saved location on success.
- Duplicate images in `content` and `content_v2` are deduplicated per message.
  Deleted, malformed or unsupported content does not produce guessed download
  parameters; the original message content remains available.
- Resource `status=not_downloaded` means discovery only. Message `complete` does
  not mean its resources downloaded successfully. A denied source-thread read
  does not establish that its forwarded snapshot's resources are unavailable.

`234003` means the message ID and resource key do not match. Check the `download`
parameters and explicit candidates while keeping the resource key and type;
do not guess a different resource type, switch accounts or bypass restrictions.
`234043` means Feishu rejected resource download for that message type; report
the actual failure. The downloader executes only the supplied parameters and
does not automatically retry candidates.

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
and [list messages](https://open.feishu.cn/document/server-docs/im-v1/message/list.md),
plus [download message resources](https://open.feishu.cn/document/server-docs/im-v1/message/get-2.md).
Behavior is covered by synthetic Node tests imported by `.tests/feishu.test.mjs`.
