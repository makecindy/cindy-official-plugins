# App Edit Fields And Packages

## 内容导航

- [提交准备度](#提交准备度)
- [文字字段](#文字字段)
- [保存失败与部分完成](#保存失败与部分完成)
- [图片与视频](#图片与视频)
- [小游戏广告](#小游戏广告)
- [包体槽位](#包体槽位)
- [只移除安卓包](#只移除安卓包)
- [选包和清包流程](#选包和清包流程)

### 提交准备度

按 [skill analysis](taptap-suite/references/taptap-app-edit/references/app-edit-analysis.md) 读取模块、包体、版本和资质，由 Agent 汇总当前阻断项。只检查当次返回且可见的字段；动态必填、包体限制或资质无法确认时明确标记未知，不能推断为通过。

Skill 分析只用于资料准备建议。用户明确要求提审后，展示 `prepare-review-snapshot` 和 `precheck-app-review` 的当前结果；预检发现问题时说明风险；用户明确跳过预检或继续时按 [audit and history](taptap-suite/references/taptap-app-edit/references/app-edit-audit-and-history.md) 提交，由提交接口做最终校验。


### 文字字段

按用户要展示文字的位置选模块。游戏简介读 `basic-info`，首页推荐语读 `profile-promotion`。在该 App 本次 `get-module` 返回的 `fields` 里确认字段和原值，再填入 `changes[].field_id` 和 `expected`。游戏简介使用 `description`，首页推荐语使用 `promotion_text`。

| 用户怎么说 | 处理 |
| --- | --- |
| “改成 Y” / “就用这段” | 用户已给最终值，直接 `save-changes` 写入，不再包装候选 |
| “帮我写 / 生成 X” | 直接给 2-3 个可落库候选；用户选定后立即写入 |
| “帮我优化 / 润色 X” | 先读当前值，再给 2-3 个改写候选；当前值为空则按创作型处理 |

- 候选必须是选中即可写入的最终值，不先让用户选风格或方向。
- 没有足够素材时用一个问题索要必要输入，不抛多轮风格问卷。
- 用户选定最终值后直接写入并展示 diff，不再追加“是否保存”确认。
- 每条 change 先读取最新并发快照：`expected` 直接原样回填该字段读取时的 `current_value`。`current_value` 为 `null`（首次写入）时，`expected` 传 `null`（不要传 `[]` 或空字符串）；其余情况（string / 数组 / 数字 / 布尔 / 图片对象）原样回传。除显式 `force=true` 外，每条 change 必须携带 `expected`。
- `title_ios`、`description_ios`、`icon_ios`、`banner_4_ios`、`square_promo_image_ios`、`screenshots_ios` 是可选 iOS 覆盖；空值（`current_value` 为 null）表示继承 Android。清空 iOS 覆盖字段恢复继承时，`expected` 使用该 iOS 字段自己的严格 `current_value`。
- `category` 是可编辑的游戏类型；C 端商店标签当前不能通过本 skill 或 CLI 修改。`age_grade`、`apk_package_name`、`mini_game_play_enabled` 也不能作为普通字段保存。

保存字段前也必须先确认可编辑草稿；无草稿时，先检查创建前置条件，在用户已授权的编辑意图内创建。创建后丢弃此前所有字段 `expected`，重新读取对应模块的 `current_value` 再构造 changes。不能把创建草稿前的字段值用于新草稿，也不能把 dry-run 成功当作草稿可编辑的证明。

### 保存失败与部分完成

- 批量发布时，用 `save-changes --dry-run` 校验字段名。若校验指出某个 `changes[i].field_id` 无效，按提示的合法值修正该项；完整清单可用 `taptap-cli schema app save-changes` 查看。保留已上传的图片回执和视频 ID，修正字段模板并重新预览。确认保存并读回后，再继续该 App 的包体或提审步骤。

- 先区分缺少 `expected`、字段值漂移、字段约束不符与草稿不可编辑；不要把所有 conflict 都归因其他人修改。
- conflict 或响应含 `stale` 时，重新读取受影响字段与当前草稿。目标值已经存在则报告“当前值已符合目标”，不重复写，也不声称刚才失败的请求完成了保存。
- 409 的 `error_description` 会点名漂移字段的中文名；按 [field map](taptap-suite/references/taptap-app-edit/references/app-edit-field-map.md) 把它对到 `field_id` 与所属 `module_id`，再用 `call_tool(name:"app get-app-module", args:{developer_id:"<developerId>", app_id:"<appId>", data:{module_id:"..."}})` 读该模块的 `current_value`，原样回填到对应 change 的 `expected`。恢复读取必须显式带发生冲突的原厂商与游戏 scope：插件不继承上一次保存的 scope，CLI 也可能回落到本机另存的默认目标，读错游戏会把错的值填进 `expected`。`expected` 必须等于该字段当前的 `current_value`：字段当前为空时才能传 `null`，字段有值时传 `null` 会被服务端当作「缺 expected」并返回 409，需要按 `get-app-module` 的本次读数原样回填。同一目标再冲突一次就停止重试，报告观察到的状态，不要原样重发。
- 仍需修改时，展示新旧差异，按原用户目标重新决定变更，并使用最新 `expected`；不得自动 `force`、撤审或撤销定时。请求内容变化时使用新的意图幂等键，不复用不同 payload 的旧 key。
- `updated_fields` 与 `stale` 分别核对；批量保存只报告有写入回执或同资源回读证据的字段。只成功部分时保留已完成项，不整批重复保存；只有 dry-run 或后续提审成功不能补足此前字段保存证据。
- 草稿不可编辑时按实际版本状态解释可选操作；无草稿时先核对 `create-draft` 前置条件，不自动撤审或重置来绕过状态限制。

### 图片与视频

写入图片值时**必须带上完整 info**（`app save-changes`）：值为 `{"url": <完整 HTTPS URL>, "info": {"size": ..., "format": ..., "width": ..., "height": ..., "image_ave": {"rgb": "0xRRGGBB"}}}`，五项缺任何一项，服务端直接 400 `图片值必须同时提供完整的 info`。`info` 唯一可靠来源是 `call_tool(name:"upload", …)`（素材库 `upload-image`）返回的 `data.info`，原样复制即可；`search-assets` 候选条目也能用，但老素材可能没有 `image_ave`。`width`/`height`/`size` 必须是正整数，`format` 不能为空，`image_ave.rgb` 必须是 `0xRRGGBB`（`e00000`、`true`、`红色` 都会被 400）。禁止使用 `attached://`、`file://`，也不要手写或估算尺寸。

外部图片（第三方 HTTP 地址、用户直接给的链接）必须先下载并调 materials 手册的 `upload` 收录，拿到返回的 `url` 与 `info` 才能写入。`upload` 保证返回带 `image_ave` 的完整 info；取不到平均色时上传本身会失败（换一张或经用户确认后加 `yes: true` 重试），不会给出不可写入的 info。

`image_ave.rgb`（形如 `0xe00000`）决定 C 端占位色，新图**必填**：缺了就是 400，不再是「回落白底」。它的来源只有 `upload` 返回的 `data.info` 和带 `image_ave` 的 `search-assets` 候选条目，**不要自己估色或照抄其他图片的值**。老素材（2026-10 之前收录、没有平均色）不能直接写入资料字段，必须重新 `upload` 一次拿到完整 info。

同槽位改写例外：值的 `url` 与该字段当前值完全相同时，可以只传 `{"url": ...}` 或裸 URL，服务端会以存量 info 为底、用你显式给的字段覆盖（例如只改 `color_model`）。但这只适用于你想保留的那张已有图片。清空 iOS 覆盖字段（`icon_ios`、`banner_4_ios`、`square_promo_image_ios`、`screenshots_ios`）恢复 Android 继承时仍按字段手册传 `value: null`。

消息含 `<image-attachment>用户上传了一张图片，URL 为：https://...</image-attachment>` 时，先转 materials 手册的 `upload` 收录并拿到 `data.url` 与 `data.info`，再按上面的对象形态写入。

写图片前读字段 `image_spec`。多张截图按意图使用：

- 追加：`op: 'append'`
- 删除：`op: 'remove'`（`value` 写从最新字段值读取的存量 URL；作为选择器可以只写 URL，不需要 `info`）
- 整组重传：`op: 'replace'`
- 替换一张：`op: 'replace_one'`，并传从最新字段值读取的 `old_value`

数组里每一项都用同一个 `{url, info}` 形态；`op` 与数组语义参照 `save-changes` 的字段说明。

```text
call_tool(name:"app save-changes", args:{app_id:"<appId>", developer_id:"<developerId>", data:{changes:[{field_id:"screenshots", op:"replace_one", old_value:{url:"https://example.com/old.png"}, value:{url:"https://example.com/new.png", info:{width:750, height:1334, size:826326, format:"png", image_ave:{rgb:"0x223344"}}}, expected:[{url:"https://example.com/old.png"},{url:"https://example.com/keep.png"}]}]}, idempotency_key:"<stable-save-intent-key>", dry_run:true})
```

开放 Android 或官方 PC 下载、试玩时，盘点素材就核对实机录屏。当前草稿可能要到开放游玩后才显示必填；保存分发设置（`platform-status`）或推荐素材设置（`profile-promotion`）后，准备提审前必须重读 `assets-upload`（`prepare-review-snapshot` 返回 ready 不能替代重读素材模块与完整预检）。缺少时询问是否有真实录屏或可否录制本次构建的实际游玩过程，转 materials 手册用 `upload-video`（`scene:"gameplay_demo_video"`）上传。

资料视频规格必须以 `get-app-module("assets-upload")` 返回的 `video_spec` 为准。用户询问 `trailer` / `gameplay_demo_video` 的格式、大小、时长、分辨率、比例或内容要求时，先读取规格，只做判断，不调用 `save-changes`。

- 不凭记忆复述具体限制；规范来源、动态规格优先级、冲突口径和检查项统一按[游戏物料要求](taptap-suite/references/material-requirements.md)执行。
- 填写或替换素材时按 [review risk checklist](taptap-suite/references/taptap-app-edit/references/review-risk-checklist.md) 展示当前字段相关的官方规则、确定性检查结果和需要人工判断的内容要求；历史拒审必须单列来源。
- 已用 `call_tool(name:"upload-video", …)` 上传时，字段值传返回的数字 `videoId`，不是 URL（视频字段不需要 `info`）。
- 未上传时转 materials 手册执行 `upload-video`（`--scene` 指定资料回填目标；其预览会读取目标字段的实时 `video_spec`，展示目标与规范，不会上传文件），拿到返回的数字 `videoId` 后按本节写入。`scene` 只表示本地资料回填目标，不会发送给上传接口（`getVideoUploadToken` / `completeVideoUpload`）。
- **拿到 `videoId` 即视为上传完成，直接写字段，不要等待或轮询转码/审核状态**。转码（transcoding）和素材审核是服务端后台异步流程：转码只影响「商店页能否预览」（转码完成前可能无法预览），不影响「字段已写入 videoId」；素材审核是提审后服务端判断，agent 在写字段这一步没有接口确认、也不需要确认。不要把「转码/审核仍在处理」输出成「素材状态未确认/无法验证」——那是 materials 手册的 `get-video-detail` 轮询场景（仅当用户主动要求确认视频可播/素材库收录时才用），不是资料字段回填的必做步骤。
- `trailer` 与 `gameplay_demo_video` 必须使用不同的 `videoId`。修改任一字段前先读取两者当前值，并校验本批变更后的最终值；若工具返回重复冲突，不要用相同 ID 重试，要求用户选择或上传另一个视频。不同 ID 只表示引用不同对象，不能据此宣称内容不雷同或语义审核通过。

### 小游戏广告

查开关、选包 / 换包 / 清空后、完整预检及提审前，读取当前版本的包体模块。只查询或预检时不保存。

首包绑定前可能看不到开关。准备发布 H5 或 TapTap 制造时，随其他资料确认尚未明确的本版意愿。H5 使用 `+publish-game` 时，只有用户明确选择了开启或关闭，才在预览和执行时分别传对应的 `miniapp_ad:"on"` 或 `miniapp_ad:"off"`。命令只补空值，不覆盖已有选择。

```bash
call_tool(name:"app get-module", args:{developer_id:"<developerId>", app_id:"<appId>", data:{module_id:"package"}})
```

**完整预检先核对资料单号，再读开关。** 比较包体模块的 `revision` 与预检的 `app.version_id`，按数字编号比较。不一致时不要使用该模块的开关值，重读后仍无法核实就报告「小游戏广告：待确认」，保留其他预检结果。只有同一份资料才能按下表报告选择。

以包体模块的 `result.fields.miniapp_ad_enabled` 为准，不按游戏类型、历史包体或广告位推断。

- 返回该字段就按下表读取。H5 和 TapTap 制造适用，混合 APK 也一样。制造包体也会显示为 `spark`，不能据此跳过已返回的开关。
- 读取失败或 `fields.package.hint` 提示包体广告设置无法确认时，说明暂无法确认并重试。
- 正常未返回该字段时，选包和提审跳过此项，不写入。用户专门询问时，先核对本次包体。传统 Tap 小游戏（`mini_app`）和普通 Spark 不适用，不要把缺失说成关闭。

仅问开关时只回答下表的值，不附开通条件、修改建议或追问。包体模块优先返回未发布资料。优先复用同版体检的 `app.lifecycle` 和 `app.target_source`。否则从 `list-versions` 取 `version`，用 `get-version` 查详情。用模块 `revision` 核对详情的 `version_id`，不用版本名。审核中、定时发布、等待手动发布的资料注明对应状态，不能当成线上版本。仅确认来源为已发布版本时才标注「已发布版本」。来源不明时不推断线上状态。

仅问能否开启时看 `options` 与 `hint`，可选开启时只答「当前可以开启小游戏广告。」不能推断已签约。两项都问则分别回答。接入渠道见[广告配置](taptap-suite/references/taptap-game-service/references/ad-config.md#广告接入渠道)。

| 当前字段 | 处理 |
| --- | --- |
| `current_value` 为字符串 `"true"` 或 `"false"` | 分别显示「小游戏广告：开启」或「小游戏广告：关闭」。默认沿用已有选择。 |
| `filled=false` 且 `current_value` 缺失或为空 | 显示「小游戏广告：未选择」。不能按广告变现状态或上一版代填。 |

查能否开启、用户要求开启或准备提审时，按以下规则处理。只做预检时报告现状和阻塞原因，不追问、不写入。

- 本版已关闭且 `options` 包含 `"true"` 时，预检提醒“本版「小游戏广告」开关已关闭，正式版将无法播放广告。”准备提审时，若用户尚未表态，随提审确认问一次“本版「小游戏广告」开关已关闭，正式版将无法播放广告。要为本版开启吗？”可保持关闭继续提审。已明确选择时不重复询问。只有用户明确同意开启，才按下方步骤保存，`expected` 传 `"false"`，`value` 传 `true`，读回后重新预检。
- 已关闭且不能确认可开启时，预检和提审只显示「小游戏广告：关闭」，不引导办理。用户明确要求关闭时按下方步骤保存。
- `options` 允许开启且尚未选择时，仅在准备提审时询问「本次版本是否开启小游戏广告？」用户已明确选择时不重复询问。
- 若仅可选 `"false"`，只在用户查询或请求开启、或广告阻塞提审时根据 `hint` 区分原因。明确不可用时提示「暂无法开启小游戏广告，请前往开发者中心「广告变现」查看。」无权限请联系厂商管理员。查询失败只提示「暂无法获取广告变现状态，请稍后重试。」
- 不主动建议关闭广告。`options` 仅用于判断能否开启。未选择或已开启时，不列出关闭选项，不说「只能关闭」，不转述原文中的关闭建议。仅说明当前选择、实际阻塞原因和办理指引，不自动改开关。

用户明确选择后，在可编辑草稿上用 `save-changes` 保存。将 `current_value` 原样传给 `expected`，未选择时显式传 `null`。`value` 传布尔值。例如，首次选择关闭时预览这一条变更。

```json
{"changes":[{"field_id":"miniapp_ad_enabled","expected":null,"value":false}]}
```

先用 `dry_run:true` 预览，按已有授权以相同数据和幂等键加 `yes:true` 保存，再读回包体模块核对。冲突时重读，不强制覆盖。选择开关不代表同意提审。

若预览提示 `field_id` 无效，用 `call_tool(name:"schema", args:{_positional:["app","save-changes"]})` 核对当前支持的字段。已包含 `miniapp_ad_enabled` 时重新预览。仍不支持时，请用户在开发者中心完成选择或更新 CLI 后重试。不要跳过预览直接写入。

### 包体槽位

绑定前先遵守[固定包体类型边界](taptap-suite/references/package-type-boundary.md)：仅更新已确认类型的版本或明确支持的附加用途。槽位 `available=true`、空 `expected` 或清空其它判别字段的协议行为都不是改变类型的许可；类型未知或不匹配时停止绑定，不能先清空再换类型。

国内普通非关卡游戏（排除关卡、UrhoX、Maker、Spark）先核对当前目录中 `listPackagesV2`、`selectPackageV2` 和 `clearPackageV2` 均可用。使用 `call_tool(name:"app list-packages-v2", args:{developer_id:"<developerId>", app_id:"<appId>"})` 读取同一草稿的 `revision`、`list` 和 `package_slots`，无需 `current_bindings`。按权限、平台和实际候选选择。每次只改一个槽。

| V2 槽位 | `package.type` | 已选版本的 `expected` 示例 |
| --- | --- | --- |
| `apk` | `apk` | `{"kind":"apk","apk_id":"101"}` |
| `mini_app` | `h5` | `{"kind":"h5","h5_version_id":"201"}` |
| `mini_app` | `mini_app` | `{"kind":"mini_app","mini_app_package_id":"301"}` |
| `windows` | `windows` | `{"kind":"windows","source":"legacy","package_id":"401"}`，分支模式原样保留分支快照及说明 |

已有 APK 和 Windows，小游戏为空时，预览添加 H5 的请求如下。换 APK 只选 `apk`。[只移除安卓包](#只移除安卓包)时保留已选小游戏。Tap 小游戏可独立绑定，与 H5 互斥。

```text
call_tool(name:"app select-package-v2", args:{developer_id:"<developerId>", app_id:"<appId>", data:{slot:"mini_app", package:{type:"h5", id:"201"}, expected:{kind:"none"}}, idempotency_key:"<stable-key>", dry_run:true})
```

用户明确要撤下小游戏时，才用 `app clear-package-v2` 清 `mini_app`。例如当前选中 H5 版本 201 时，清包请求为 `data:{slot:"mini_app", expected:{kind:"h5", h5_version_id:"201"}}`。用户确认后使用同一参数及幂等键执行 `yes:true`。该单实际发布时才撤下线上小游戏。不要传 ID 0、补空对象、按线上包回填已清空的草稿或先清再选。仅改资料、隐私、广告和其他包均不附带小游戏清包。H5 更新日志可选。

写后重读三槽，核对目标和保留项的类型、ID 和 Windows 分支说明。`revision` 是草稿 ID，同草稿换包不变。V2 失败后停止，不改用 V1 重试。旧网关和特殊形态沿用 V1 已有安全操作，不跨类型替换 `main`，不通过清主槽组包。

### 只移除安卓包

仅适用于国内普通非关卡游戏已绑定 APK + H5 或 APK + Tap 小游戏、只删 APK 并保留小游戏的请求。若另有 Windows 包也要保留。单包、仅 APK + Windows 和特殊形态沿用各自原流程。

1. [三项 V2 能力](#包体槽位)缺一就停止。确认草稿可编辑，用 `call_tool(name:"app list-packages-v2", args:{developer_id:"<developerId>", app_id:"<appId>"})` 重读同一草稿的 `package_slots`。缺少槽位或快照时停止，不能从候选补造。
2. 核对 `mini_app.expected.kind` 为 `h5` 或 `mini_app`，对应的 `h5_version_id` 或 `mini_app_package_id` 必须是正整数字符串。不符合就停止。记录当前小游戏和 Windows 快照。若 APK 已空（`apk.expected.kind="none"`），报告现状，不重复写入。
3. 仅当 `apk.expected.kind="apk"` 且 `apk_id` 是正整数字符串时，用 `app clear-package-v2` 只清 `apk`。将 `package_slots.apk.expected` 完整原样填入 `expected`。以下仅示例当前 APK 为 `101` 的情况。

```text
call_tool(name:"app clear-package-v2", args:{developer_id:"<developerId>", app_id:"<appId>", data:{slot:"apk", expected:{kind:"apk", apk_id:"101"}}, idempotency_key:"<clear-key>", dry_run:true})
```

4. `dry_run:true` 仅预览请求，不代表服务端校验通过。核对目标并确认授权后，仅将 `dry_run:true` 换成 `yes:true`，其余参数和幂等键保持不变。失败时停止，不退回 V1 清 `main`，不用 `force` 覆盖。禁止先清小游戏再删 APK。
5. 用 `app list-packages-v2` 重读同一草稿，确认 `apk.expected.kind` 为 `none`，小游戏类型和版本 ID、Windows 包及分支说明均未变。无法核实时说明实际结果，不报告已完成。

### V1 完整绑定输入示例

V1 完整绑定输入示例使用 `list-packages` 返回的 `package_slots`，固定包含 `main`、`windows` 和 `apk_mini_game_play`。每个槽位包含 `available` 与可原样回传的 `expected`；空槽位明确返回 `{"kind":"none"}`。响应缺少 `package_slots` 时必须停止资料页包体绑定并向用户说明缺少绑定所需的信息，当前无法完成包体绑定，不得从 `current_bindings` 或候选补造槽位快照。`current_bindings` 可用于核对绑定摘要及草稿归属，不能替代 `select-package` / `clear-package` 所需的 `expected`。

需要人工打开资料编辑页时，入口按 [shared execution](taptap-suite/references/shared-execution.md)「人工页面交接和链接输出」的推导规则生成；`/v3/<developerId>/app/<appId>/store` 不是资料编辑页，禁止使用。

绑定前先遵守[固定包体类型边界](taptap-suite/references/package-type-boundary.md)：仅更新已确认类型的版本或明确支持的附加用途。槽位 `available=true`、空 `expected` 或清空其它判别字段的协议行为都不是改变类型的许可；类型未知或不匹配时停止绑定，不能先清空再换类型。

`developer_id` / `app_id` 用 scope 参数，`data` 无需重复填写。`package.id` 来自本次 `list-packages` 候选的 `package_id`，保持字符串；不要使用 `current_bindings[].revision` 作为包体 ID。

例如，本次读取确认 `main.available=true`，`main.expected` 恰为 `{"kind":"none"}`，且目标候选是 `type="h5"`、`package_id="12345"`、`status="ready"` 时，`data` 的完整内容为：

```json
{
  "slot": "main",
  "package": {"type": "h5", "id": "12345"},
  "expected": {"kind": "none"}
}
```

以上 ID 仅为示例；实际使用本次选定候选。`expected` 必须替换为同次 `package_slots.main.expected` 的完整原值，包括已有绑定的全部字段，不能根据目标包体类型猜 `kind`，也不能把 `none` 当默认值。缺少快照时停止绑定。

```text
# 先预览；确认后用相同 payload 和 key 加 yes:true
call_tool(name:"app select-package", args:{
  app_id:"<appId>", developer_id:"<developerId>",
  data:{slot:"main", package:{type:"h5", id:"12345"}, expected:{kind:"none"}},
  idempotency_key:"<intent-key>", dry_run:true})
```

参数校验失败时，根据错误指出的字段、预期类型和恢复提示修正；不要连续猜测不同枚举或来回切换 ID 类型。若错误与本次读取结果不一致，核对当前命令定义及原始读取结果；仍无法确定正确输入时停止，不重复提交相同错误请求。

### 选包和清包流程

按以下顺序操作。

1. **先确认可编辑草稿**：同一 app / developer 下调用 `app list-versions`，必要时 `app get-version` 核对当前草稿状态。上传成功只表示包体进入包体库，不表示已有资料草稿；不要凭上次绑定成功或对话历史认定草稿仍存在。
2. **无草稿时先处理草稿创建**：检查 `create-draft` 的当前前置条件；用户已授权本次资料换包且前置条件满足时创建草稿。审核中、定时上线或状态不明确时先说明阻断，不自动撤审、重置或覆盖。`create-draft` 失败就停止绑定。
3. **读取目标草稿的包体与槽位**。创建草稿后必须重读：`create-draft` 成功后丢弃创建前取得的所有槽位快照；即使先前返回 `expected={"kind":"none"}` 也不能沿用，新草稿可能继承旧版本绑定。创建或更换草稿后按[包体槽位](#包体槽位)重读：V2 用 `app list-packages-v2`，V1 用 `app list-packages` 并另核对 `current_bindings`。缺少必要快照时停止写入。国内普通非关卡游戏已绑定 APK + H5 或 APK + Tap 时，[只删 APK 保留小游戏](#只移除安卓包)必须用 V2。
4. 选择同次 `list` 中类型匹配且 `status=ready` 的候选，目标槽须 `available=true`。将 `package_slots.<slot>.expected` 原样回填给同一协议的选包或清包命令。清包无需旧包仍列在候选中。
5. 使用稳定 `idempotency_key` 先 `dry_run:true`；按已有授权用相同 payload 和 key 加 `yes:true`。预览后若创建、更换或重置了草稿，返回第 3 步重新读取和预览，不复用旧快照。
6. 写入后重读同一协议的包体列表，核对同一 app、slot、包体类型与 ID 和新 `expected`。二维码成功、上传成功或开发包创建成功均不能替代绑定读回；仅上传或自测目标不强加绑定。

读回确认主包已绑定后，用 [`app +readiness --play-on`](taptap-suite/references/taptap-app-edit/references/app-edit-audit-and-history.md#正式发布) 核对本轮目标平台，未指定时只查看 `platform-status` 已启用的平台。对 `release.play_targets` 中包体类型和 ID 与本次主包一致、状态为 `change_required` 的平台，合并建议将「敬请期待」改为游玩或下载。保留用户明确的分发选择。仅绑包时只建议，已授权开放时按原范围保存并读回。

失败按具体原因处理：

- **422 / failed_precondition**：先读服务端原因。没有草稿则返回第 1、2 步，创建后必须执行第 3 步；其它前置条件失败按实际原因处理，不一概创建草稿。禁止原样重试、换幂等键连发或加 `force: true` 绕过。
- **409 / stale_state**：不等于“别人修改了”。先检查快照字段是否正确、读取后是否创建过草稿，再重读当前草稿和槽位。若目标已经绑定，只报告当前状态已达成，不归因失败请求，不重复写；否则比较变化并按原授权重新决策，重新预览。再次冲突时停止并报告状态，禁止自动覆盖。
- **expected 校验失败**：`package` 使用 `{"type":"h5","id":"目标版本ID"}`，当前 H5 槽位的 `expected` 使用 `{"kind":"h5","h5_version_id":"旧版本ID"}`；不能把 `id` 写进 expected，不能遗漏 `h5_version_id`，不能把 ID 改成数字。`none` 仅代表本次读取的空槽位，不能作为默认值，也不能携带旧包 ID。即使显式使用 `force: true`，也不能省略或伪造 expected。

Spark 版本有专用编排命令，避免把包体管理概览误当成资料页绑定接口：

```text
call_tool(name:"app +bind-spark-version", args:{app_id:"<appId>", developer_id:"<developerId>", data:"@spark-binding.json", idempotency_key:"<intent-key>", dry_run:true})
```

先从同次 `call_tool(name:"app list-packages", args:{data:{package_types:["spark"]}})` 选择
`status=ready` 的候选，把其 `package_id` 原样作为 `version_code`，并复制
`package_slots.main.expected`。dry-run 会按 startup Catalog 离线校验精确
`selectPackage` 输入并生成 apply 命令；`args.payload_digest` 同时固定已校验
payload 和 idempotency key，用户确认后必须原样执行该命令。apply 会重新读取候选、槽位
可用性和 expected，写后再读回目标
`spark_version_code`。未知写入结果按返回的 readback 命令先查询，禁止盲目换 key
重试。不要先调用 `clearPackage`，也不要把 Tap 小游戏 package ID
塞进 Spark payload。

| 槽位 | package.type | 说明 |
| --- | --- | --- |
| `main` | `apk` / `mini_app` / `spark` / `h5` | 互斥型主包体 |
| `windows` | `windows` | Windows 包体，可带 branch |
| `apk_mini_game_play` | `mini_app` / `h5` | APK 附加的 Tap 小游戏或 H5 版本，两者不能互相覆盖 |

- 槽位、`available` 或 `expected` 缺失时必须停止。`available=false` 时禁止选包。仅当本次 `list-packages` 返回完整的 `package_slots.windows.expected` 且 `kind="windows"` 时，可在确认后用 `clear-package` 清理残留的 `windows` 槽。此操作会清空 Windows 正式包、全部正式分支和更新日志 `pc_whatsnew`，保留预下载包。
- Tap 小游戏主包体使用 `slot:"main"` + `package.type:"mini_app"`；只有 APK 附加游玩方式使用 `apk_mini_game_play`。
- 普通星火和 TapTap 制造共用 `main/spark` 地图主包，官方 PC 无需另传 EXE。用 `+bind-spark-version` 绑定已有 ready 版本，写前重查候选。地图版本号不能与 Tap 小游戏的包体 ID 互换。
- V1 单包选 H5 用 `slot:"main"`，`package.type` 用 `h5`，`package.id` 取版本 ID 字符串，不带 `h5Package`。H5 不使用 `windows` 槽或 `upload-pc-package`。
- V1 主附槽只用于核对原有绑定。附加 H5 的快照为 `{"kind":"h5","h5_version_id":"201"}`，附加 Tap 小游戏使用 `tap_mini_app_play` 和 `mini_app_package_id`。新组合使用 V2。
- 上传回执的 `readinessCheck.bound` 表示本次 H5 已选中。`boundMainPackage` 仅表示它作为主包展示，有 APK 时为 false。
- Windows 使用当前协议的选包和清包命令，不写 `save-changes.pc_package_id`。同时设置启动器包和游戏本体包时，每写一个 branch 后重新读取，再用最新 `expected` 写下一个。
- Windows 快照必须原样保留 `kind:"windows"`、正整数字符串 `package_id` 和 `source:"legacy"` / `"branch"`。`branch`、`branches` 可选；存在时 branch 为非负整数字符串，分支项必须有 branch，package_id 与 whatsnew 可选，不能把空分支列表推断成 none，也不能用上传 selector 的 id 替代 package_id。
- APK 内部配置仍用 `save-changes`：先读 package 模块，再修改防沉迷、TapPlay 授权、更新日志、更新模式和活动关联等当前可见字段；支持语言当前不可编辑，默认 `zh_CN`。
- 用户选择“未接入防沉迷”时写 `apk_anti_addiction_status=not-integrated`；工具会同步 `apk_sandbox_authorized=true`，回复中说明这是提审要求。
