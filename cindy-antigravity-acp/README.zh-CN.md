# Antigravity

从 agy 1.6.0 起，插件通过 `agy login` 直接打开 Google 授权页，避开可能黑屏的本地登录页。单独添加的账号继续使用各自的主目录和文件存储。旧版 agy 沿用 ACP 登录流程。

在支持的 Cindy 版本上，Google 要求验证账号时，任务内会自动展开扫码卡。扫码或点开链接即可前往 Google 官方页面；插件在本机核对原会话与本次检查的 Google 账号。等待期间切换账号或无法确认身份时，任务继续等待；原账号恢复后，任务在原对话继续。任务结束时清理临时诊断日志。

在 Cindy 0.1.148 或更高版本的「插件」市场安装 Antigravity。打开插件设置检测或安装 `agy`，也可在此为 `agy` 设置代理与网络相关的环境变量（`HTTPS_PROXY`、`HTTP_PROXY`、`NO_PROXY`、`GODEBUG`、`SSL_CERT_FILE`、`SSL_CERT_DIR`，代理地址不能包含账号密码；留空则沿用 Cindy 默认环境）；账号统一在「设置 → 模型供应商 → Antigravity」里添加和管理，可以登录多个 Google 账号、查看各自的用量并在账号之间分配任务。每个账号只会分到其套餐提供的模型；原有登录退出时，模型列表取自提供模型最多的已登录账号。然后从模型选择器选择 Antigravity 运行任务；模型列表会优先展示直选模型，将 Antigravity 内置的 Orchestrator 编排模式（不支持调节思考档位）排在末尾并附带说明。远程调用和分享需要支持插件引擎分享的宿主。这类任务里 Antigravity 可以提问和显示步骤，agy 1.5.18 及以上还能启动子 Agent 和设定时提醒；Antigravity 自带的文件、命令和浏览器工具在这类任务里保持关闭，由任务所在电脑上的 Cindy 工具代替。在 macOS、Windows 和 Linux 上，默认账号和新增账号使用 agy 1.5.19 及以上版本时，这类任务统一由 Antigravity 默认 Agent 运行，并通过 hooks 和独立的 Gemini 目录（保留空的全局 `config/` 并链接账号的 `antigravity-cli` 数据目录，兼容文件令牌登录、SSH 会话及历史恢复）隔离本机全局 MCP 服务与插件，避免自定义 Agent 的四倍 Gemini 配额消耗。当 `agy` 将 MCP 工具返回的图片、视频或超长输出落盘到当前会话自身的 `.system_generated/steps/` 目录时，fail-closed 的 `PreToolUse` 校验闸门仅对这些经核实的当前会话落盘文件放行 `read_file`，在保持宿主机文件完全隔离的前提下支持跨机读图与审片。旧版 agy 仍使用受限的自定义 Agent。两种方式下，Antigravity 都仍会把它所用主目录里技能的名称和说明告诉模型（默认账号即你自己的 `~/.agents/skills`）。这类任务还会接收 Cindy 为整个会话传来的指令（ACP `systemPrompt`，例如支持传递的 Cindy 版本中的自定义提示词），追加到 Agent 的指令里；本机任务暂不接收。

在 macOS 和 Linux 上，agy 1.5.32 的登录页可能一片空白。保持 Cindy 登录流程运行，关闭空白标签页，回到 Cindy 点「重新打开」。只有这个本地登录页会改用 HTTP。如果页面正常，点「不用了」后继续登录即可。此功能需要系统安装 `lsof` 和网址打开工具（`open` 或 `xdg-open`）。

从 agy 1.5.26 起，ACP 服务器默认采用懒加载。本机任务以及远程和分享任务都会请求直接加载该任务登记的 MCP 服务器，让已按预算压缩的 Cindy 工具保持直连调用，避免退回 `call_mcp_tool`。在远程和分享任务中，如果 agy 仍走懒加载入口，hook 会校验目标服务器是否在该任务中登记。

在支持 `google-generative-ai` 宿主模型路由的 Cindy 版本上，Antigravity 还会作为执行引擎出现在兼容的 Cindy Gemini API 模型供应商（如 Google Gemini API 或自定义 `google-generative-ai` 端点）下。这类本机任务会以 `modelProvider: "gemini"` 启动 `agy`，经 Cindy 单会话环回代理和短时口令转发推理请求，并使用独立的会话数据目录（`antigravity-cli-host-routed`），真实 API Key 不会进入插件，也不影响已有的 Google 账号订阅池。

在 macOS 和 Linux 上使用 agy 1.6.2 及以上版本时，本机任务也能回复需要逐次确认工具调用的消息，例如接入 Cindy 的群聊里其他成员发来的消息。处理这类消息时，Antigravity 每次调用工具前都会先询问 Cindy，子 Agent 的调用也一样，由 Cindy 按该聊天的规则决定。Antigravity 里已保存的放行规则不会跳过这一步。检查无法进行时，该次调用会被拒绝，或任务停止。调用被拒绝后，Antigravity 会结束本轮，有时不会附带文字回复。其他消息沿用 Antigravity 原有的权限流程。Windows、远程任务和分享任务暂不支持。

Antigravity 生成的图片一保存就会显示在 Cindy 里，本机任务和远程、分享任务都一样。远程和分享任务（agy 1.5.19 及以上，hooks 模式）里，Antigravity 可以生成图片，也可以编辑同一会话里的图片：用户附上的图片、通过 `cindy_exec` `Read` 读到的图片和它之前生成的图片。fail-closed 的 `PreToolUse` 校验会拒绝 agy 所在电脑上的其他任何文件。任务所在电脑上的 Cindy 支持时，模型用 `cindy_exec` `Write` 加 `media_url` 把生成的图片存进项目：插件把图片路径换成它在 Cindy 里的地址，由 Cindy 写入它已为该任务保存的图片；不支持时图片只留在聊天里。

## 通过 Cindy 自定义 Gemini 连接使用网关

使用 agy 1.5.29 或更高版本。在插件设置里开启「通过 Enterprise Gateway 使用 Cindy 的 Gemini 连接」。在 Cindy 的「模型供应商」里为每个账号新建一个有清晰名称的连接，在 Cindy 中填写基础地址和 API 密钥（建议使用 HTTPS），选择 Gemini 原生协议（`google-generative-ai`），启用网关提供的准确型号。选择目标供应商、模型和 **Antigravity** 引擎。切换供应商即可切换凭证。原有 Antigravity 入口保留 Google 登录和 Gemini API 模式。

该引擎只用于本机，插件只接收短期会话凭证。上游需接受 Cindy 使用的 Gemini API 密钥认证方式。系统受管配置优先，此时独立连接会停止启动。如需调整受管配置，请联系管理员。网关发现失败并回退至内置列表时，插件会停止会话，避免把请求交给其它模型。

Gateway 开关按本机 Cindy 账号和插件来源分别保存。从按路径保存开关的版本升级后，请在移动安装目录前先打开一次插件设置。如果安装目录已经改变，请检查开关，必要时重新开启。

## 系统管理的 Enterprise Gateway

当官方 `agy` 在账号检查中明确报告已通过 Enterprise Gateway 认证时，插件会在账号信息中标注 Enterprise Gateway。若同次检查还能确认网关地址，账号名称会显示 `Gateway · gateway.example.test` 这样的主机名。插件不会展示路径、查询参数或密钥，也不会把 Google 订阅额度当作企业余额。网关和密钥仍由 `agy` 使用的企业配置管理，切换 Google 账号不能覆盖管理员策略。

## Gemini 额度

Cindy 优先通过 `agy` 的 `/usage` 查询额度。在 macOS 和 Linux 上，如果打印模式提示当前地区无法使用 Antigravity，Cindy 会尝试从同一账号的 [CLI 状态栏](https://antigravity.google/docs/cli/statusline/) 读取 Gemini 的五小时和每周额度。需要系统提供 `/usr/bin/script` 和 `/usr/bin/mkfifo`，且当前 `agy` 版本能在状态栏中提供额度数据。无需打开 Gemini 窗口。

查询时会短暂启动本地终端会话，不发送模型请求，也不保存 CLI 设置。Cindy 只接收额度信息。未读到的额度保持未知，Google 登录和账号验证流程不变。

## Windows 11 上其他应用也开始卡顿

长时间频繁运行短命令后，可以在运行 `agy` 的那台 Windows 电脑上拖动其他应用的窗口。如果拖窗或滚动也掉帧，即使 CPU 和 GPU 总占用看起来很低，卡顿也已波及整个桌面。一份 Windows 11 build 26300.9974、`agy` 1.5.20 的现场报告记录到，每次 `run_command` 都会创建一个临时隔离桌面，桌面关闭后，Windows 桌面窗口管理器（`dwm.exe`）仍保留相应的合成对象。[AGY #1188 及 Windows 11 现场记录](https://github.com/google-antigravity/antigravity-cli/issues/1188#issuecomment-7307597806)

要减缓后续累积，可以把审批要求相同的相关短命令合成一份可供审阅的脚本。例如，在一次 `run_command` 调用中循环检查一批文件。沿用原有隔离和审批，需要单独审批的步骤仍单独执行。批处理可以减少新建隔离桌面的次数，已经累积的对象仍会保留。

[上游源码与 CLI 说明](https://github.com/makecindy/cindy-antigravity-plugin/tree/768ffa8d26f2e5ea9f0e6e3476d0c49dc1b8681d)

## 在 macOS 上手动恢复单个旧任务

异常退出后，旧钩子可能在每次恢复时拒绝工具调用。只有通过受影响任务的调用记录确认了旧钩子的确切目录，才能使用仓库中的离线工具。先停止所有使用该目录的插件和 agy 进程，包括启动中或暂停的进程，操作期间保持停机。仅凭目录名或套接字缺失无法确认归属，有疑问时停止操作。

使用 Node 22，在仓库根目录把 `DIR` 设为原系统临时目录下该目录的真实绝对路径。不要更改临时根目录或使用通配符。以下检查不会改动文件。

```sh
node scripts/recover-agy-gate.mjs inspect "$DIR"
```

将输出的候选标识保存为 `ID`。它只能核对文件身份。独立确认归属并停机后，运行 `node scripts/recover-agy-gate.mjs isolate "$DIR" --verified-owner-and-stopped "$ID"`。工具只将 `.agents/hooks.json` 在原目录改名为 `hooks.json.cindy-disabled`。恢复原任务后，检查受限工具是否仍逐次询问。如果命令失败，先核对两个文件名的现状。

如需回退，再次停机，使用原标识运行 `node scripts/recover-agy-gate.mjs restore "$DIR" --verified-owner-and-stopped "$ID"`。遇到冲突不得覆盖。
