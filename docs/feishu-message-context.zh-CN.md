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
在不同来源中的版本分别保留。图片和附件保留消息 ID 与资源 key，可继续用
`media_download` 读取；卡片文本和发送者姓名沿用既有 best-effort 处理。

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
[获取消息列表](https://open.feishu.cn/document/server-docs/im-v1/message/list.md)。
脱敏 Node 回归接入 `.tests/feishu.test.mjs`，由现有 CI 真实执行。
