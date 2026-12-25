# Qualification material fields

## 内容导航

- [资质类型](#资质类型)
- [构造原则](#构造原则)
- [常见示例](#常见示例)
- [AI 接入声明](#ai-接入声明)

## 适用场景

本文件只用于构造 `qualification save-draft` 输入。最终字段和枚举始终以当前命令为准：

```text
call_tool(name:"schema", args:{_positional:["qualification","save-draft"]})
```

## 资质类型

| 业务名称 | `qualification_type` |
| --- | --- |
| 游戏版号 | `game-license` |
| ICP 备案 | `icp-filing` |
| 隐私合规 | `privacy-compliance` |
| 防沉迷 | `anti-addiction` |
| AI 接入声明 | `ai-declaration` |
| 软件著作权 | `software-copyright` |
| IP 授权书 | `authorization-letters` |
| 安全评估 | `security-assessment` |

## 构造原则

- `qualification.qualification_type` 是联合类型的判别字段，必须传入；顶层**不接受** `qualification_type`，也没有 `kind` 字段。
- 文件字段传对象 `{ "type": "img|pdf|video", "url": "<https-url>" }`；多文件字段传对象数组。
- 文件引用使用已确认且获准使用的 HTTPS 地址；不要求已有可用引用的材料重复上传。需要上传本地文件时，只有确认可公开展示的非敏感图片使用 `taptap-materials`；私密文件不得进入公开素材库。PDF/证明视频缺少合适上传能力时由用户在开发者后台上传，再由 CLI 查询保存结果。DOC/DOCX 不在文件类型枚举中，不能伪装成 PDF。
- 不使用页面表单别名，如 `privacyPolicyUrl`、`policyLink`。
- ICP 的 `icp_entity_type`、`icp_entity_name`、`icp_entity_license_no` 由 schema 声明为 CLI 输入，但属于敏感主体信息：接口具备这些字段不等于本手册会收集它们。本手册将敏感主体信息交由用户在开发者后台填写，不放入 CLI 请求、日志或对话；CLI 查询保存和审核状态，并接续允许的非敏感操作。
- 不在命令、日志或对话里暴露身份证号、营业执照号、联系人等敏感信息；工具要求人工填写时转页面。

## 常见示例

游戏版号：

```json
{
  "qualification": {
    "qualification_type": "game-license",
    "isbn": "<版号>",
    "isbn_file": { "type": "pdf", "url": "<https-url>" }
  }
}
```

常规 APK 的 ICP 核准信息包括包体库提供的 APK 包名、核准主办方类型、对应主体信息和 ICP 核准号。包名只读，无需核准截图，不再索取或补传 `icp_file`。主体资料由用户在同一环境的开发者后台填写。保存后查 `get-assessment`，按应用资质域核对草稿和提交条件。包含小游戏时另查[小游戏备案](taptap-suite/references/taptap-qualification/references/material-handoff-resume.md#备案icp-和主体)。前置备案和广告相关证明按对应入口核对。


以下示例仅适用于允许自填链接的[客户端隐私政策](#客户端隐私政策)。

```json
{
  "qualification": {
    "qualification_type": "privacy-compliance",
    "privacy_qualification": {
      "privacy_policy_link": "https://example.com/privacy"
    }
  }
}
```


软件著作权：

```json
{
  "qualification": {
    "qualification_type": "software-copyright",
    "copyright_number": "<登记号>",
    "copyright_file": { "type": "pdf", "url": "<https-url>" }
  }
}
```

IP 授权书：

```json
{
  "qualification": {
    "qualification_type": "authorization-letters",
    "power_of_attorneys_file": [
      { "type": "pdf", "url": "<https-url>" }
    ]
  }
}
```

安全评估：

```json
{
  "qualification": {
    "qualification_type": "security-assessment",
    "safety_report_file": [
      { "type": "pdf", "url": "<https-url>" }
    ]
  }
}
```

防沉迷（`anti-addiction`）：

接入状态 `anti_addiction_status`（必填）：

| 值 | 含义 |
| --- | --- |
| 1 | 未接入未成年人防沉迷服务 |
| 2 | 已接入未成年人防沉迷服务（TapTap SDK） |
| 3 | 已接入未成年人防沉迷服务（其他） |
| 4 | 已接入未成年人防沉迷新规 |

材料字段（字段较多且随游戏形态变化，最终以当前 `qualification save-draft` schema 为准）：

| 字段 | 含义 |
| --- | --- |
| `anti_addiction_read` | 是否已阅读防沉迷须知 |
| `anti_addiction_zxb` + `anti_addiction_zxb_file` | 是否接入中宣部实名 + 证明文件 |
| `anti_addiction_guest_recharge_file` | 游客充值限制文件 |
| `anti_addiction_lt8_recharge_file` | 8 周岁以下充值限制文件 |
| `anti_addiction_ge8_lt16_recharge_file` | 8–16 周岁充值限制文件 |
| `anti_addiction_ge16_lt18_recharge_file` | 16–18 周岁充值限制文件 |
| `anti_addiction_video_file` | 防沉迷说明视频 |

按[各域要求](taptap-suite/references/taptap-qualification/references/qualification-draft.md#小游戏域材料边界)分别办理。APK 未自行接入时，先核对包体侧 `apk_anti_addiction_status` 和 TapPlay 授权。授权必须征得用户同意。只有评估确认豁免时才跳过该端材料，强制审核仍按返回要求办理。不能把 APK 豁免套用到 Windows 和 Tap 小游戏。

## 客户端隐私政策

APK 和 Windows 共用一份政策，纯 Windows 可自填链接。先查 `assessment.privacy_policy_modes.allowed`，以当前服务端支持的选项为准。

- `url` 可用时，沿用现有有效链接或由用户提供链接。`hosted` 可用、没有不可用原因且用户选择托管时，在 `privacy_qualification` 传 `use_general_privacy_policy:true`，链接由服务端生成。缺少托管资格时不能擅自改成其他方式。
- 托管取决于创作大赛报名、未发布 APK 的 TapPlay 授权和未自行接入防沉迷等条件。按 `hosted_unavailable_reason` 说明原因。`developer_not_registered` 表示未报名，`tap_play_not_available` 表示 TapPlay 条件不满足，不猜具体哪一项未达标。
- `not_applicable` 表示托管不适用，例如纯 Windows。只有小游戏包体时按准入办理独立隐私声明。`unknown` 或缺少选项时说明资格尚未确认，不推荐托管。已存在托管政策不能证明当前允许新选托管，不擅自改写原政策。

## AI 接入声明

1. 只在本次需要声明时核对接入情况。沿用同一游戏及包体范围的明确答复或已保存声明。`has_saved_material=true` 且 `material_summary.provide_aigc_service` 明确为 `false` 才能从回读确认未接入。仅有包体、截图、历史默认值或旧特征值均不能推断接入情况。确认本次缺答时只问一次“游戏内是否接入生成式 AI 服务？”开发时用 AI 制作素材、编写代码不算接入。读取失败时先核实，用户不确定时保留待确认，不默认填 `false`。
2. 办理声明时，用同一答复填写 `app_features.has_ai_content` 和 `qualification.aigc_qualification.provide_aigc_service`。多包体只补问不明确的适用范围，任一包体接入则两项均为 `true`。用 `aigc_qualification.package_types` 列出实际接入的包体。全部未接入且无证明时，明确传 `provide_aigc_service:false`、`package_types:[]` 和 `proof_files:[]`。已有截图时先按下文核对删除影响。不要改动 `app_features.package_types`。
3. 把声明和本次要保存的判断依据放进同一次 `save-draft`，按[草稿流程](taptap-suite/references/taptap-qualification/references/qualification-draft.md#保存非敏感材料)预览，向用户说明适用包体、接入情况及其余变更，只确认一次。确认后用相同输入保存。仅咨询时不写入，单独修改其他事实时不附加 AI 声明。
4. 重新查询 `get-assessment`，核对 `declared_app_features.has_ai_content`、`material_summary` 下的 `provide_aigc_service`、`aigc_package_types`、`proof_files` 及 `ai-declaration` 的 `has_saved_material`、`status` 和 `submit_blockers`。读回缺失或不符时，说明未确认的项并核对适用包体，不重复询问已明确的答复。
5. 声明为必需时，填写“未接入”仍需按[保存与跨端接续](taptap-suite/references/taptap-qualification/references/qualification-lifecycle.md#保存与跨端接续)办理 `ai-declaration` 的独立提审。


### 接入证明截图

- **保存草稿时可以缺图**。未接入无需截图。已接入但暂时缺图时，保留接入答复和适用包体，告知还缺哪些截图。仍接入且截图未变时省略两个证明字段，沿用已有证明。
- **提审前补齐截图**。每个接入的包体需一张带「AI 生成内容」标识的游戏内截图。H5、TapTap 小游戏和 TapTap 制造共用一组声明，只向用户收一次截图，按实际涉及的 `h5`、`mini_app`、`spark` 分别填写文件引用。APK 和 Windows 各自办理。
- **草稿和提审都要核对附件**。截图限 JPG、JPEG 或 PNG，每张不超过 10 MB（10 × 1024 × 1024 字节）。仅有地址时不猜文件属性。私密截图请开发者在后台上传，不能放入公开素材库。

例如，开发者确认 H5 无需联网、无内购、未接入生成式 AI 服务，且没有已有截图需要删除。以下请求一次保存判断依据和明确的未接入声明。读回两个答复均为 `false` 且 `has_saved_material=true` 后，才报告已保存未接入声明。

```json
{
  "expected_snapshot": "<刚读取的 snapshot>",
  "app_features": {
    "is_internet_required": false,
    "has_in_app_purchase": false,
    "has_ai_content": false
  },
  "qualification": {
    "qualification_type": "ai-declaration",
    "aigc_qualification": {
      "provide_aigc_service": false,
      "package_types": [],
      "proof_files": []
    }
  }
}
```

若当前接口仍要求未接入时填写适用包体，使用已核实的适用范围（如 `["h5"]`）和 `provide_aigc_service:false`，无截图时省略证明字段。已尝试保存的先回读，避免重复写入。需要改动请求时按新预览确认，保存后仍须核对 `has_saved_material` 和声明值。

以下示例为已接入生成式 AI 服务的 APK 添加一张证明截图。暂时缺图时省略 `proof_file` 即可保存草稿。

```json
{
  "expected_snapshot": "<刚读取的 snapshot>",
  "app_features": { "has_ai_content": true },
  "qualification": {
    "qualification_type": "ai-declaration",
    "aigc_qualification": {
      "provide_aigc_service": true,
      "proof_file": { "type": "img", "url": "<https-url>" },
      "package_types": ["apk"]
    }
  }
}
```

### 修改或清除证明

修改 AI 证明前，分别读取 `material_summary.aigc_package_types` 和 `material_summary.proof_files`。前者包括已接入但还没上传截图的包体，不能用截图列表推断。旧接口缺少范围时，沿用已明确的包体信息，无法核实则暂停覆盖。

- `proof_file` 会将同一张图用于 `package_types` 指定的所有包体。仅在整组都使用这张图时采用，避免缩小声明范围或覆盖别的包体。不能与 `proof_files` 同传。
- `proof_files` 完整替换截图列表，每项为 `{ "package_type":"apk", "file":{"type":"img","url":"<https-url>"} }`。每种包体只能出现一次。保留未改动包体各自的原图，包括共享声明中已有的不同截图。更换小游戏共用截图时，预览列出涉及的全部来源，将新图用于该组每种实际包体。APK 和 Windows 各自保留原图，除非用户也要求修改。
- 仅部分截图就绪时，传 `provide_aigc_service: true`、完整的 `package_types` 和范围内已有的全部截图。单传 `proof_files` 会按截图列表重设接入范围，漏掉待补图的包体。旧接口要求范围与列表一致时，先保存声明并保留原图。
- 保存后和提审前按包体核对实际回读。应用草稿和独立资质草稿的图片不一致时，尤其是一份已清空、另一份仍有旧图时，暂停覆盖和提审。核实本次将提交的图片，把需保留或撤下的图片列入同一次预览，不自动恢复旧图。
- 共享截图组已有不同图片时，先保留原图，提审前请用户确定共用哪一张。按完整范围预览替换影响，不自动挑选。
- 涉及删除已有截图时，在同一次保存预览中列出将删除的截图、受影响的包体和保留项。仅回答“未接入”不授权删除。未获同意时暂停涉及清除的变更，保留原声明和原图。
- 部分关闭时保留其余接入包体的适用范围和全部已保存证明。全部关闭且获准撤图时，`has_ai_content` 和 `provide_aigc_service` 均为 `false`，同时提交 `package_types:[]`、`proof_files:[]`。读回确认接入状态、证明和保存标记。若旧接口不支持、`has_saved_material=false` 或结果不符，保留未确认项，不自动重试或补造适用包体。

## 材料编辑规则

按 schema 构造材料输入。办理 H5、Spark 或 Tap 小游戏的独立隐私声明时，先按[隐私声明办理流程](taptap-suite/references/taptap-qualification/references/material-handoff-resume.md#隐私声明办理流程)确认是否处理个人信息，涉及个人信息的明细由用户在开发者后台填写。

数组字段在 schema 允许时用 `[]` 清空；省略或 `null` 不猜删除。其他可选标量或禁止清空字段在没有明确删除契约时转开发者后台，不以空字符串冒充删除。版号/软著文本与扫描件成对补齐，AI 服务证明、防沉迷条件项按服务端完整性校验。
