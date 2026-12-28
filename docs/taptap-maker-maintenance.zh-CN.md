# TapTap Maker 升级与兼容避坑清单

[English](./taptap-maker-maintenance.md)

## 先读结论

### 2.1.38：Runtime 1.0.1

迁至 @taptap/maker-mcp@1.0.1（maker-v1.0.1，ad529c461d41e0b9528e07cfc5046ac08733f629）。0.x 仍使用原包名。保留 59 文件清单、V1–V13 和三份工作流补丁。粒子库与项目文件管理属于控制台手动操作，不是新增 Agent 工具。同时合入 Phase 1 本地控制台双向桥接客户端（`node/console-bridge.cjs`、`agent.tasks`/`agent.targets`、`agent_host=Cindy`），保留 1.0.1 的 `ConsoleAgentBridge` IPC 监听。

### 2.1.37：Runtime 0.0.48

独立配方固定官方 `@taptap/maker@0.0.48` npm 包（提交 `8756acc81811d4f05d07aa0a17de45de94f9dcb7`）及完整 59 文件 vendor 清单。配方保留 V1–V13 和三份工作流文件补丁；V12 跟随上游模块编号更新，同时保留虚拟 stdin PAT 读取。0.0.48 新增切片项目判型保护、制造工作台冬景开关和 `maker_local_preview(action="screenshot", tab=...)`。Cindy 继续把 `screenshot` 置于可写会话门禁下，不将其误归为付费生图；22 个动态工具仍由既有媒体开关、账号限制和执行态保护治理。Cindy 自有的 `docs/MAKER_SVG_EDITOR.md` 通过显式配方白名单和哈希校验保留。

### 2.1.33：Runtime 0.0.43

独立配方固定官方 npm 包及完整 vendor 清单，保留 V1–V13 和三份工作流文件补丁。补丁锚点跟随新版发布包的压缩格式。识图恢复保留原请求 ID，首次和恢复派发前均检查停止状态。预览安装器继续在打开 ZIP 前验证 SHA-256。

### 2.1.32：Runtime 0.0.42

采用官方 npm 正式包及独立配方，固定发布完整性和完整 vendor 文件清单。上游发布溯源指向 fffc0d70。配方保留 V1–V12 和 0.0.41 的三份工作流文件补丁。V10 复用上游的画布停止与本地结果恢复，保留付费请求恢复限制、待查请求 ID 和两处识图提交检查。V12 继续按流读取宿主提供的虚拟 stdin。

V13 将预览版本清单和版本化归档限定在既有 Runtime CDN 的直连 HTTPS 地址。安装器在打开 ZIP 前核对 SHA-256，Node 侧在写入安装记录前再次核对。更新失败时保留上一次安装。

Windows 冒烟覆盖随包 CLI doctor、控制台启停与重启、画布和 UI Motion 页面，以及仅服务器模式的设置接口。另用独立 Maker home 下载并安装 Windows UrhoXRuntime 1.40.6，以已有游戏副本完成 240 帧本地校验，Lua、资源和引擎错误均为 0，进程已回收。错误校验值的离线用例在解压前终止，七项隔离 Git 回归通过。本轮尚无当前包在 Cindy 0.1.148 内的安装验收，也未覆盖 macOS/Linux、生产写入和付费素材。

### 2.1.31：识图提交变量修复

修正 0.0.41 配方 V10 两处停止检查，将旧变量 source 对齐为实际参数 source2。
同步 bundle 和哈希；回归直接运行随包识图函数，覆盖首次提交、原请求恢复及两条停止路径。
升级时须执行到实际请求派发点，不能仅用提前返回或字符串匹配证明补丁变量正确。

### 2.1.30：Windows PAT 集成验收

2026-11-12 在 Windows 10 / Cindy 0.1.133（源码 95e70d24407638cac83220f46f0751c42017fe1e）
原位安装分支 fix/taptap-maker-pat-stdin 的 5896bcc，插件为 local 2.1.30。
通过临时验收包，在真实 Cindy 账号 worker / childSpawn / Runtime 0.0.41 内验证：
两条用户提供的有效 PAT 分别保存、更换及重复保存成功；无效占位值返回
PAT_AUTH_REQUIRED / HTTP 401；恢复有效 PAT 后状态 connected，项目查询正常。

另在插件沙箱载入原始 settings.html / settings.js，驱动原表单提交、BroadcastChannel、
main.js 和账号进程：有效输入后清空输入框、显示保存成功并加载项目；无效输入显示
错误文案及 error 样式类；恢复后清除错误状态。测试占位符仅在临时账号入口映射为
文件中的 PAT，凭据不返回页面或模型。此项是实际宿主中的设置脚本集成验证，
不是插件详情页人工点击或颜色视觉验收；不替代 macOS 已记录的视觉证据。

测试后移除临时工具与文件读取入口，重新安装 5896bcc 的正式源码包，保留有效账号。
Maker 回归 109 项、插件契约/本地化/配置分发 53 项通过，0.0.41 配方校验通过。
发布工作流 8 项通过、4 项因本机缺少 jq 未通过；未修改发布脚本或放宽断言。
主日志和 Agent 日志未匹配到两条 PAT 明文。无需增加正式代码或日志即可验证本修复。

### 2.1.30：账号错误提示颜色

设置页账号提示使用宿主错误色显示失败原因，清空提示、重新操作和成功后恢复普通文字颜色。
2026-11-12 在 macOS / Cindy 0.1.133 的 local 2.1.30 深色设置页输入数字占位值，
实际保存后显示红色凭证失效提示；随后恢复有效 Prod PAT，保存成功且文字不再为红色。
187 项回归通过。颜色使用主题变量；本轮未实测浅色页面。
PAT 有效性仍由 /api/v1/user/taptap-token 服务端验证，非空输入不会仅凭本地格式判成功；
接口可以快速拒绝错误凭证。Runtime 的先落盘、后验证顺序未改变。

### 2.1.29：PAT 失败原因与连续保存

2.1.28 的单次保存成功不能覆盖更换凭证的失败场景。2026-11-12 对用户失败后
Runtime 保存的凭证执行项目查询，Maker 返回 HTTP 401 / AUTH_TOKEN_EXPIRED；
同一安装版使用有效 Prod PAT 连续三次保存成功。不能仅凭“第二次保存”判断为输入通道回归。
账号适配层将 401、403 和网络失败转换成固定错误码及恢复提示，主入口保留这些错误码，
设置页显示四语言对应文案，不传出 Runtime 原始错误或凭证明文。
Runtime 0.0.41 及 V1–V12 保持不变；保留 Runtime 原有先保存 PAT、再交换认证的行为，
不声称失败会回滚旧凭证，验证失败后须重新保存有效 PAT。
2026-11-12 在 macOS / Cindy 0.1.133 实际安装 local 2.1.29，通过设置页完成：
有效 Prod PAT 保存两次成功 → 无效占位值显示凭证失效提示 → 恢复 Prod PAT 保存成功。
最终输入框清空、状态已连接，插件项目查询成功；187 项回归通过。403 和网络分类由
自动测试覆盖，未制造真实权限/断网故障；Windows/Linux 设置页本轮未实测。

### 2.1.28：PAT 标准输入兼容

Runtime 仍为 0.0.41，配方新增 V12-pat-virtual-stdin，保留 V1–V11。
`pat set --pat-stdin`（含 `--pat-from-stdin` 别名）异步读取 `process.stdin` 至 EOF，
不再直接读取系统 fd 0；Cindy 子进程通过 IPC 提供虚拟 stdin。
保留 UTF-8 分块、空输入和读取错误处理，由 Runtime 继续负责保存与账号验证，
不把 PAT 放入命令行、日志或 Cindy 存储。回归覆盖早到输入、延迟 EOF、空白及流异常；
发布前还须在 Cindy 设置页实际保存 PAT，核对连接状态和项目列表。
2026-11-12 已在 macOS、Cindy 0.1.133 上安装 local 插件 2.1.28 实测：
设置页点击保存成功、输入框清空，凭证落盘一致，随后项目查询成功，操作期间无 Maker
子进程异常退出或 PAT 明文日志。Windows/Linux 的设置页本轮未实测。

### 2.1.27：Runtime 0.0.41

使用正式 npm 发布包和独立 0.0.41 配方，保留 V1–V10：适配 V1/V5/V10 的
bundle 别名（包括补丁新增的停止状态检查），V9 同时保留中英文云端工作区阻塞提示。
新增项目检查和 UI 动效资源均来自已核对发布包，补齐 Fengari、sprintf-js 许可证全文。
V11 按用户要求移除“霓虹涂鸦”演示及专属资源映射，保留其余六套风格和全部 43 项动效。
2026-11-11 作者 liangdong 明确确认 LuaTween 为本人编写并按 MIT 授权，
随包补齐 MIT 全文；不因来源链接不可访问重复列为未知许可。
插件验收使用本机已有、已发布且可运行的测试游戏；游戏资源和原生引擎错误分别归属，
不把 Maker MCP 升级扩成引擎修复，未改输入链路不额外要求游戏玩法验收。
0.0.41 配方另记录三份随包文件的精确补丁：显式位置仅跳过对应轴的自动锚定；
家具导出在分配帧前限制每段动画的 RGBA 像素总量为 128 MiB，并在导出后释放帧；
预览目录不得与输出目录或 ZIP 路径重合、互相包含；家具说明链接指向随包 Skill。
这些补丁与 bundle 一起在临时目录应用并核验完整清单，失败不替换现有 vendor。

### 2.1.26：Runtime 0.0.40

使用正式 npm 发布包和独立 0.0.40 配方，保留 V1–V10。V5 按新 bundle 别名定位；
V10 适配新版 015 当前画布读取和导入失败提示，仍保留停止与未知请求保护。
新版 Git cloud-status/cloud-diff/cloud-commit 指引转换为 Maker 项目页面核对与
获授权的插件构建入口，结果未知时仍不得盲目重试。
上游新增 preview validate --network；当前 maker_validate 仍仅暴露单机参数，
不能把上游支持等同于插件已经支持联机验证。

### 2.1.25：Runtime 0.0.39 与请求窗口

使用本机缓存中的正式 npm 发布包及独立 0.0.39 配方，保留 V1–V8；
所有动态工具、工具发现和长耗时账号操作的原 60 秒窗口改为 120 秒。
短请求仍为 30 秒，既有进度续期及 15 分钟总上限不变，不新增定时心跳。
没有进度的长调用仍可能超时，不能宣称已支持无限等待。

以 0.0.39 的分叉自动合并及云端脏改动自动提交为准，说明与回归同步新版。
V9 补齐云端提交未知结果及恢复提示，兼容新旧云端阻塞文本；不增加 Git 实现或重试层。
V10 保留画布未知请求和识图 pendingId，自动恢复等待超限时暂停；015 的停止入口覆盖准备和恢复等待，停止后迟到回包不得启动后续请求。
tools/list 内部路由为 115 秒，保留外层 120 秒前的回收余量；云端提交后 merge/HEAD 异常保留 executed。Git 提示改用获授权的通用 Git 同步、maker_build 提交构建和 Maker 项目页面核对云端状态，不推荐不可用的独立 CLI 子命令。
普通 Git 与 Cindy 保存点继续共用原生仓库，实际验证范围见 PR 运行记录。

### 2.1.19：验证参数与证据边界

验证前只读检查 Git 忽略规则和索引；证据目录未忽略、已有文件被跟踪或检查失败时拒绝派发，
不自动修改项目忽略规则或索引。按模式拒绝无效参数组合；返回值移除 Runtime 的结构化绝对路径字段，
保留相对证据位置和磁盘原始报告。

### 2.1.18：大验证报告交付

仅本地验证的 CLI stdout 容量扩大为 8 MiB，以接收 Runtime 允许的 4 MiB 报告及包装；
账号命令与 stderr 仍维持 2 MiB 上限。超过 64 KiB 的结果返回明确标记的摘要与原始归档路径，
不把多 MiB 报告复制进 MCP 的 text 和 structuredContent。完整报告仍须从证据文件读取。
保留 14 分钟 CLI 总时限和宿主 15 分钟上限；单轮预算不承诺所有自动重试都能跑完。

### 2.1.17：Cindy 本地验证入口

`maker_validate` 通过现有固定 Node 入口调用同包 `preview status`、`preview validate`，
不修改 vendor、独立 MCP 或项目 Skill。Manual 承接 Cindy 的验证工作流；源目录缺失、
已安装副本和异常链接分别返回。官方 0.0.37 的 Skill 源目录检查与本包相同，
不能将其直接归为 Cindy 特有缺陷。

必须保留：当前可信工作区覆盖输入、只读拦截、活动/未确认预览不接管；固定 CLI 参数；
完整终态 JSON 后才回收 Electron CLI；非零退出的有效失败报告及部分证据；
COMPLETED 不等于 PASS。证据固定归档到项目 `.maker/validation-evidence/`，拒绝目录链接。
不自动下载安装 Runtime、更新开发工具包或修复项目占用文件。
验证 CLI 的带值选项使用单个 `--flag=value` 参数；全部选项同时启用时仍须满足
Cindy childSpawn 的 16 项 argv 上限，避免宿主丢弃请求后表现为启动超时。

前次升级为插件 2.1.22 / Runtime 0.0.37；八项 bundle 补丁见仓库 README，
另有子进程兼容适配。下文五项补丁清单与实机结果属于
0.0.33/0.0.34 历史基线，不代表 0.0.37 已完成实机验收。

- 不能为了让 vendor 与官方包完全一致，直接删除 Cindy 的修复。
- 历史 0.0.34 vendor 有 **五项**兼容补丁，不是只有 executed 一项；0.0.37 为八项。
- **日志没有整体关闭**：移除的是 Cindy 对远端日志 watcher 的接管和空闲回收；watcher 改用系统 Node，由 Maker 管生命周期。
- PAT 保存和校验已经调用 Maker CLI；Cindy 额外承担状态判断、脱敏、界面和进程兼容，不能把这些全当成重复实现删除。
- 新版本号或相同关键词不能证明旧问题已修复。必须核对实际发布包和回归行为。
- 本文是维护交付物，不是要求立即重构。移动职责时先保留行为，再用等价实现替换。

## 核查范围与证据

核查日期：2026-09-21。基线：Cindy 仓库 3c26b0b，插件 2.1.13，Runtime 0.0.33。
证据来自当前代码、git log HEAD 的 Maker 历史、具体提交 diff 和 .tests/taptap-maker.test.mjs。
另核对 0.0.31 分支修复，单独标识；不能把 --all 找到的提交一律当成已上线。

本次重新下载官方 @taptap/maker@0.0.33 tarball，与当前 dist/maker.js 比较，确认差异对应下列五项补丁。
对先前下载的官方 0.0.34 包也做了静态核对：执行态归一化仍只接受 not_executed / unknown；
仍缓存启动时 accessStatePromise；受限列表没有 _meta.maker_access；受限调用没有相应结构化执行态。
因此，之前“0.0.34 已吸收 executed 补丁、可以原样升级”的判断不成立。
Skill 写入保护是否有其他等价实现需另做行为核查，不能只看函数名。

历史提交中的测试/实机记录只代表当时版本，不代表新包已经验证。
并非每项都是线上事故，有些是审查中补上的安全保护。

## 一、直接改过官方 Runtime 的五项补丁

位置：taptap-maker/vendor/taptap-maker/dist/maker.js。
同步清单在双语 README 与 taptap-maker/THIRD-PARTY-LICENSES.txt。

| ID | 坑点和现有保护 | 提交证据 | 升级验收 |
| --- | --- | --- | --- |
| V1 | 远端明确 executed 被降级为 unknown；白名单补全三态。 | ff54f59、577da80 | 三态穿过 Runtime 和 Cindy 最终结果均不丢失，不据此自动重试。 |
| V2 | BLACKLISTED 在发送前拦截但没有结构化未执行状态；补 structuredContent、原提示和 not_executed。 | a5d85df、431213e | 模型最终收到明确未执行，远端调用次数为零。 |
| V3 | 启动时缓存账号限制，换 PAT 后仍沿用旧结果；列表、资源读取、调用按请求检查。 | 2a80b28 | 同一 Runtime 实例更换凭证/限制状态后重新判定，不绕过账号限制。 |
| V4 | 受限列表仅剩固定工具，Cindy 误报工具不存在；通过 _meta.maker_access 保留账号受限原因。 | c0e3c5b、d54ef28 | 列表和调用前检查保留原因及 not_executed，不放开受限目录。 |
| V5 | 用户 Skill 根含符号链接可能写出项目；拉取前及实际安装前检查根目录。 | a506b40、6c4f223 | .installer/skills、.codex/skills、.cursor/skills、.workbuddy/skills 任一级已有符号链接时停止写入。 |

这些是当前 Cindy 包的保护清单，不是 Maker 必须接收的改动清单。
归属必须按下节逐项判断；不能因为补丁写在 Maker bundle 内就要求上游接收。
替代实现具备等价行为前不能删除保护，但不要求永远保留同一段补丁代码。

### 归属原则：Maker 独立，不为 Cindy 特殊需求增加负担

判断顺序：没有 Cindy 时问题是否仍存在？Maker 自身或其他使用方是否受益？
已有 CLI/MCP 接口能否解决？新增接口、配置和维护成本是否值得？
只有具备独立价值且收益合理的改动才考虑 Maker；其余保留在 Cindy。
以下是归属建议，不是已经证明上游必须采用某种实现，也不授权修改 Maker 仓库。

| 改动 | Maker 是否有必要做 | Cindy 继续负责什么 |
| --- | --- | --- |
| V1 执行态、不可逆调用不重放 | 通用正确性，适合 Maker 修复；确认已执行不应被错误降级，断线不应重复扣费/创建资源。具体字段契约由 Maker 定义。 | 保留状态、宿主提示与自己的重试门禁，不要求上游采用 Cindy 文案。 |
| V5 Skill 写入安全 | 项目外写入风险不依赖 Cindy，适合 Maker 修复；先验证威胁和既有保护，再选适合 Maker 的实现。 | 发布包验收及尚未被等价修复覆盖的本地保护。 |
| V2 受限调用的结构化未执行状态 | 对其他调用方也有诊断/安全价值，是通用改进候选；不强制搬入 Cindy 的全部错误结构。 | 适配 Maker 的错误契约，保证 Cindy 最终结果符合自身三态要求。 |
| V3 换 PAT 后缓存失效 | 有条件：先确认独立 Maker 是否支持运行中换凭证/刷新权限，以及何时应生效。若有此契约，应在 Maker 解决失效；否则不能只为 Cindy 热切换强制每次请求重新鉴权。 | 现有热切换兼容；比较可靠的进程重建/失效方案。每请求鉴权只是现有实现，不是强制上游方案。 |
| V4 受限 tools/list 原因 | 有条件：通用可诊断性可能有益，但 _meta.maker_access 是当前适配格式，不等于 Maker 必須提供的接口。先评估已有状态入口能否满足。 | 将受限状态转成 Cindy 提示；不能为避免自身“工具不存在”文案就要求上游改变列表契约。 |
| PAT 与项目管理 | 校验/保存、项目操作本来就由 Maker CLI 提供；目前不能据此认定还需新增 Host API。只有现有状态/错误接口存在通用缺口时才提补充。 | 输入界面、脱敏、项目多选、批量编排、目录选择与宿主权限。 |
| 媒体开关、工具别名、身份恢复、Cindy UI | Cindy 产品策略，没有证据要求 Maker 增加这些功能。身份恢复也不能因为调用 Maker 二维码就默认上移。 | 设置、拦截、命名、授权、提示、重试策略与预览展示。 |
| Electron stdio、childSpawn、日志 watcher 例外、roots 代理 | 当前属于 Cindy 宿主兼容，不要求 Maker 了解 Cindy 内部机制。若独立 Maker 也有进程缺陷，再单独提出通用修复。 | 继续维护兼容层及对应回归，不为代码整齐删掉保护。 |
| Console / 本地预览接入 | 复用 Maker 已有 CLI 和 JSON 能力；不能为了 Cindy 接入先要求新增协议、SDK 或重写生命周期。 | 授权、宿主启动适配、页面打开和结果展示；发现真实且通用的接口缺口后再讨论 Maker 改动。 |

此前提出的整套 Host Integration 协议/SDK 不再作为默认前置方案。
优先复用已有能力，只为经过证实的通用缺口补最小必要接口；两个仓库不应被迫同步迭代。

## 二、宿主与进程兼容

### H1. 日志 watcher 曾反复拉起 Cindy

- 历史：df08857 加过 Cindy 侧 watcher 空闲回收；5305627 随后移除该接管。
- 原因：Electron/Cindy 的 process.execPath 不能当普通 Node 使用；watcher 还会管理 PID 并启动自己的 proxy。
- 当前：node/child-process-adapter.cjs 的 logs watch 分支走系统 node，不走 spawnEntry；Node 缺失时单次报错，由 Maker 降级，禁止回退启动 Cindy.exe。构建的 __maker-proxy 仍走宿主 spawnEntry。
- 验证：测试“logs watch 在 Cindy 中使用系统 Node…”及“系统 Node 启动失败…”；5305627 提交说明记录 Windows 正式版日志正常、无重复进程，本次未重新实机复验。
- 后续：新 console server / preview supervisor 也要检查执行文件和进程所有权，不能机械复制 MCP 启动方式。远端日志 watcher 与本地预览日志不是同一条链路。

### H2. Windows 钉死 stdio，全部工具启动失败

- 14cfc58；位置：node/maker-mcp.cjs。
- Electron 的 process.stdin 可为不可配置 getter，直接 defineProperty 会抛 Cannot redefine property: stdin。
- 当前按属性描述符选择替换或就地代理，不按系统名称猜测；处理入口加载前已缓存的 initialize 字节，并避免代理递归。
- 验证：真实 Runtime、钉死 stdin/stdout、预先缓存 initialize 的组合。普通 node 启动成功不能替代。

### H3. childSpawn 与普通 spawn 不等价

- 起点：41d53ce；位置：node/child-process-adapter.cjs、node/maker-child.cjs、node/account.cjs。
- 宿主异步返回句柄，CLI 需要同步风格的流对象：保留句柄返回前写入 stdin 的 PAT 字节。
- 只改道 Maker 固定入口；未声明的 process.execPath 脚本拒绝启动。proxy 配置走已有 JSON 参数入口，不能扩成任意 env/命令执行能力。
- 一次性 CLI 输出完成后 Electron ParentPort 可能仍保活；按命令最终 JSON 判定完成并回收，不能把中间进度当成功。
- 验证：固定入口、最终输出、延迟句柄 PAT 测试；保留长任务进度续命、总超时和输出上限。

### H4. MCP 项目 roots 路由和超时

- 起点：41d53ce；位置：node/mcp-root-router.cjs。
- 宿主没有通用反向 RPC，Maker 列表需要 roots/list；仅为活动列表请求提供一个可信工作区 root，拒绝其他反向方法。
- 列表排队；超时后拒绝旧响应和排队请求，触发 worker 重建，避免项目上下文串线。
- 验证：root 隔离、超时、真实 Runtime；52f15ee 修正 Windows 测试 URI 假设，期望路径也用 pathToFileURL。

## 三、账号、项目与工具链保护

表中代码位置均相对 taptap-maker/；测试集中在 .tests/taptap-maker.test.mjs。

| ID | 必须保留的行为 | 提交 / 位置 | 验收重点 |
| --- | --- | --- | --- |
| A1 PAT | 保存走 pat set --pat-stdin --json，由 Maker 校验/落盘；Cindy 兼容环境变量、pat.json、旧路径做存在判断和掩码。Agent 结果去掉 PAT 提示/保存路径，输入用后清空，不复制到 Cindy KV/Secret。 | 41d53ce、9029599；node/account.cjs、settings.js、main.js | PAT 不进命令参数、日志或模型结果；网络失败不冒充明确未登录。直接读凭证文件的兼容逻辑须等 Maker 有等价安全接口后再替换。 |
| A2 诊断 | 识别既有 missing/expired/401/403 登录失败格式；同步失败区分 Git、Python、目录、网络。 | 3b8f23d、8475e33、6e4affe；node/account.cjs | 可行动且脱敏；未来改错误码时保留分类测试，不扩大重试。 |
| A3 同步目录 | 目录名跨批次稳定、项目 ID 区分同名；仅接受空目录或配置/项目 ID/Git origin 均验证过的同项目目录；拒绝相关符号链接和不可验证 Git 元数据。 | ddcc0b7、675d2c3、e58a241、d5132e4、9cbebaa；node/account.cjs | 重复同步不覆盖其他项目；生产/RND origin 按所选环境匹配。 |
| A4 设置长任务 | 同一 reqId 重发只执行一次；账号变更互斥；批量最多五项目、逐项反馈，初始化带 --skip-mcp-install。 | 41d53ce、9029599；main.js、node/account.cjs | 不重复登录/克隆，部分失败可识别，不额外改 Agent MCP 注册。 |
| T1 工作区/只读 | 工具使用宿主当前本地 workdir 并覆盖 target_dir；只读会话拦截可能写入的操作。设置页批量同步另走用户选目录流程。 | 41d53ce、df08857、7280910；main.js | query_video_task 会落盘、反馈查询可下载附件，不能按 query/get 名字放行。 |
| T2 媒体开关 | 三类默认开启；关闭只拦截对应请求并返回短提示，不隐藏目录、不自动转其他插件、不取消已提交任务。 | 3e0dffb、6602807、431213e；main.js、settings.js | 设置损坏/读取失败不发送；恢复重试重新检查；视频查询不受创建开关影响；保存失败不假报成功或覆盖其他设置。 |
| T3 身份恢复 | 明确缺身份且状态缺省或 not_executed 时，合并同工作区初始化，生成一次二维码并重试一次。项目未构建则停止并征求授权。 | 9029599、891868e；main.js | executed/unknown 不恢复；二维码/第二次调用失败、缺方向不能无限重试或自动构建。 |
| T4 错误三态 | 兼容 structuredContent、remote_result、error_details 和固定错误文本；初始化与重试后 unknown 同样保留并要求先核对远端。 | 891868e、d0b428c、7465ceb；main.js | 脱敏不丢状态、不泄露凭证/路径/堆栈；保留精确积分不足信号，不把普通错误当余额不足。 |
| T5 状态/目录 | 固定工具映射为 maker_status/maker_build 并从动态入口排除；列表是随包快照。状态摘要有 /tracking 遥测。 | 891868e、bdc6bdd；main.js、manifest、locales | 保留 detail/skip_remote_sync；不宣称零网络，不因列表有工具就跳过账号/项目检查。 |
| T6 引导 | 独立 CLI/npm/环境变量建议转为 Cindy 入口；区分 Python/LSP 未就绪、已就绪、建议升级；主/子入口设置 cindy_plugin。 | 891868e；main.js、node/maker-mcp.cjs、node/maker-child.cjs | 不误导用户用独立 npm 覆盖随包版本；文字解析是兼容债务，不可直接删除行为。 |
| U1 构建 UI | 校验官方 maker_url，保留 localDev=1，加 hide_chat=1/sessionId，右侧打开（用户关闭 `makerPreviewEnabled` 设置时不打开）并返回可点击链接。 | 41d53ce、df08857；main.js、settings.js | 打开预览失败不覆盖构建成功、不重新提交；设置关闭或读取失败时不打开右侧预览，仍返回链接（`preview.skipped`）；这是远端预览，不是 UrhoX 本地窗口。 |
| U2 文档/UI | 四语言、错误码映射、Skill 转 Manual、限定 Maker 召回、固定广告指南、UrhoX 标准库限制指引。 | e5e1396、7f00a60、a887ccc、20b0b06 | 不因升级引导 Agent 绕过插件；不是 Runtime 补丁但仍属于交付行为。 |

## 四、历史分支和已替换方案

- 0.0.31 分支：e4e5f63 防止 confirm_character_voice 断线重放；aec91dd 区分 proxy 初始化前未执行与发出后未知；a3d295d 补远端 isError 三态。这些是 --all 找到的分支证据，不是当前 HEAD 的逐提交合入清单。891868e 后续整包换为 0.0.32。升级仍须验证不可逆操作不重放，不能按旧行号机械贴补丁。
- df08857 的 Cindy watcher 空闲回收已被 5305627 替换，**不要恢复已删的 controller**。
- 577da80 当时只有一项补丁，之后又加入四项。只看一次升级提交说明会漏修复。
- 52f15ee 补齐 bundle 依赖归属和打包许可证：升级还须核对新增依赖、最终 .cindy 的许可证文件。

## 五、每次升级的最小验收

### 已实现的重复升级流程

在仓库根运行：

    node .github/scripts/sync-maker-runtime.mjs 0.0.34
    node .github/scripts/sync-maker-runtime.mjs 0.0.34 --check

版本配方位于 .github/maker-runtime/0.0.34.json，记录 npm tarball 的 SHA-512、
原始/补丁后 bundle SHA-256、五项精确补丁和完整 vendor 文件哈希。
脚本只接受已审查配方：下载到临时目录，检查包身份/完整性/补丁锚点/语法及全部文件，
成功后才替换 vendor。失败不覆盖旧目录；替换失败尝试恢复旧目录，恢复失败时保留备份。
原样保留官方文档/Skills，加回仓库维护的 LICENSE。--check 离线检查完整 vendor。
脚本不自动猜测新版本补丁，也不自动改插件版本、公开契约或许可证；这些仍需审查。
新增版本先建立独立配方并核对通用/宿主行为，不要修改旧配方来隐藏差异。

本轮实现：插件 2.1.15 / Runtime 0.0.34，五项补丁仍保留。
新增许可证包括 long、marked、protobufjs、ws 和 Lucide/Feather 图标。
升级回归另见 .tests/taptap-maker-upgrade.test.mjs；支持补丁可复现、锚点不符拒绝及文件清单校验。
历史基线和现场验证记录应分开，不把此前版本的通过记录算作新包验收。

### 2026-09-21 本轮现场验证与边界

- Cindy 0.1.89（macOS）：通过宿主 Forge 打包、原位更新至 2.1.15，保留启用状态、设置和数据。
- 经真实 ghost_call 调用 maker_status，返回 version: 0.0.34、managed_by_plugin；PAT/TapTap auth 均被识别。当前插件源码工作区为 unbound，符合预期，未初始化或构建它。
- maker_apps、maker_list_tools、maker_ads_guide 调用成功；使用不存在的工具名验证分派门禁，返回 not_executed / automatic_retry: false，没有调用付费生成工具。
- 84 项自动测试通过（包括新增升级流程和控制台入口测试）；Windows 正式版、换 PAT/真实受限账号、远端构建、日志实际拉取和游戏画面未在本轮实机复验，不以模拟测试替代。
- 已新增 `maker_console` 工具和设置页按钮：通过系统 Node 启动官方本地控制台，严格校验 loopback URL，并在 Cindy 右侧打开；不自动构建、提交或安装运行环境。
- console 后台启动通过 `execFile('node', ...)` 使用系统 Node，不使用 Cindy 的 Electron 可执行文件，也不在 `maker-child` 内启动；服务所有权、结束策略及跨会话行为仍需实机验证。
- 本地控制台页面与 UrhoX 原生游戏窗口要区分；现有远端 maker_build 不应改成原生预览。插件已明确声明 loopback 预览权限，并在打开前校验返回的 loopback URL；这不等于 Agent 已支持原生游戏窗口预览。

本轮已接入并验证控制台页面入口；服务跨会话停止和 UrhoX 原生游戏窗口仍未在本轮实机验证。

1. 固定源版本、记录 tarball/integrity；比较当前 vendor 与对应官方包，再读其后修复提交。
2. V1-V5 逐项标记“上游等价修复 / 仍需保留 / 待验证”。未验证不得标为已吸收。
3. 运行 Maker 测试和仓库四项提交门禁；覆盖真实 Runtime、钉死 stdio、无系统 Node、PAT stdin、roots、不可逆错误、媒体开关和目录保护。
4. 新包在 Windows/macOS 实机验证进程/UI；受限账号、换 PAT、故障恢复单独验证。字符串/提取函数测试不能证明全部端到端行为。
5. 新 console/preview 特别核对：执行文件、后台所有权、工作区/开关策略是否被新入口绕过、停服务是否误伤其他会话；本轮已验证入口与页面打开，跨会话停止和 UrhoX 原生窗口仍待实机验证。
6. 同步双语说明、四语言契约、许可证、插件版本和实际设备验证记录，明确剩余缺口。

不是所有底层逻辑都应搬回 Maker；先按归属原则证明独立价值，再决定是否修改上游。
只有替代接口通过对应验收后，才移除旧兼容代码。
