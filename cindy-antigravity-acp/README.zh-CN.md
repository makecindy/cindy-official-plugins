# Antigravity

在支持的 Cindy 版本上，Google 要求验证账号时，任务内会自动展开扫码卡。扫码或点开链接即可前往 Google 官方页面；插件在本机核对原会话与本次检查的 Google 账号。等待期间切换账号或无法确认身份时，任务继续等待；原账号恢复后，任务在原对话继续。任务结束时清理临时诊断日志。

在 Cindy 0.1.148 或更高版本的「插件」市场安装 Antigravity。打开插件设置检测或安装 `agy`；账号统一在「设置 → 模型供应商 → Antigravity」里添加和管理，可以登录多个 Google 账号、查看各自的用量并在账号之间分配任务。然后从模型选择器选择 Antigravity 运行任务；模型列表会优先展示直选模型，将 Antigravity 内置的 Orchestrator 编排模式（不支持调节思考档位）排在末尾并附带说明。远程调用和分享需要支持插件引擎分享的宿主。这类任务里 Antigravity 可以提问和显示步骤，agy 1.5.18 及以上还能启动子 Agent 和设定时提醒；Antigravity 自带的文件、命令和浏览器工具在这类任务里保持关闭，由任务所在电脑上的 Cindy 工具代替。在 macOS、Windows 和 Linux 上，默认账号和新增账号使用 agy 1.5.19 及以上版本时，这类任务统一由 Antigravity 默认 Agent 运行，并通过 hooks 和独立的 Gemini 目录（保留空的全局 `config/` 并链接账号的 `antigravity-cli` 数据目录，兼容文件令牌登录、SSH 会话及历史恢复）隔离本机全局 MCP 服务与插件，避免自定义 Agent 的四倍 Gemini 配额消耗。当 `agy` 将 MCP 工具返回的图片、视频或超长输出落盘到当前会话自身的 `.system_generated/steps/` 目录时，fail-closed 的 `PreToolUse` 校验闸门仅对这些经核实的当前会话落盘文件放行 `read_file`，在保持宿主机文件完全隔离的前提下支持跨机读图与审片。旧版 agy 仍使用受限的自定义 Agent。两种方式下，Antigravity 都仍会把它所用主目录里技能的名称和说明告诉模型（默认账号即你自己的 `~/.agents/skills`）。这类任务还会接收 Cindy 为整个会话传来的指令（ACP `systemPrompt`，例如支持传递的 Cindy 版本中的自定义提示词），追加到 Agent 的指令里；本机任务暂不接收。

从 agy 1.5.26 起，ACP 服务器默认采用懒加载。本机任务以及远程和分享任务都会请求直接加载该任务登记的 MCP 服务器，让已按预算压缩的 Cindy 工具保持直连调用，避免退回 `call_mcp_tool`。在远程和分享任务中，如果 agy 仍走懒加载入口，hook 会校验目标服务器是否在该任务中登记。

在支持 `google-generative-ai` 宿主模型路由的 Cindy 版本上，Antigravity 还会作为执行引擎出现在兼容的 Cindy Gemini API 模型供应商（如 Google Gemini API 或自定义 `google-generative-ai` 端点）下。这类本机任务会以 `modelProvider: "gemini"` 启动 `agy`，经 Cindy 单会话环回代理和短时口令转发推理请求，并使用独立的会话数据目录（`antigravity-cli-host-routed`），真实 API Key 不会进入插件，也不影响已有的 Google 账号订阅池。

Antigravity 生成的图片一保存就会显示在 Cindy 里，本机任务和远程、分享任务都一样。远程和分享任务（agy 1.5.19 及以上，hooks 模式）里，Antigravity 可以生成图片，也可以编辑同一会话里的图片：用户附上的图片、通过 `cindy_exec` `Read` 读到的图片和它之前生成的图片。fail-closed 的 `PreToolUse` 校验会拒绝 agy 所在电脑上的其他任何文件。任务所在电脑上的 Cindy 支持时，模型用 `cindy_exec` `Write` 加 `media_url` 把生成的图片存进项目：插件把图片路径换成它在 Cindy 里的地址，由 Cindy 写入它已为该任务保存的图片；不支持时图片只留在聊天里。

## 直接添加 Enterprise Gateway 账号（Windows）

在 Windows 上直接添加网关账号时，保留插件的默认开关即可。只有使用 Cindy 自定义 Gemini 连接时，才需要切换认证方式。

在 Cindy「设置 → 模型供应商」中打开当前 Antigravity 插件对应的 Google Gemini，展开「订阅账号」，点击「添加账号」，选择 **Enterprise Gateway**。在密钥框填写 API 密钥并确认，接着在 Cindy 表单中填写网关基础地址和可选的账号名称。地址可含自定义端口和基础路径，请勿包含密钥、查询参数或模型路径。

省略协议时默认使用 HTTPS。只有明确输入以 `http://` 开头的地址（例如 `http://gateway.example.test:3000`）、开启账号表单的「允许 HTTP」并在 Cindy 弹窗中核对地址、接受风险，才会使用 HTTP。HTTP 会明文传输密钥和对话内容。取消后不会连接或保存。升级前添加的 HTTP 账号需要重新登录并确认，原有 HTTPS 账号可继续使用。

密钥从首次验证起绑定到该账号的协议、主机、端口和基础路径。即使验证失败也不能带同一条输入的密钥改投其他地址。改地址请取消并重新添加。HTTP 与 HTTPS 都通过本机临时端口转发，`agy` 仅接收临时口令。代理校验 HTTPS 证书，不会自动降级或跟随重定向。

每个账号有独立目录，密钥、名称和地址由 Windows DPAPI 按当前用户及账号加密。账号只用于本机。正常情况下由 agy 加载模型列表，发现失败会阻止登录。若系统已有管理配置，只能选择「仅保存」，此时未验证密钥，也不会向此账号分配型号。系统限制解除后可刷新账号并核对模型。若只想使用一个账号，在账号列表中关闭其他账号的任务分配。重新登录可更新密钥。更换地址或名称请新建账号。移除账号不代表供应商已撤销密钥，Cindy 也可能保留加密的账号目录。

### 账号恢复与故障排查

- 添加账号时请将电脑上的 Cindy 窗口切到前台。若上一次操作已取消但表单仍在，请先关掉旧表单，等几秒后再试。插件会忽略已经取消的登录请求。
- 如果 Windows 无法读取已有凭证，请先确认当前 Windows 用户，再用原账号名称和地址重新登录。只有确认修复、网关验证成功且旧文件未变动时才会替换凭证。系统管理策略生效时无法修复。若无法确认原账号，请另建账号。
- 模型选择器可恢复最近 24 小时内的网关模型、工作模式和 CLI 返回的思考档位。此缓存仅用于展示，不用于登录或决定账号权限。移除账号后，缓存中的型号可能暂时仍显示。刷新账号可重新检查可用模型。
- 网关错误最多读取 64 KiB。插件保留状态码和有效的重试时间，截短错误消息并遮盖已知凭证。遇到重定向请核对最终地址。

## 通过 Cindy 自定义 Gemini 连接使用网关

使用 agy 1.5.29 或更高版本。在插件设置里开启「通过 Enterprise Gateway 使用 Cindy 的 Gemini 连接」。在 Cindy 的「模型供应商」里为每个账号新建一个有清晰名称的连接，填写 HTTPS 基础地址和 API 密钥，选择 Gemini 原生协议（`google-generative-ai`），启用网关提供的准确型号。选择目标供应商、模型和 **Antigravity** 引擎。切换供应商即可切换凭证。原有 Antigravity 入口保留 Google 登录和 Gemini API 模式。

该引擎只用于本机，插件只接收短期会话凭证。上游需接受 Cindy 使用的 Gemini API 密钥认证方式。系统受管配置优先，此时独立连接会停止启动。如需调整受管配置，请联系管理员。网关发现失败并回退至内置列表时，插件会停止会话，避免把请求交给其它模型。

## 系统管理的 Enterprise Gateway

当官方 `agy` 在账号检查中明确报告已通过 Enterprise Gateway 认证时，插件会在账号信息中标注 Enterprise Gateway。若同次检查还能确认网关地址，账号名称会显示 `Gateway · gateway.example.test` 这样的主机名。插件不会展示路径、查询参数或密钥，也不会把 Google 订阅额度当作企业余额。网关和密钥仍由 `agy` 使用的企业配置管理，切换 Google 账号不能覆盖管理员策略。

## Windows 11 上其他应用也开始卡顿

长时间频繁运行短命令后，可以在运行 `agy` 的那台 Windows 电脑上拖动其他应用的窗口。如果拖窗或滚动也掉帧，即使 CPU 和 GPU 总占用看起来很低，卡顿也已波及整个桌面。一份 Windows 11 build 26300.9974、`agy` 1.5.20 的现场报告记录到，每次 `run_command` 都会创建一个临时隔离桌面，桌面关闭后，Windows 桌面窗口管理器（`dwm.exe`）仍保留相应的合成对象。[AGY #1188 及 Windows 11 现场记录](https://github.com/google-antigravity/antigravity-cli/issues/1188#issuecomment-7307597806)

要减缓后续累积，可以把审批要求相同的相关短命令合成一份可供审阅的脚本。例如，在一次 `run_command` 调用中循环检查一批文件。沿用原有隔离和审批，需要单独审批的步骤仍单独执行。批处理可以减少新建隔离桌面的次数，已经累积的对象仍会保留。

[上游源码与 CLI 说明](https://github.com/makecindy/cindy-antigravity-plugin/tree/768ffa8d26f2e5ea9f0e6e3476d0c49dc1b8681d)
