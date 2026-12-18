# OpenCode (自研)（`cindy-opencode-acp`）

面向 Cindy 0.1.170 及以上版本的本机 OpenCode ACP 执行引擎插件（与公开市场插件 `opencode-acp` 区分）。

## 核心特性

- **本机运行 ACP 引擎**：通过 `node/opencode-acp.cjs` 启动本机 `<opencode> acp`，保留 `_meta.steering`、`sessionCapabilities` 等原生能力。
- **工作模式双向映射**：在 `configOptions`、`session/set_config_option`、`session/set_mode` 与 `session/update` 通知（`config_option_update`、`current_mode_update`）中将 OpenCode 的 `build` 模式与 Cindy 的 `default` 模式双向映射，使 `plan` 与 Cindy 统一「自动审批」兼容，同时保留 `thought_level` 的 `"default"` 选项不被误改。
- **秒级零 token 模型探测**：通过单次轻量 `opencode acp` 握手（`initialize` + 临时空目录 `session/new` + 立即 `session/delete` 清理）并结合 `opencode debug config` 与 `opencode models` 交叉补全，在数秒内提取全部模型（保留清晰的供应商前缀并按供应商聚类排序）、供应商分组、思考深度档位（`minimal` / `low` / `medium` / `high` / `xhigh` / `max`）和可用模式。
- **均衡分组筛选与搜索过滤精选（适配 200 模型上限）**：默认按供应商各自保留前 5 个模型，让全部供应商均衡呈现且列表精简不超 200 上限；设置页支持点击供应商分组整行展开/折叠、记住上次展开/折叠状态与搜索关键词、每组前 3 / 前 5 / 前 10 / 全选快捷预设、多词关键词搜索过滤及「全选匹配 / 仅留匹配 / 取消匹配」批量操作，并带有 200 上限实时校验。
- **跨平台 CLI 查找**：支持 `CINDY_OPENCODE_PATH`、`PATH`、`~/.opencode/bin`、`%APPDATA%\npm` 及常见 Node 版本管理器目录，支持 Windows `.exe`/`.cmd` shim。
- **第三方订阅额度查询（`reportsUsage`）**：在 Node 后台通过 `node:sqlite` 只读读取本机 `opencode.db`（兼容回退 `auth.json` 与常见环境变量，凭据绝不离开工作进程），并发请求 OpenCode Go、Kimi Code、智谱 GLM、MiniMax 与可独立开关的 GitHub Copilot（非公开内部接口，默认开启、失败静默降级），每家独立 5 秒超时保护、窗口精准绑定所属模型（总计 ≤ 24 个窗口），并在设置页提供总/分开关及脱敏状态展示（小米暂未提供官方 API Key 额度接口，Magpie 由 `magpie-usage` 独立负责）。

## 图标来源

`assets/icon.png`（256×256 PNG）取自 OpenCode 官方开源仓库（`anomalyco/opencode`，MIT 协议），commit `e160cfd4488c3f75e425267d35228d0c5f1e4340`：
`https://github.com/anomalyco/opencode/blob/e160cfd4488c3f75e425267d35228d0c5f1e4340/packages/desktop/icons/prod/128x128@2x.png`
