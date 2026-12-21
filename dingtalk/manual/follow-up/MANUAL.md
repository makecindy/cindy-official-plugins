# 钉钉任务跟进（follow_card / follow_read_replies）

本能力用于**任务推进跟进**，不是替用户和同事闲聊。

典型场景：你刚以用户本人身份在钉钉私聊或群里发出请求（索要信息、确认方案、申请权限），需要等对方回复后继续推进当前 Cindy 任务。

## 1. 发起跟进

- 确认消息已发出后，调用 `follow_card({ chat_id | user_open_id, target_name, goal })`：
  - 群聊传 `chat_id`：群的 `openConversationId`（`im` 服务的 `search_groups` 等工具返回）；
  - 单聊传 `user_open_id`：对方的 `openDingTalkId`（`contact` 服务的 `search_contact_by_key_word` 返回）；两者只能传一个；
  - `goal`：一句话写清在等什么回复、拿到后要做什么；
  - 省略 `auto_start` / `max_turns` / `duration_hours` / `auto_reply` / `pause_on_self_reply` 时沿用本机偏好（默认自动开启、最多 5 轮、等待 72 小时）。
- 插件为每张活跃卡片建立一条钉钉**个人消息订阅**（指定群或与指定人的单聊），到期、结束或暂停即取消；只在有活跃卡片时保持事件长连接。
- 订阅需要组织开启 CLI 访问。返回 `FOLLOW_SUBSCRIBE_FAILED` 时把 `message` 里的开通指引转告用户，不要反复重试。

## 2. 被唤醒后的处理

1. **先读原文**：调用 `follow_read_replies({ card_id })`，不要只看事件摘要。需要更多上下文时用 `im` 服务的消息读取工具（读操作）。
2. **拿到信息立刻干活**，不为客套发消息。需要追问时：
   - `auto_reply=true`：可在目标范围内用 `chat` 服务的 `send_personal_message`（`confirmed: true`）简短追问；
   - `auto_reply=false`：先汇报拟发内容并请用户确认。
3. **收尾**：目标达成后调用 `follow_card({ card_id, finish: true, to_latest: true, status_note: "<最终结论>" })`。

## 3. 状态与限制

- `follow_settings` 查看默认设置、当前任务的卡片和长连接状态；`set_follow_settings` 修改默认设置。
- 达到轮次上限、到期或用户在钉钉亲自回复（开启 `pause_on_self_reply` 时）会自动停止或暂停，卡片上可「继续跟进」。
- 由其他插件共享的钉钉账号无法建立事件长连接（`FOLLOW_NEEDS_DIRECT_ACCOUNT`），请用户在本插件设置直接连接账号。
- 切换授权应用或断开账号会暂停所有跟进，需要重新开启。
