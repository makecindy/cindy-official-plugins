# Kimi Code（非官方）

在 Cindy 中直接调用本机 Kimi Code CLI 执行任务、管理国内（`kimi.com`）与国际（`kimi.ai`）多账号、查看 5 小时 / 7 天 / 月度额度，也可搭配 Cindy 模型供应商使用；需要跨端操控 `kimi web` / Kimi Desktop 持久会话时，在设置页拨开开关即可启用。

> 本插件为独立非官方社区插件，与月之暗面（Moonshot AI）无隶属或背书关系。

## 核心能力

- **开箱即用的一键安装与更新**：未检测到 CLI 时可在设置页直接选择国内源（`code.kimi.com`）或国际源（`code.kimi.ai`）一键下载安装官方独立二进制，自动校验 SHA-256 并支持进度条、取消与代理环境变量；同时兼容已安装的 `@moonshot-ai/kimi-code` npm 全局包（`dist/main.mjs`）与自定义路径。检测到老版本（`< 2.11.0`）会自动提示一键升级。
- **完整执行引擎体验**：支持原生轮中插话、多账号目录隔离（`KIMI_CODE_HOME`）、4 协议 Cindy 模型供应商路由（临时口令仅驻留内存，不落盘），以及远程 / 访客工作区三层工具隔离与审批参数补齐。
- **账号用量与额度展示**：推荐先在终端运行一次 `kimi login`，沿用本机默认登录态（单一 `device_id`；模型由 CLI 动态加载，Free 账号可能暂无额度窗口，7 个 `$kimi` 会话工具默认关闭）。默认 CLI/KAP 的被动检测仅只读探测已在运行的本机 `kimi web` / Kimi Desktop（不自动启动，可点击「启动本机 KAP 读额度」手动开启）；跨端会话工具关闭时，只读 `kimi_usage` 仍可使用但同样不会自动启动 `kimi web`。内置脱敏一键自检与诊断信息复制。
- **可选跨端会话协作（默认关闭）**：内置 7 个 `$kimi` 会话工具（列会话、查状态、交棒、续聊、插话、审批、取消）及 1 个只读 `kimi_usage`，**不占用启动工具槽位**。会话工具默认关闭，开启即刻生效，所有写/执行类工具均要求逐次人工确认。`kimi_usage` 自动启动仅在开启会话工具、开启自动启动且目标目录（设置的「KAP 账号目录」，或留空时的默认 CLI 目录 `~/.kimi-code` / `KIMI_CODE_HOME`）存在凭据时生效。

## 使用要求与当前边界

- **Windows 环境**：Kimi Code CLI 在 Windows 上运行 shell 工具依赖 [Git for Windows](https://git-scm.com/)（可在设置页「环境自检」中确认是否就绪）。
- **登录区域**：国内账号（`kimi.com`）与国际账号（`kimi.ai`）互相独立，登录或模型加载异常时请先核对所选区域。
- **隔离账号临时探测（默认关闭，可按需开启）**：Cindy「模型供应商」中的隔离账号始终各自使用独立的 `KIMI_CODE_HOME` 与 `device_id`。在插件设置点击「启用隔离账号临时探测」后，插件会按需通过短命临时 `kimi web --json` 探测真实身份与额度（仅内存临时令牌，不写持久 `server.token`，仅在对应账号目录内产生 `database/`、`logs/` 等运行元数据）；关闭时仍可借用已在运行的 scoped KAP 并通过 ACP 列出模型（0 次临时 `kimi web` 启动）。**局限与风控提醒**：Cindy 中每点一次「添加账号」都会新建 UUID 目录与独立 `device_id` 并各自刷新 OAuth token，请勿重复添加同一账号以免触发风控；跨会话 `$kimi` 工具不会自动跟随隔离账号，需在设置页手动填写「KAP 账号目录」（已有会话始终绑定创建时的账号目标）。
- **上游协议说明**：`kimi acp 2.11.1` 暂不上报单次请求 token 速度或接收外部 `systemPrompt` / `contextSnapshot`；KAP 1.0.0 会话响应暂不回传 `permission_mode`。

## 图标说明

内置图标（`assets/icon.png`）为本插件原创绘制的几何「K」字标（512×512 PNG），未使用 Moonshot AI / Kimi 官方商标图形。
