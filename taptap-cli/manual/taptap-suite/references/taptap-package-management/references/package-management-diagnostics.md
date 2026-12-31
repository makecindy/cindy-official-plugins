# Package Management Diagnostics

包体写入前先遵守[固定包体类型边界](taptap-suite/references/package-type-boundary.md)。

## 上传命令与绑定槽位

按实际构建产物选择命令。表中上传调用均走下面的 `call_tool` 名称，槽位用于后续绑定。

| 平台或游戏类型 | 包体类型 | 上传命令 | 绑定的槽位 |
| --- | --- | --- | --- |
| Android | APK（`.apk`） | `upload-apk` | V2 `apk`，V1 `main` |
| Windows 客户端 | 单个 `.exe` 或包含启动程序的 ZIP | `upload-pc-package` | `windows`（`windows`，按分支选择） |
| Tap 小游戏 | 含 `game.json` 的目录或 ZIP | `upload-mini-app-package` | V2 `mini_app`，V1 沿用 `main` 或 `apk_mini_game_play` |
| H5（含 PC 入口） | 含 `index.html` 的目录或 ZIP | `upload-h5-package` | V2 `mini_app`，V1 单包用 `main`。取 H5 版本 ID |
| 普通星火、TapTap 制造 | 地图版本 | 从包体库选版本，用 `app +bind-spark-version` 绑定 | `main`（`spark`） |

- 选了 PC 平台却只有 APK 时，请先确认目标。Android 用 `upload-apk`，Windows 客户端需要 Windows 构建产物。H5 开通 PC 入口仍使用同一个 H5 版本，无需上传 Windows 包。
- 预览 Windows ZIP 时，`launch_exe` 应填写包内相对路径，例如 `bin/game.exe`。使用 `inherit_launch_configs:true` 时会检查同分支继承的每个启动文件。预览和执行都会拦截错包或缺失的启动文件。
- Windows 上传只创建包体记录，不自动绑定。交给 app-edit 手册核对并绑定 `windows` 槽。绑定规则见[包体槽位](taptap-suite/references/taptap-app-edit/references/app-edit-fields-and-packages.md)，参数见[上传命令形态](taptap-suite/references/cli-command-patterns.md)。

### A. 查包体库状态

1. 先调 `package-management get-available-package-types`，拿本次实际返回的 `available_package_types`。
2. `available_package_types` 为空时不要重试同一个命令；按响应的 `empty_reason` 分流（`declared_package_types` 只是创建声明的核对值，不代表可上传类型）：
   - `package_type_undeclared`：还没保存创建时的包体类型，也没有已绑定的 APK/PC 包体。先与用户确认方向，再用 `call_tool(name:"qualification save-draft", args:{developer_id:"<developerId>", app_id:"<appId>", data:{app_features:{package_types:["<类型>"]}}, idempotency_key:"<package-type-key>", dry_run:true})` 预览；用户确认后复用同一参数与 key 加 `yes:true` 执行，补存创建时的同一类型，读回后重调本接口；不要猜类型、不要新建游戏、不要改用其它类型试探。跨域恢复口径见 [前置条件与账号状态恢复](taptap-suite/references/prerequisite-recovery.md)。
   - `declared_not_applicable`：已保存声明与当前形态、小游戏主体或包体状态冲突（例如声明 `h5` 但小游戏主体未开通，或声明 `spark` 但应用仍是 H5）。不要尝试切换或清空类型。先调 `call_tool(name:"package-management diagnose-package-type", args:{developer_id:"<developerId>", app_id:"<appId>"})`，按返回的 `suggestedAction` 与 `diagnosticCode` 分流（优先映射服务端 `empty_detail`：`mini_app_uninitialized` → `mini_app_uninitialized`、`native_binding_conflict` → `native_package_bound`、`category_conflict` → `category_conflict`、`form_conflict` → `declaration_form_conflict`，同时保留原始 `emptyDetail`；旧服务端未下发时自动回退只读交叉探测）：
     - `suggestedAction=recover_declaration`：把 `nextCommand`（`recover-package-type-declaration`，受控恢复命令）交给用户，说明这是平台受控的声明修正（evidence-bound），不是自行切换类型；需人工确认后执行。若命令不存在，先让用户在本机终端运行 `taptap-cli update` 刷新能力目录再试。
     - `suggestedAction=contact_support`：没有可自动判定的修复目标，按 `diagnosticCode` 给出对应恢复路径，并直接引用输出里的 `webUrl`、`recoverySteps` 与 `verifyCommand`：
       - `mini_app_uninitialized`：小游戏主体未开通或新建 H5 自动开通未完成。确认原包体类型仍为 `h5`/`mini_app` 后，把 `nextCommand`（`package-management get-or-create-mini-app` 的 `dry_run:true` 预览）展示给用户确认，明确告知该入口与 Web 共用相同的 `KEY_TAP_MINI_APP` 开通权限/白名单限制且不代签协议；用户确认后以相同参数加 `yes:true` 执行。若遇 403/权限或协议阻断，引导用户打开 `webUrl` 核对开通状态或联系平台支持；开通完成后**无需在网页手动上传首包**，直接执行 `verifyCommand`（重跑 `diagnose-package-type`）确认 `availablePackageTypes` 非空后再回 CLI 上传。
       - `native_package_bound`：主槽位已绑定 APK/Windows 原生主包体，不能通过 H5 声明上传 H5 首包，也不能靠网页补证据或 recovery 覆盖原生绑定；引导用户打开 `webUrl` 核对主包体绑定与声明，确需调整声明时联系平台支持，处理后再跑 `verifyCommand`。
       - `category_conflict`：小游戏容器已生效类目与已保存声明不一致且无自动修复目标；引导用户打开 `webUrl` 核对应用形态并联系平台支持确认修正，处理后再跑 `verifyCommand`。
       - `declaration_form_conflict`：已保存声明与当前应用形态/平台设置冲突；引导用户打开 `webUrl` 核对声明、应用形态与主包体绑定（Web 不能直接改 exclusive 声明），核对完成后重跑 `verifyCommand`，仍无修复目标或形态本身冲突时联系平台支持。
     - H5 上传在冲突时会于任何写请求之前直接失败并按同一 `diagnosticCode` 口径给出可执行提示（命中 `mini_app_uninitialized` 时直接指向 `get-or-create-mini-app` 预览与 `verifyCommand`）；不要重复上传、换类型或重建游戏来绕过。
   - `form_has_no_upload_target`：当前形态（Tap 制造 / UrhoX 小游戏 / 关卡分发）不承载可上传包体，补声明也不会产生可用类型。只说明结论，不要引导补声明或换类型。
   - `launcher_only`：纯启动器分发，本来就不承载包体，不需要上传。
   - 字段缺省：矩阵非空时属正常（没有需要解释的成因）；矩阵为空而字段缺省时可能是旧服务，刷新能力信息后重读一次，仍缺省就只说明“包体矩阵为空且原因未下发”，不得据此放宽上传或绑定。

补充：矩阵非空时按矩阵判断即可；若已保存声明为 native（`apk`/`windows`）且矩阵提供了更多 native 类型，`diagnose-package-type` 会返回 `suggestedAction=additive_declaration`，按 `nextCommand` 用 `save-draft` 追加即可，属正常保存、不算换类型，不要描述成“修复声明冲突”。
3. 只用该数组里实际出现的类型（`apk`、`windows`、`mini_app`、`h5`、`spark`），再按类型调对应列表：
   - `apk` → `package-management list-apk-packages`
   - `windows` → `package-management list-pc-packages`
   - `h5` → `package-management list-h5-packages`
   - `mini_app` → `package-management list-mini-app-packages`
   - `spark` → `package-management list-spark-versions`
4. 用户泛问“当前游戏包体版本号 / 当前包体 / 包体版本”时，先列候选让用户确认；Windows 例外，直接看 `list-pc-packages.result.current_package_id`（为 0 表示没有当前默认包体）。
5. 这些 `list-*` 都声明了分页（OpenAPI 名 `x-pagination`，catalog 里序列化为 `pagination`），且 catalog 声明的 `page_size` 默认值统一是 **20**。可用 `page` / `page_size` 写进 `args.data`，翻全量传分页控制 flag（`page_all:true`，可配 `page_limit` / `page_delay`）；开发者中心各页面自己的分页条数（APK 20、Windows/小游戏 100、H5/TapTap 制造 10）是页面行为，**不是** API 默认值，不要当成默认值转述。
6. 某类型的列表返回失败时，只说明该类型当前不可用；不要把失败说成“应用不支持该类型”，也不要据此去开通别的能力。
7. 向用户解释列表时优先说版本名、包名/文件名、更新时间和状态字段；raw ID 只在用户明确要排查 ID 或接口数据时展示。
8. Windows 分页结果额外返回 `current_package_id`；条目里的 `branch` 必须区分说明：命中 `pc_package_branch` 白名单时 `1` 游戏本体包、`2` 启动器包（两个角色同时必填）；未命中时 `0` 是默认包体（单槽位模型，**没有启动器包**）。判定信号见 `get-app-module` 的 `other-settings` 字段（`pc_game_package_whatsnew`/`pc_launcher_package_whatsnew` = 分支模型，`pc_whatsnew` = 单槽位模型）。上传/绑定时分支与模型不符会被服务端 **422** 拒绝（`failed_precondition`，不是参数错误）。包体绑定必须按 `taptap-app-edit` 的草稿创建后重读流程执行。`expected` 快照过期或字段不匹配会返回 **409**，插件侧统一呈现为 `conflict`（响应体 `error` 为 `stale_state`，`error_description` 说明槽位已被外部修改），先核对草稿与快照字段并重新读 `list-packages` 后决策，禁止原样重试或自动 `force: true`。`status` 为 0 新建 / 1 处理中 / 2 已处理未提审 / 3 处理失败 / 4 审核中 / 5 已过审 / 6 未过审 / 7 解析中断。
9. APK 条目带 `config_status`：`empty` 所有必填字段为空、`warning` 部分必填字段未填、`configured` 已配置完整；`null` 表示未知。不要把它说成审核状态。
10. TapTap 制造条目的 `status` 为 0 未上线 / 1 当前线上；发布相关的其它状态字段不准确，必须隐藏，不要据此判断是否已发布。
11. 小游戏条目按 `stage` 分段：`dev` 开发版本、`audit` 审核版本、`published` 线上版本。
12. 本手册只读包体状态。包体上传（含单个确定包体）转 materials 手册；资料页主包体绑定转 app-edit 手册。

### B. 小游戏能力未开通

1. 开通状态只看 `package-management list-mini-app-packages`：明确报「未开启小游戏」（如 HTTP 400 `请求参数无效（未开启小游戏）`）或「小游戏功能尚未开通」= 未开通；返回列表（含空列表）就是已开通；权限、网络等其它失败只说明本次无法确认，按实际错误处理，不据此改口说未开通。`available_package_types` 不含 `mini_app` 不能当未开通的证据——它同时叠加了创建声明与附加用途，APK 主包体但 main 未绑 APK、或声明与形态冲突时都会缺 `mini_app`（缺数组时先按 A.2 的 `empty_reason` 分流）。
2. 只有已确认原类型及附加用途允许 Tap 小游戏，且用户明确要求开通时，才展示开通影响并等待确认，之后调用 `package-management get-or-create-mini-app`。
3. 开通成功后用 `package-management list-mini-app-packages` 验证。绑定前另查当前游戏允许的包体类型与实际候选。国内普通非关卡游戏的三个 V2 操作均可用时，使用 `app list-packages-v2` 核对 `mini_app`，无需先选 APK。已选 H5 时停止，勿覆盖。旧网关沿用原有规则。
4. 用户取消或未确认时，不继续查小游戏列表或二维码。
5. H5 游戏可能为关卡游戏或非关卡游戏，不能仅凭 H5 类型推断身份。可用时查 `package-management list-h5-packages`；权限、网络或类目查询失败不能当成主体未开通。只有已可靠确认原 H5 类型、服务端明确返回小游戏主体未开通且用户要求继续上传时，才单独说明开通影响与协议要求，并按明确授权调用 `package-management get-or-create-mini-app`；不能代替用户同意协议、转换关卡或申请升级。新建 H5 正常会自动建立主体；缺失可能是创建后处理失败，不能盲目重建游戏。开通遇到白名单或权限限制时保留 appId 和版本句柄并交接核查；开通后重新查询实际能力。
6. 小游戏分包测试不在 CLI 进行；CLI 只能查看已提交包体的状态。当前接口不返回页面路径，不要自行补全或拼接页面路径。

### C. 处理自测意图

0. **自测二维码与玩家测试计划是两件事**:用户说「给 H5 / 关卡开测试」时,说明 H5 与关卡当前都不能建小范围邀请测试(CBT)或公开测试(OBT),只能按实际可用包体类型(如 H5、TapTap 制造 Spark)出所选版本的自测二维码;不要引导去改 `region_flag_*`(那只会让游戏直接以「正式上线」对玩家可见)。

1. 用户只说“我要自测 / 自测一下”时，先调 `package-management get-available-package-types`，不要把“自测”直接等同为“自测二维码”。
2. 如果用户已明确指定包体类型，就按该类型查列表；如果用户说“当前这个包体”但对话里没有明确类型，仍要让用户在可用类型里选择，不要假设页面上下文。
3. 如果用户没有指定类型且可用类型多于一个，必须用文字候选问用户想自测哪个包体类型。选项只能来自本次返回的 `available_package_types`，例如当前只可用 APK、Windows 时，只展示 APK、Windows；不要补充不可见的小游戏 / H5 / TapTap 制造。
4. 如果只有一个可用类型，可以直接进入该类型流程；如果没有任何可用类型，按「A. 查包体库状态」第 2 步的 `empty_reason` 说明成因，不要只回一句“当前应用没有可用的包体库入口”。
5. **APK / Windows 没有二维码 operation**。用户要自测 APK 或 Windows 时，只解释 `package-management list-apk-packages` / `list-pc-packages` 返回的候选与状态，并引导用户在开发者中心对应包体页面发起自测；不要调用 `get-test-qr-code`。
6. **小游戏 / H5 / 星火地图自测二维码**
   - 小游戏：从 `package-management list-mini-app-packages` 里选 `stage=dev` 的候选（审核/线上版本没有自测二维码入口），取它的 `package_id`。
   - H5：从 `package-management list-h5-packages` 里选目标版本，取它的 `package_id`。
   - 普通星火和 TapTap 制造：从 `package-management list-spark-versions` 里选目标版本，取它的 `version_code`。
7. 无论用顶层 `test-qr-code` 还是动态 `get-test-qr-code`，`package_id` 和 `version_code` **互斥，只能传其中一个**。多个候选时先让用户按版本/时间选择，再传选中的 ID。
8. 需要二维码图片时，直接调用顶层 `call_tool(name:"test-qr-code", args:{dev_id:"<developerId>", app_id:"<appId>", data:{package_id:"<packageId>"}, output:"artifacts/test-qr-<packageId>.png"})`；星火地图改传 `data:{version_code:"<sparkVersionCode>"}`。该命令一次完成获取 URI 和生成 PNG，不要先调用动态 `get-test-qr-code` 再重复获取。把返回的 `data.file_path` 作为图片附件展示给用户扫码。只有明确需要原始 URI 时才单独使用动态命令。
   - 默认文件名已按目标区分；需要指定位置时使用当前目录内的相对路径，例如 `artifacts/test-qr-<packageId>.png`。
   - `data` 不是合法 JSON 时先修正引号、空值或文件编码再重试，不要原样重发。
   - `param=--output` 不等于文件重名：若消息为路径无效，先修正为当前目录内的安全相对路径；若消息为文件已存在且不能确认内容相同，保留原文件并使用新的目标文件名。不要靠重试或 `force` 绕过。
   - 同一个包只渲染一次，不要并行重发。同内容文件由 CLI 比较后判为幂等成功；不能由 Agent 仅凭文件存在就宣称成功。
9. Codex 会折叠命令行输出，不能把命令输出本身当作二维码交付。`view_image`、`Viewed Image`、工具输出里的图片预览都只对 Agent 可见，不算用户收到二维码。不要只输出 `qr_code_url`、只给文件路径或说“二维码已展示”。动态命令不在本地补造二维码图片字段。
10. 调 `test-qr-code` 失败时，只说明失败原因或下一步要求，不要要求用户提供内部参数名。

### D. TapTap 制造包体边界

1. TapTap 制造包体全部由 Maker 传入；CLI 不支持上传、创建或更新 Spark 包体。
2. 用户要创建、构建或更新 TapTap 制造包体时，直接引导到 [TapTap 制造](https://maker.taptap.cn/)；不要把任何 upload shortcut 或 materials 手册当作 Maker 包体上传入口。
3. Maker 已有版本通过 `package-management list-spark-versions` 查询；设置资料页主包时转 app-edit 手册，`app +bind-spark-version` 接受候选的 `version_code`，并重查主槽位 expected 后写入和读回。
4. `package-management list-spark-versions` 的发布状态暂不展示；只说明版本、更新时间、大小、自测入口和资料编辑下一步。

物料上传不是本手册的只读诊断入口；所有本地上传（含单个确定包体）都转 materials 手册执行。不要为了查询包体状态调用任何上传命令。

### H5 上传后的诊断

`uploaded=true` 只表示包体上传完成。若返回 `readbackErrors`，按 `package` / `material` / `distribution` 阶段及 `type` / `subtype` 处理权限、网络或契约问题，只重做读取，不重新上传或创建版本。`readinessCheck.bindable` 和最新 `package_slots` 决定是否生成绑定预览；读回失败不能说成无包体、已绑定或可提审。存量关卡升级仍需专用升级流程，不用 `save-changes` 改身份。
