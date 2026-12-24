# Qualification draft

## 适用场景

用户要保存版号、备案、隐私、AI、软著、授权书、安全评估等非敏感材料，或工具返回需要人工填写的资质时使用本 reference。

## 小游戏域材料边界

按 `assessment.requirements[]` 核对每项的 `domains[]`、`write_domain` 和操作阻塞。混合游戏同一项可能同时含 `app_audit` 和 `mini_app`。通用保存、提审只办理当前适用的 `app_audit`，不额外传域参数。撤回按[原在审字段](taptap-suite/references/taptap-qualification/references/qualification-lifecycle.md#提交与撤回)核对。小游戏部分用[专用流程](taptap-suite/references/taptap-qualification/references/material-handoff-resume.md)。一个域的阻塞或保存结果不能套用到另一域。

| 材料 | 应用资质 | 小游戏 |
| --- | --- | --- |
| 隐私 | APK 和 Windows 共用一份[客户端政策](taptap-suite/references/taptap-qualification/references/qualification-materials.md#客户端隐私政策) | H5、Spark 和 Tap 小游戏按[独立声明](taptap-suite/references/taptap-qualification/references/material-handoff-resume.md#隐私声明办理流程)另查草稿、提审和撤回条件 |
| ICP | 仅办理适用的 APK 核准信息，Windows 无此项 | 单独查备案、主体核验和所选版本。可办理的 H5_GAME 使用专用命令 |
| 防沉迷 | APK 的 TapPlay 豁免、强制审核要求和 Windows 的要求分别以评估为准。纯 H5 或 Spark 也可能适用应用资质流程 | Tap 小游戏有内购或评估要求时单独办理，缺少对应命令时交接后台 |

按域核对 `has_saved_material`、`status`、`review_status` 和 `effective_status`，缺失或读取失败时保留未知。专用命令的操作条件取自对应进度。只有应用资质与小游戏的独立结果都已核对，才能报告整项完成。

## 创建类型声明与恢复

创建时选定的包体类型遵守[固定包体类型边界](taptap-suite/references/package-type-boundary.md)。正常保存联网、内购、AI 等事实时省略 `app_features.package_types`，保留已有声明；不能用资质保存把 H5 改成 Tap 小游戏或其他类型，也不能用声明覆盖实际包体。

仅当本次创建返回 `created:true`、`package_type_saved:false` 且已保留 appId 与创建类型时，才按以下流程补存同一选择：读取当前 schema，用同一 appId/devId 预览并保存 `{"app_features":{"package_types":["h5"]}}`（示例仅适用于本次确实选择 H5；其它类型必须逐字沿用创建选择 `apk` / `windows` / `mini_app`）。不得添加未经确认的业务事实，不重放创建。补存成功后调用 `package-management get-available-package-types`，读取 `data.result.declared_package_types`；H5 必须精确为 `["h5"]`，Tap 小游戏必须精确为 `["mini_app"]`，并与创建选择一致，不能只看 `available_package_types` 或保存接口返回成功。读回确认后才能继续包体上传；恢复以本次读回为准，原创建响应的 `package_type_saved:false` 不会被改写，不要为了取得新的创建回包而重放创建。缺失来源、既有声明冲突或关联对象不存在时停止，不把这个恢复步骤当成给任意游戏选择首包类型的入口。

APK + Windows 的已确认附加用途单独处理：先读取已有 `declared_package_types`，仅允许保留原 APK/Windows 类型并增量保存 `{"app_features":{"package_types":["apk","windows"]}}`；不能删除原类型、从 H5/Tap 小游戏转入，或把它用于其它类型组合。保存后重新读回两项声明，并确认原有平台、槽位和权限门禁均满足，再处理附加包体。仅有 `["apk"]` 或 `["windows"]` 的声明不能自动扩展为两类。

## 保存非敏感材料

保存前核对审核范围，含 AI 和适龄。增量审核期间不要改动在审的 `submitted_fields`。整单审核期间保留全部在审材料。范围不清时先核实，无关材料按各自条件编辑。

可合并的草稿一起展示各项变更、适用范围和删除影响，只确认一次。`save-draft` 一次只传一种 `qualification`，可同时携带 `app_features`。办理 AI 声明时把判断依据和声明放在同一请求。不同材料或独立隐私等专用草稿，先逐项预览，再按已确认范围顺序执行，每项使用自己的幂等键和最新快照。混合隐私先核对双方状态，保存客户端政策后再保存独立声明。每步都读回，刷新下一步的快照并复核预览。仅快照随已确认的写入变化时不重复询问，范围、值或影响改变时重新确认。中途失败或结果未知时先核实，保留已办结果，不整批重放。保存授权不包含提审或撤回。

1. 先确定 `qualification_type`，再读取当前 schema：

   ```text
   call_tool(name:"schema", args:{_positional:["qualification","save-draft"]})
   ```

2. 先读 `qualification get-assessment`，把本次返回的 `snapshot` 原样放在写请求顶层的 `expected_snapshot`。按 [qualification materials](taptap-suite/references/taptap-qualification/references/qualification-materials.md) 构造输入。`qualification.qualification_type` 是联合类型的判别字段，必须传入；不要传顶层 `qualification_type`，也没有 `kind` 字段。
3. 只有已确认可公开展示的非敏感图片材料才使用公开素材上传；证件、合同和私密资质即使是图片也转开发者后台，不读取文件正文。公开图片上传由 `taptap-materials` 执行（即 `call_tool(name:"upload", …)`，成功自动收录素材库），拿到返回的 `data.url` 后再构造 draft 输入。版号、授权书、安全评估等 PDF 或其他非图片文件不走图片上传；当前 CLI 没有通用文件上传命令，应使用已有 HTTPS 文件 URL 或开发者后台页面完成上传。

4. 先预览再写入：

   ```text
   call_tool(name:"qualification save-draft", args:{developer_id:"<developerId>", app_id:"<appId>", data:"@qualification-draft.json", idempotency_key:"<draft-key>", dry_run:true})
   ```

   用户确认后执行真实写入，并追加 `--yes`：

   ```text
   call_tool(name:"qualification save-draft", args:{developer_id:"<developerId>", app_id:"<appId>", data:"@qualification-draft.json", idempotency_key:"<same-draft-key>", yes:true})
   ```

## 结果分流

- 保存后调用 `qualification get-assessment`，按本次材料类型用 `assessment.material_summary` 核对所填内容及适用的 `proof_files`，用 `requirements` 核对审核进度和剩余必需项。按[面向用户的回复](taptap-suite/references/taptap-qualification/references/qualification-analysis.md#面向用户的回复)说明实际查到的内容。读取不完整时，明确哪些内容尚无法确认。
- 敏感材料停止该项写入，按下方页面规则交接。其他已获授权且相互独立的材料可继续办理。

- `blocked=true`：展示 `next_action`，不自动重试写操作。
- 顶层 `ok=false`：按 `error.type` / `error.subtype` / `error.hint` 解释修复方向；业务结果按当前 operation 的声明字段（`save-draft` 为 `qualification_type`）解释。当前资质 output schema 没有通用的 `data.result.ok`。两者都不自动重试写操作。

## 敏感资质页面交接

实名主体、证件、营业执照、联系人、隐私正文等由用户在开发者后台填写。不把敏感值放入 CLI 请求，不在日志或回复中回显。

正式环境使用 CLI 给出的公开入口，缺少链接时提供菜单路径。普通游戏在“资质认证”找到对应材料。关卡日常维护隐私进“游戏包体”，保存可能直接送审，操作前先说明。身份未知时说明两条路径，无需为生成链接再查一次。回复中省略内部环境名称和地址，不根据接口地址拼链接。

仅 ICP 可追加 `?qualification=icp-filing` 打开对应模块。用户操作后，独立声明查 `qualification get-privacy-progress`，普通资质查 `qualification get-assessment`。分别核对是否保存、审核进度和生效状态。仍需提审且用户要求时，再预览、确认并提交。材料未完成或查询失败时不自动补写。


自动化调用只使用 CLI 支持的接口，不调用网页专用的 `present-qualification-input-card`。提供页面链接不代表已打开填写窗口、已代填或已保存；用户在页面完成操作后，由 CLI 查询确认。

保存完成后重新读取 snapshot，不能沿用保存前的确认标识提交审核。发现并发修改或材料冲突时，先确认要保留的内容，再重新查询并核对后续操作；不要自动覆盖。

## 办理域未知与后台保存失败

当前版本包体类型未确认时，先核对绑定或已保存的类型声明并重新查询完整评估，不把未知归为应用资质域，不借线上包或应用审核单推断独立隐私声明已完成。H5 普通应用资质的提交回执，只能说明该审核请求的结果；独立隐私声明是否已保存、在审或生效，须单独查询隐私进度。

后台保存也可能因校验或服务问题失败。用户只使用第三方 SDK、未使用所列个人信息权限时，不能为了绕过保存失败而虚构权限、改选“不处理个人信息”或用应用隐私链接代替当前材料。保留实际错误和请求编号，引导支持人员核查；说明“当前隐私配置尚未保存成功，需核查后台返回的错误”，不承诺转后台一定能完成，也不重复提交已成功的其他审核请求。
