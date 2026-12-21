# 通过钉钉邀请同事协助当前会话

用户希望请同事或某个群一起看当前任务时使用。消息以**用户本人身份**发出（钉钉 `chat` 服务的 `send_personal_message`），对方点链接加入当前 Cindy 会话。

## 流程

1. 生成 UUID v4 作为 `requestId`，调用 `help_prepare`：
   - `summary`：Agent 根据上下文自动整理两到四句：正在解决的问题、进展或卡点、为什么需要对方、希望对方做什么。只写已知事实，不复制完整历史，不让用户手填；
   - 用户已点名对象时放入 `recipientQuery`（姓名或群名），页面会预填搜索框。
2. 先发现 `cindy_helper` 的 control 类目，确认存在 `create_shared_task_invitation` 后调用它（默认当前任务）。把回执的 `sessionId` 作为 `sourceSessionId`，连同 `sharedTaskId`、`invitationLink` 交给 `help_attach_invitation`（或直接放进 `help_prepare` 的 `sharing`）。不要自造链接。
3. 页面里用户自己搜索并选择同事或群、可选补充、预览，勾选已了解共享范围后发送。Agent 不调用 `help_search_people` / `help_review` / `help_send`。
4. 用 `help_get` 重新打开记录；用户带回答复后调用 `help_record_answer` 记录。

## 规则

- 共享范围：对方会看到原任务的完整历史、工具结果和附件，并可使用同一个 Agent 及任务现有权限。
- 发送结果为「待核对」时，不要新建请求重发；只能在页面 55 分钟内用同一编号重试（同一幂等键，不会重复发送）。
- 未开启 CLI 访问、账号未连接等错误，按返回的 `message` 转告用户处理办法。
- 若需要在发出邀请后等待对方回复，可再用 `follow_card` 跟进（见 follow-up 手册）。
