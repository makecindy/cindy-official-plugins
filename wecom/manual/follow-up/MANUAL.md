# 企业微信任务跟进（follow_card / follow_read_replies）

本能力用于**任务推进跟进**，不是用来替用户和同事闲聊。

典型场景：你刚通过企微智能机器人向某个已互动会话或群发出了请求（例如索要信息、确认方案或申请权限），需要等对方回复后再继续推进当前 Cindy 任务。

## 1. 发起跟进

- 在确认发出企微请求后，调用 `follow_card({ chat_id, target_name, goal })`：
  - `chat_id`：刚通过 `message/aibot/sessions/list` 或 `whoami` 确认的会话 ID；
  - `goal`：一句话写清在等什么回复、拿到后要继续做什么；
  - 省略 `auto_start` / `max_turns` / `duration_hours` / `auto_reply` / `pause_on_self_reply`，自动继承用户本机固化偏好（默认自动开启、最多 5 轮、等待 72 小时）。
- 插件**平时不占企微机器人长连接**；只有在有活跃跟进卡片时才按需建立 WebSocket 监听，跟进全部结束后自动断开。

## 2. 冲突感知与处理

- 企业微信规定同一个智能机器人全网只能建立一条 WebSocket 长连接。
- 若检测到 `disconnected_event`（例如 Cindy 桌面端「设置 → IM 机器人 → 企业微信」或其他设备正在占用同一机器人），插件会**立即停止重连**，避免互踢，并在跟进卡片上标出「长连接冲突」提示用户先停用桌面端企微 IM 再点击「重试连接」。更换或断开机器人会结束旧跟进，需要在新机器人下重新发起。

## 3. 收到回复被后台唤醒时的处理

1. **先读回复原文**：企业微信无远程拉取聊天历史接口，入站回复由插件实时缓存在本地。唤醒后先调用 `follow_read_replies({ card_id })` 读取当前任务、当前机器人下对应卡片的缓存回复（长文本可能截断）（不要直接盲信事件摘要）。
2. **拿到信息立刻干活**：直接继续推进原任务，无需为客套反复发消息。若推进受阻需补问：
   - `auto_reply=true` 时可在目标范围内通过 `message/aibot/send`（`confirmed: true`）简短追问；
   - `auto_reply=false` 时先汇报拟发内容请用户确认。
3. **自动收尾**：拿到结果或任务完成时，调用 `follow_card({ card_id, finish: true, to_latest: true, status_note: "<最终结论>" })` 停止监听与后台调度。
