# 通过企业微信邀请同事协助

求助围绕当前 Cindy 会话。默认由 Agent 根据已知上下文写两到四句摘要，说明问题、已有进展或卡点、需要协助的原因及希望同事提供什么帮助。保留事实与待确认点，去掉凭证、无关私密信息和完整历史。

1. 与用户核对共享范围。接受邀请的人可以进入原会话，查看历史、工具结果和附件，并使用同一任务权限，邀请可转发。通过 `cindy_helper.list_tools({category:"control"})` 发现 `create_shared_task_invitation`，调用获取当前会话的真实邀请回执。
2. 生成 UUID v4 作为 `requestId`，通过 `help_prepare` 写入摘要 `summary`、可选主题 `title` 和共享回执 `sharing`（`sessionId` 映射为 `sourceSessionId`，`sharedTaskId` 与 `invitationLink` 原样传递）。已有草稿可用 `help_attach_invitation` 附入回执，恢复草稿用 `help_get`。
3. 用户在卡片中预览并复制完整协助正文与共享链接，直接在企业微信里转发给同事。
4. 如果用户明确要求由已连接的智能机器人直接发送到某个最近会话，须先用 `office_call` 调用 `message/aibot/sessions/list`（或 `identity/whoami` 发给自己）唯一匹配目标会话，向用户确认目标、正文和共享范围后，再传 `confirmed: true` 调用 `message/aibot/send`。结果未知时先在企业微信核对，禁止自动重试。

停止共享请使用 Cindy 原生的任务共享管理入口。
