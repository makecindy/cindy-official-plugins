# 三引擎构建预检与源码静态扫描

适用 **Instant (`mini_app`)**、**H5 (`h5`)**、**UrhoX (`spark` / TapTap 制造)**。不覆盖原生 APK、Windows EXE、IPA 包体上传；本节静态检查不运行代码，需要本地浏览器预览或小游戏局域网真机扫码调试时请读 [local preview](taptap-suite/references/taptap-development/references/local-preview.md)。

## 1. `development build inspect|check`

入口是 `taptap-cli development build inspect [path]` 与 `taptap-cli development build check [path] [--strict]`，`[path]` 省略时检查当前目录。

`inspect` 只汇总工程、构建目录、入口与体积；`check` 额外给出 findings。两者都只读，上传、保存、审核仍由 `package-management` / `app-edit` 负责。

### 工程识别与推荐命令

| `project_kind` | 识别依据 | `next_commands` |
| --- | --- | --- |
| `urhox` | `.project/project.json`，或 `scripts/Main.lua` + `.project/` / `urhox-libs/` | `package-management list-spark-versions`、`app +bind-spark-version --dry-run` |
| `mini_app` | 根或 `dist/`、`build/`、`public/` 下的 `game.json` | `upload-mini-app-package <zip>`、`diagnose-package-type` |
| `h5` | 存在 `index.html` 且没有 `game.json` | `upload-h5-package <dir> --screen-orientation`、`diagnose-package-type` |
| `unknown` | 以上都不匹配 | 只给 `diagnose-package-type`，不猜测 H5 入口 |

UrhoX 工程由 TapTap 制造构建版本；CLI 只查版本、取自测码、绑定主包位，**绝不**推荐 `upload-mini-app-package` 或 `upload-h5-package`。

### findings

| code | 级别 | 触发条件 | 处理 |
| --- | --- | --- | --- |
| `game_json_invalid` | error | `game.json` 不可读或不是合法 JSON | 修正 JSON 后重新导出 |
| `game_js_missing` | error | `mini_app` 包体根级缺少 `game.js` 或内容为空 | 确认导出产物根级包含非空入口 `game.js` 后再上传 |
| `orientation_missing_or_invalid` | warning | `deviceOrientation` 存在但不在 `portrait/landscape/landscapeLeft/landscapeRight` | 改成受支持的方向 |
| `subpackage_root_missing` | error | `subpackages` / `subPackages` 的 `root` 目录缺失，或缺少入口 `game.js` | 重新导出分包到声明的 root |
| `package_size_exceeded` | error | 可打包总字节数 > 60 MiB | 裁剪资源或拆分包 |
| `ios_wasm_split_recommended` | warning | 单个 `.wasm` / `.wasm.br` > 10 MiB 且包内没有 `split.ios.funcs.bin` | 走 iOS WASM 分包；iOS JSC 无 JIT，大 WASM 内存压力高 |
| `index_html_missing` | error | H5 构建产物根目录没有 `index.html` | 把入口放到上传目录根 |
| `h5_size_exceeded` | error | H5 包体 > 300 MiB | 压缩或拆分资源 |
| `sourcemap_present` | info | 构建目录存在 `.map` | 上传前移除 sourcemap |
| `project_json_invalid` | error | `.project/project.json` 不可读或不是合法 JSON | 修复工程元数据后由制造重新构建 |
| `urhox_managed_by_maker` | info | 识别为 UrhoX 工程 | 按推荐命令查版本并绑定主包位 |

`--strict` 只对 `check` 生效：warning 也会让 `passed` 为 `false`。无论是否 strict，命令都正常输出结构化 JSON，`findings` 与 `passed` 一起消费，不要只看退出码。

`package_size_exceeded`、`h5_size_exceeded`、`ios_wasm_split_recommended` 的统计口径已排除 `node_modules`、`.git`、`.taptap*`、`.env` 等不会进入上传包的内容，但会包含 `dist/build` 里的真实产物。

## 2. `development check`

入口是 `taptap-cli development check`，输入用 `--file` / `--dir` / `--code` 三选一，目标用 `--runtime`、`--platform`、`--region` 声明。

- 输入三选一；都不传时读取 stdin 管道，没有管道则扫描 `--dir .`。
- `--runtime` 省略时按目录推断：`game.json` → `instant`，`.project/project.json` 或 `.lua` → `urhox`，`index.html` → `h5`；推断不了必须显式传。别名：`mini_app`/`mini-app`/`tap` → `instant`，`spark`/`maker` → `urhox`。
- `--platform` 默认 `android,ios`；`pc` 指 Windows 容器基线，桌面差异用 `macos` 单独表达。
- `--region` 默认 `cn`。
- 目录扫描只读 `.js/.mjs/.cjs/.ts/.tsx/.lua`，跳过 `node_modules`、`.git`、`dist`；单文件超过 2 MiB 会列在 `skipped_files`，不截断读取。
- `--file` / `--dir` 走工作区内路径校验，拒绝目录穿越与越界符号链接。

```bash
# 有意命中规则的最小片段，用于确认规则与级别
taptap-cli development check --runtime instant --code 'tap.getOpenDataContext()'
taptap-cli development check --runtime h5 --platform pc --code 'tap.getUserInfo()'
taptap-cli development check --runtime h5 --code 'tap.getUpdateManager()'
taptap-cli development check --runtime urhox --code 'tap.createRewardedVideoAd({})'
```

### 内置规则

| `rule_id` | 适用条件 | 级别 | 修复方向 |
| --- | --- | --- | --- |
| `unsupported_open_data_context` | `instant` / `h5` | error | 微信开放数据域为空 Mock，改用 `tap.getLeaderboardManager()` |
| `unsupported_subscribe_message` | 全引擎 | warning | 微信式订阅消息为空 Mock，移除或改用站内官方推送 |
| `unsupported_sidebar_scene` | 全引擎 | warning | 不支持侧边栏复访，桌面留存改用 `createHomeScreenWidget` |
| `instant_unsupported_on_pc` | `instant` 且平台含 `pc`/`macos` | error | PC/macOS 容器未启用 Instant 运行时，只能 Android/iOS |
| `h5_non_rewarded_ad_blocked` | `h5` | error | H5 只支持激励视频，其他广告形态运行期报 `10001` / `100` |
| `urhox_js_tap_global_misuse` | `urhox` | error | 改用 `SDK.CreateRewardedVideoAd`、`urhox-libs/Shop` 与 `sdk:*` 桥接 |
| `pc_h5_unsupported_api` | `h5` 且平台含 `pc`/`macos` | warning | PC H5 不支持主动 `authorize`/`getUserInfo`，按平台降级 |
| `h5_update_manager_unsupported` | `h5` | warning | H5 Web 容器不提供 `getUpdateManager`，跨端代码仅在 Instant 生效；验收新发 H5 版本需重启 TapTap 客户端进程 |
| `widget_macos_intl_degradation` | 平台含 `macos` 或 `region=intl` | info | macOS 返 `1518006`、海外返 `501/1518003`，失败回调必须静默降级 |
| `urhox_pc_payment_gated` | `urhox` 且平台含 `pc`/`macos` | warning | 支付前用 `sdk:IsPCPaymentAvailable()` 判空 |
| `multiplayer_*` | `instant` / `h5` 含联机调用 | 同 `check-multiplayer` | 复用 6 条联机启发式规则，级别与判定口径完全一致 |

输出 finding 字段：`rule_id`、`severity`、`file`、`line`、`api`、`message`、`remediation`。工程级 finding（如 `instant_unsupported_on_pc`）没有 `file`/`line`。

`passed` 只在存在 `error` 时为 `false`；warning/info 不改变 `passed`。静态扫描不运行代码，通过不代表真机行为正确；联机规则也不等于真实房间联调通过。
