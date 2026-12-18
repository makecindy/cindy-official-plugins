# 连接钉钉账号与开通 CLI 访问

插件以用户本人身份调用钉钉官方 MCP（`mcp-gw.dingtalk.com`）。需要两件事都就绪：**连接钉钉账号**，以及组织**开启 CLI 访问**。

## 1. 连接账号（插件详情页）

按页面显示的选项之一：

- **组织应用**：用户所在 Cindy 组织已在组织后台开启「钉钉插件」授权时，页面显示「连接账号」，点一下即可，用户不需要填写任何凭证。
- **Cindy 官方应用**：可用时显示「用 Cindy 官方应用连接」。
- **自己的钉钉应用**：在钉钉开发者后台（open-dev.dingtalk.com）创建企业内部应用，复制 AppKey / AppSecret 填入页面；在应用「安全设置」登记页面给出的回调地址 `https://feishu-hook.cindy.app/dingtalk/plugin/oauth/callback`，开通通讯录个人信息读权限并发布版本，再点「连接账号」。

不要在聊天里索要 AppSecret、令牌或授权码；凭证只在插件设置页由用户自己填写，Cindy 加密保存。

## 2. CLI 访问

钉钉官方 MCP 只接受组织允许「CLI 访问」的账号。调用 `call_tool({ name: "access_status" })` 查看原因：

| reason | 含义与处理 |
|---|---|
| `enabled` | 已开启，可直接使用 |
| `cli_not_enabled` | 组织未开启。管理员登录开发者后台 → 开发者设置 →「CLI 访问管理」开启；或 `request_access` 申请 |
| `user_not_allowed` | 只允许指定成员，用户不在名单内；可 `request_access` 申请 |
| `user_forbidden` | 组织禁止成员使用 CLI 访问 |
| `channel_required` / `channel_not_allowed` | 组织只允许指定渠道；Cindy 暂无钉钉登记的渠道码，请管理员放开渠道限制 |
| `enterprise_not_authorized` | 企业暂未获准使用钉钉官方 MCP |
| `no_auth` | 授权无效，重新连接账号 |

申请开通：先 `call_tool({ name: "request_access" })` 取管理员列表，让用户选择后，带 `adminStaffId` 与 `confirmed: true` 再调用一次。也可以让用户在插件设置的「CLI 访问」区域点「申请开通」。

## 3. 常见问题

- `DINGTALK_PAT_REQUIRED`：该操作需要钉钉「行为授权」，请用户按钉钉客户端提示完成授权。
- `DINGTALK_SERVER_NOT_FOUND`：该 MCP 服务未对当前企业开放。
- 账号由其他插件共享时，消息、文档等调用照常可用，但无法建立跟进所需的事件长连接；请在本插件直接连接账号。
- 本插件需要 Cindy 0.1.176 及以上。插件自带的本地进程负责为钉钉请求附加两个鉴权请求头，不依赖宿主的多请求头注入。
