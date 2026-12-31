# Kiro Harness for Cindy (Unofficial) (`kiro-acp`)

通过 Agent Client Protocol（ACP）把本机安装的 [Kiro CLI](https://kiro.dev/cli/)（`kiro-cli`）接入 Cindy，作为本地任务执行引擎。

本插件由社区独立开发，未经 Kiro 认可。

## 在 Mac 上跑通第一个任务

任务在安装插件的 Mac 上执行，模型请求由本机 Kiro CLI 使用你自己的 Kiro 账号发起。插件要求 Cindy 0.1.155 或更高版本。

1. 在执行任务的 Mac 上按 [Kiro CLI 官方说明](https://kiro.dev/cli/) 安装 CLI，在终端运行 `kiro-cli login` 完成登录。
2. 安装 Kiro Harness for Cindy (Unofficial)，打开插件设置，确认状态为「已就绪」，并看到读取到的模型数量。若未找到 CLI，将 `which kiro-cli` 返回的完整路径填入设置。
3. 在 Cindy 新建本地任务，从模型选择器的 **Kiro Harness** 分组选择一个模型。若只看到 **Default**，回到插件设置查看读取状态，必要时点「重新检测」。
4. 发送「只回复 OK，无需使用工具」。收到回复后，就可以在同一任务里继续工作。

在 Windows 上，如果 `PATH` 中找不到 `kiro-cli.exe`，插件还会检查 `%LOCALAPPDATA%\Kiro-Cli`。手动指定的 CLI 路径仍然优先。

## 权限与停止

Ask 模式下，我们用一条 shell 命令验证了审批流程。执行 `sleep` 前，Cindy 显示「等待权限确认」，此时可在任务里查看待执行的命令。

在流式回复期间取消，Kiro 已通过 ACP 返回 `stopReason: cancelled`。这条回执确认本轮回复结束。手机拒绝后的文件状态，以及中途停止能否回收已启动的 shell 子进程，仍待单独验收。一个任务可包含多轮回复，任务打开期间 `kiro-cli acp` 可以继续驻留。

## 实测范围

- macOS、Cindy 0.1.160、Kiro CLI 3.8.2。已有 Cindy 任务选用 `claude-opus-5.5`，同一 Kiro 会话记录了相同模型和四轮成功结果。本地 ACP 验证还确认切换到 `deepseek-3.2` 后，Kiro 保存了对应的模型 ID。
- 设置页支持模型目录读取、登录检测、重新检测，以及一键脱敏健康诊断（不含邮箱、路径或凭据，可直接复制报障）。慢速 `/usage` 查询在 worker 中最多等待 45 秒、设置页最多等待 60 秒。可选模型由本机 CLI 和账号决定。设置页还提供仅当前页面内存生效的语言预览（`自动 / 中文 / EN / 日本語 / 한국어`）：自动严格跟随宿主 `app-context.uiLocale`（不支持的语言回退英文），手动选择只影响当前页面、重新打开后恢复自动，不修改宿主语言、不读取系统或浏览器语言，也不落盘保存。
- 设置页可将引擎模式设为自动（优先 v3）、v3 或 v2。保存后仅影响新本机任务；远程工作区仍要求 v3，选择 v2 时会 fail-closed 拒绝启动。配置缺失或无效时安全回退为自动。
- 设置页可用 `kiro-cli update --check` 只读检查 CLI 更新，并仅在用户明确点击后运行 `kiro-cli update` 原地升级。检查更新结果与解析到的 CLI 路径绑定：切换路径会清除旧的更新结果，升级前若解析路径与已检查路径不一致则拒绝执行，升级后的 `--version` 校验也始终绑定本次更新的路径而不会回退采用另一份安装的版本。维护操作串行互斥，支持取消与超时清理，日志自动脱敏 ANSI/控制字符、用户主目录路径、URL 凭据与常见令牌；升级后执行 `--version` 版本校验，不支持原地升级时给出官方手动更新指引。升级不会中断正在运行的任务或其 `kiro-cli` 进程。
- 支持本机工作区、远程工作区（`--cindy-remote-workspace`，通过独立沙箱内的 `cindy-remote` Agent 禁用 Kiro 本地内置工具，仅允许挂载的 Cindy 远程 MCP 工具）、同账号仅宿主工具工作区（`--cindy-remote-workspace --cindy-host-tools-only`）与多账号隔离目录（`--cindy-account-dir`）。跨账号访客工作区（`--cindy-guest-workspace`）暂时停用，收到访客参数时拒绝启动且不回退普通会话。
- 账号池登录通过 `PUT /harnesses` 发布两个固定浏览器登录方式：Google（`kiro-google` → `kiro-cli login --social google`）与 GitHub（`kiro-github` → `kiro-cli login --social github`），支持四语标签；旧 method ID `kiro-cli` 保留为普通 `kiro-cli login` 的兼容别名。两个新方式沿用隔离账号目录预检、取消/超时清理与登录后会话校验；进度只发送 `{ stage: 'waiting-for-browser' }`，失败返回通用错误，不转发登录 URL、验证码、令牌或凭据。已登录账号会先校验现有会话且不隐式登出：同 provider 重新登录可成功，不同或无法确认的 provider 会 fail-closed 拒绝。Builder ID / IAM Identity Center 设备码登录与 Pro 配置仍未发布，等待 Cindy 提供设备码展示 UI。
- 支持套餐/赠送额度余量查询（`usage` / `usageDetail`）、实时上下文窗口环形进度（兼容 ACP V2 与 V3），以及原生 `/compact` 上下文压缩。额度探测仅复用同一已验证账号、同一 CLI 路径与同一账号缓存目录的缓存；探测失败时回退到 24 小时内的旧快照并标记 `stale: true`，在账号缓存目录持久化有上限的指数退避（30 秒起、最多 10 分钟），仅显式 `force` 请求可绕过两者。账号或路径切换绝不复用其他账号的缓存或退避，未识别登录实时查询且不缓存。宿主 `usage` 请求携带 `cindy.usagePreview: true` 且请求 id 非空时，非强制慢探测会在返回最终结果前发送 `cindy/harness-usage-preview` 通知（`{ requestId, usage }`，内容为同账号缓存快照）；预览请求超时返回 JSON-RPC `-32001` 和 `data.reason: "usage-timeout"`，`cindy.retryTimedOutUsage: true` 可绕过超时退避。此能力仅限请求内渐进预览，不做响应返回后的 SWR 后台刷新。诊断仅报告脱敏后的缓存匹配/年龄、活跃状态、退避状态与静态协议就绪度，不额外启动 ACP 进程。
- 对实验模型偶发泄出的工具调用 XML 文本做流式过滤与单次自动纠偏重试，并对瞬时网络/超时错误自动退避重试。ACP 错误附带结构化 `error.data._meta.cindy` 元数据（`usage-limit` 重置时间/模型、脱敏 `network-error` 代理、`auth-required`、`overloaded` 及可操作的 `action-required` 提示），重试遵循 `Retry-After` 并带抖动，且绝不重放工具副作用状态不明的请求。
- 在 Kiro CLI v3 上支持 `_session/steering` 轮次中插话并丢弃被覆盖的旧轮次响应；`todo_list` / `todowrite` 工具调用会转换为 ACP `plan` 步骤清单；`_kiro/terminal/shell_type` 请求会按宿主平台自动应答。
- V3 上下文更新根据累计输出 token 上报步级 `_meta.cindy.requestUsage.outputTokens`；`modelFallback` 会更新当前模型并记录到 stderr。异步 `session/new` 模型目录超时时，从缓存目录生成兜底 `model` 配置项。经校验的 Git worktree 公共目录会加入 `additionalDirectories`，未知协议字段与 `_meta` 扩展字段原样透传。
- 远程工作区支持协商 `_meta.cindy.contextSnapshot` v1（UTF-8 上限 32 KiB、对 `@[` 规则展开转义，并在隔离 Agent 锁定后返回幂等 `snapshotId` 回执），以及上限同为 32 KiB 的 `systemPrompt` append 文本块，仅向 `cindy-remote` Agent 提示词追加一次。不支持、格式异常或超限的快照会回退旧流程且不回执；无效 `systemPrompt` 返回 `-32602`，不会静默丢弃。宿主的快照与提示词私有字段在转发给 Kiro 前剥离。访客、本机与仅宿主工具模式不启用这些能力，访客工作区继续剥离这两类字段。
- 普通远程工作区（`--cindy-remote-workspace`，不含访客与仅宿主工具模式）会通过按需启动的进程内 `127.0.0.1` 回环代理解决已挂载 HTTP/streamable HTTP MCP 服务的工具重名问题（通过 endpoint 事件另行下发 POST 地址的旧版 `type: "sse"` 服务保持直连）：在 `session/new` 前发现宿主本次授权的服务器工具，仅对重名工具暴露 `<服务前缀>__<工具名>`（总长不超过 64 字符）、把 `tools/call` 映射回上游原名，并恢复工具显示标题。HTTP/streamable HTTP 会话会预热一次，`initialize`、`notifications/initialized`、`tools/list` 从缓存握手即时重放，其余响应（尤其是 `tools/call` 与 SSE 流）按原始字节透传、不做整体缓冲。监听使用随机端口与高熵路径 token 并做常量时间校验，只接受回环 `Host`，发给 Kiro 的 `mcpServers` 不含原始 URL 或 headers，日志不输出 token、URL 或请求头；会话关闭/删除、取消、stdin EOF、信号与退出时都会释放路由和已预热会话。不新增 manifest 网络权限，本机、访客与仅宿主工具会话保持直连。可用 `KIRO_ACP_MCP_ALIAS=0` 完全关闭代理，或用 `KIRO_ACP_MCP_WARMUP=0` 只关闭预热。
- 同账号仅宿主工具工作区在显式 `session/new`、`session/load` 或 `session/resume` 时必须提供 `_meta.cindy.hostToolsOnly: true` 与宿主授权的绝对路径 `_meta.cindy.storageDirectory`。插件会把 `sessions/`、`session-index/` 与受限的 `workspace/.kiro/agents/cindy-remote.json` 绑定到该目录，剥离宿主私有字段并将 `cwd` 固定到绑定工作区。历史续接仅允许恢复已绑定目录内 `sessions/<bucket>/<sessionId>/session.json` 中 id 匹配的会话，且对应 `session-index/<bucket>.jsonl` 的最新记录必须为 `add`；缺失、路径穿越、symlink/junction 逃逸、重复匹配与跨目录索引引用都会被拒绝。`session/list`、`session/fork`、`session/delete` 仍保持禁用。每次打开会话（包括每次 load/resume）都必须携带本次明确的唯一 HTTP MCP 配置；禁用内置工具、用户 MCP 配置、资源与 hooks，同时通过既有账号数据目录保留同账号模型登录，不复制凭据。工具调用与权限请求统一改写为 `name: "mcp:<server>:<tool>"`，越界工具事件会以退出码 78 终止入口。仅在会话打开成功、会话 ID 校验通过且受限 Agent 模式锁定完成后才返回 `_meta.cindy.hostToolsOnly: true`。退出清理会先解除临时沙箱链接，绝不删除宿主 `storageDirectory` 内容。

## 实现结构

- `kiro-acp.js` + `bridge.js`：Cindy 与 `kiro-cli` 之间的 ACP JSON-RPC 适配层（兼容 V2 与 V3）：合并同步/异步模型目录、映射 `vibe` → `default` 模式、实时翻译 V3 `session_info_update` 与 V2 `_kiro.dev/metadata` 为 `usage_update`、桥接 `/compact` 到 `_kiro/session/compact`、声明并处理 V3 `_session/steering`（含并发与旧响应丢弃）、将 `todo_list` / `todowrite` 映射为 ACP `plan` 更新、自动应答 `_kiro/terminal/shell_type`、上报步级 `requestUsage`/`modelFallback`、在模型目录超时时以缓存兜底、协商 `contextSnapshot` v1 并在隔离远程 Agent 提示词中追加/转义 `systemPrompt`、放行经校验的 Git worktree 目录、原样透传未知 `_meta` 字段、过滤泄出的工具 XML 与瞬时错误重试，在 `--cindy-remote-workspace` 下以 `cindy-remote` 临时沙箱隔离内置工具（仅开放会话挂载的 `@<mcp>`），强制仅宿主工具模式的单 HTTP MCP、`storageDirectory` 目录内会话包含校验（含带索引的会话 load/resume），并在 `--cindy-account-dir` 下强制目录隔离、严禁回退默认登录。
- `mcp-proxy.js`：普通远程工作区按需使用的回环 MCP 代理，负责发现并缓存握手、重写冲突工具名与 `tools/call` 目标、原字节透传其余响应，并在会话结束或退出时清理路由与上游预热会话。
- `kiro-account-dir.js`：维护按账号隔离的子目录（`HOME`、`KIRO_HOME`、`KIRO_DATA_DIR`、`KIRO_DAEMON_DIR`、Linux XDG 目录及 Windows `USERPROFILE`/`APPDATA`/`LOCALAPPDATA`），剥离宿主环境变量 `KIRO_API_KEY` / `KIRO_TEST_DB_PATH`，并通过纯元数据快照校验隔离登录。
- `worker.js` / `model-queries.js` / `resolve-kiro.js` / `kiro-models.js` / `cli-maintenance.js`：检测 `kiro-cli` 可用性、版本与登录态；无 prompt 探测模型、思考深度与工作模式，并结合 `kiro-cli chat --list-models -f json` 补齐上下文窗口大小与倍率信息，同时提供按 `accountDir` 隔离的 `usage` / `usageDetail` / `accountStatus` / `accountLogin` / `accountLoginCancel` 查询（`accountStatus.models` 只报告该账号自身已验证目录中的模型 ID，`usage` 支持请求内 `cindy/harness-usage-preview` 通知）。`listModels` 不带 `accountDir` 时会合并默认登录与所有已验证且仍登录的隔离账号（最多并发两个探测、带短 TTL 的单账号增量缓存、总刷新时限与瞬时失败沿用上次目录），显式 `accountDir` 绝不会回退到默认或其他账号。另提供带自动回退的 `setEngineMode` 持久化、脱敏 `diagnostics` 诊断报告，以及串行互斥、可取消的 `cliMaintenance` / `cliMaintenanceCancel`（只读检查更新与用户显式触发的原地升级）。登录成功发送 `account-ready` 通知，模型来源变化发送 `model-sources-changed` 通知。
- `main.js`：负责通过 `PUT /harnesses` 上报引擎状态与能力标识（`reportsUsage`、`remoteWorkspace`、`hostToolsOnly`、`accounts`、模型与模式列表）；默认账号未登录但仍有已验证隔离账号时保留号池可用状态并发布其合并模型与模式（持久化到 KV，直到最后一个账号退出或隔离校验失败才清空），响应 `harnesses-refresh-requested` 与账号/模型来源通知触发增量刷新，并与设置页通信刷新额度、引擎模式、检测状态、健康诊断与 CLI 维护，同时转发脱敏后的 `cli-progress` 进度通知。
- 跨账号访客（`--cindy-guest-workspace`）入口暂时停用：入口会以退出码 78 拒绝启动且不回退普通会话，因此插件不会读取或复制分享者的 `auth_kv` 凭据。本机、远程、同账号仅宿主工具与多账号隔离目录不受影响。等 Cindy 提供不复制长期凭据的交付机制后再恢复访客工作区。仅宿主工具入口必须同时传入 `--cindy-remote-workspace` 与 `--cindy-host-tools-only`，缺少任一参数都会以退出码 78 fail-closed。

## 常见问题

- **建会话超时** —— 若看到 `LAZY_CREATE_FAILED`，在执行任务的 Mac 上运行 `kiro-cli whoami` 核对登录，再打开插件设置重新检测。反馈时请附 Cindy 和 Kiro CLI 版本、失败阶段，以及插件日志中的退出码或信号。
- **模型选择器只显示 Default** —— 模型目录仍在读取或读取失败；打开插件设置页可以看到具体状态，再点「重新检测」。
- **请求被限流** —— 请稍后再试。如果 Cindy 仍提示登录，点击「重新登录」可验证现有 Kiro 会话。插件不会自动退出账号。
- **需要登录** —— 在终端运行 `kiro-cli login`（或 `kiro-cli login --use-device-flow`）后点「重新检测」。
- **需要提供给开发者排查** —— 打开插件设置页点击「运行诊断」。诊断报告已脱敏，检查 CLI 版本、登录状态、额度缓存、运行环境与代理设置（不含邮箱、路径或代理凭据），可点「复制报告」直接发送。
- **选择 v2 后远程任务被拒绝启动** —— 远程工作区需要 v3 引擎。请在插件设置中将「引擎模式」改回自动或 v3，再新建任务。
- **访客任务被拒绝启动** —— 跨账号访客工作区暂时停用，等待不复制长期凭据的交付机制；请改用本机、远程或多账号隔离目录工作区。
- **CLI 无法原地升级或升级失败** —— 打开插件设置页点击「检查更新」。若当前安装方式不支持原地升级，按设置页给出的官方命令或 https://kiro.dev/cli/ 手动更新；否则查看脱敏更新日志定位失败步骤后重试。
- **仅宿主工具任务被拒绝启动** —— 请确认宿主同时传入 `--cindy-remote-workspace` 与 `--cindy-host-tools-only`，并在 `session/new`、`session/load` 或 `session/resume` 提供唯一 HTTP MCP 服务及与绑定一致的绝对路径 `storageDirectory`。历史加载/恢复仅接受已位于绑定目录内且 Kiro 会话索引有效的会话；会话列表、分叉与删除仍保持禁用。

- **切换账号后的额度** —— 请在设置页重新检测。额度查询仅复用同一已识别账号及 CLI 路径的缓存；CLI 无法识别账号时实时读取，不缓存额度；探测失败后可在 24 小时内显示带 `stale` 标记的旧缓存，同时按有上限的退避避免反复慢探测，点击「刷新额度」可绕过退避；检测到账号切换后丢弃旧请求的迟到结果。这不等同于多账号会话隔离。

## 开发与测试

```bash
node --test .tests/*.test.mjs
```

## 开源协议

Apache License 2.0，详见 [LICENSE](LICENSE)。
