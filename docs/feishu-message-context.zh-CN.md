<p align="right"><strong>简体中文</strong> · <a href="feishu-message-context.md">English</a></p>

# 飞书消息上下文

通过 `list_tools({category: "im"})` 发现 `im_read_message_context`，再调用：

```json
{"name":"im_read_message_context","args":{"message_id":"om_example_reply"}}
```

只有话题 ID 时改传 `thread_id: "omt_example"`，两者二选一。现有消息列表、
合并转发读取及补水搜索返回 `context_references`，可沿其中的 `read` 继续读取。

工具只沿显式的 `root_id`、`parent_id`、`upper_message_id`、`thread_id` 和
`merge_forward` 类型读取关系，不从正文猜 ID、不自动访问任意链接、不无限展开。
合并转发自身的话题与子消息的源话题分别解释；话题列表可能不含根消息，能从
`root_id` 定位时另行补读。

`nodes` 保留各目标的消息，`references` 记录关系。每个节点的 `source` 区分
`current_message`、`forward_snapshot` 和 `source_thread`。`forwarded_messages`
始终是转发快照，保留接口顺序、层级和时间戳；源话题另行按时间升序读取。同一消息
在不同来源中的版本分别保留。卡片文本和发送者姓名沿用既有 best-effort 处理。

## 图片、文件与音视频

普通消息列表、转发展开和补水搜索返回 `resources`；上下文工具在每个 node 返回
`resources`。其中的 `download` 是可直接传给 `call_tool` 的操作，例如：

```json
{"name":"media_download","args":{"message_id":"om_example_forward","file_token":"img_example","resource_type":"image"}}
```

`source_message_id` 是资源所在的原消息 ID；下载用的 `download.args.message_id`
可能是外层合并转发 ID。`forward_message_ids` 保留显式转发链，
`message_id_candidates` 按推荐顺序列出同一资源的消息 ID，不从正文或链接猜 ID。
已读取的转发容器优先，其余候选按外层到原消息排序；没有转发关系时使用原消息 ID。
资源仍受飞书权限和消息类型限制，不保证每个转发或卡片均支持下载。

- 独立图片、富文本图片和视频封面使用 `resource_type=image`，成功后将返回的
  `xdt_image_url` 用 Markdown 图片语法展示。
- 文件、音频、视频使用 `resource_type=file`；`requires_save_dir=true` 时主 Agent
  必须在 `ghost_call` **顶层**提供 `save_dir`。资源有文件名时，download 参数带
  basename `filename`，原始显示名保留在 `file_name`；成功后报告实际保存位置。
- `content` 与 `content_v2` 中相同图片在单条消息内去重。删除、格式损坏或不支持的
  内容不推测下载参数，原消息内容仍保留。
- 资源 `status=not_downloaded` 表示只发现了资源；消息读取 `complete` 不代表图片
  或文件已下载。源话题拒绝读取，也不能据此排除转发快照中的资源可下载。

`234003` 表示消息 ID 与资源 key 不匹配。先核对 `download` 和显式候选，保留资源
key 与类型，不改成文件类型碰运气、不切换账号、不绕过限制。`234043` 表示飞书拒绝
当前消息类型的资源下载，按实际失败报告。下载器只执行给定的一组参数，不自动重试候选。

节点状态为 `complete / partial / unavailable / not_read`，错误、删除、根消息
未发现、响应不完整和分页限制均明确返回。源话题拒绝访问不会丢弃可读的转发快照。
顶层 `complete` 只覆盖已发现关系，不推测未公开的引用或链接。可通过 `read` 再次
有界读取，或通过 `continuation` 继续有效分页；页中断时重读该页，不跳过未保留内容。

| 上限 | 默认 | 范围 |
| --- | --- | --- |
| `max_depth`（起点为 0，接口附带快照不增加深度） | 2 | 0–4 |
| `max_messages`（含快照和跨来源版本） | 80 | 1–200 |
| `max_pages`（每个源话题） | 3 | 1–10 |
| `max_requests`（消息读取，不含既有底层限流重试及姓名查询） | 20 | 1–40 |

上限参数须为整数。相同目标只请求一次，循环引用和重复分页 token 会安全停止。
工具沿用现有账号、OAuth scope 和消息 GET 接口，不发消息、不切换身份、不扩大权限。

API 契约：[获取指定消息](https://open.feishu.cn/document/server-docs/im-v1/message/get.md)、
[获取消息列表](https://open.feishu.cn/document/server-docs/im-v1/message/list.md)、
[获取消息中的资源文件](https://open.feishu.cn/document/server-docs/im-v1/message/get-2.md)。
脱敏 Node 回归接入 `.tests/feishu.test.mjs`，由现有 CI 真实执行。
