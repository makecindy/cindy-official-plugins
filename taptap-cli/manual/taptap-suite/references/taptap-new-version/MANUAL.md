# TapTap CLI 插件:新版本运营(new-version)

本手册对应 CLI 的 `new-version` 域和 `taptap-new-version` 官方 Skill。开始前先读 [shared execution](taptap-suite/references/shared-execution.md)(身份、JSON 输出外壳、错误处理和写门禁),同一会话已读且未变化时直接沿用;命令行示例按 [taptap-suite](taptap-suite/MANUAL.md) 的映射表转成 `call_tool` 调用。

版本运营页介绍玩法、角色、福利和预计上线日期，吸引玩家预约。基础审核通过且运营页上架后，游戏详情页可展示预约卡片。版本上线后，TapTap 可提醒预约玩家回来体验。

**前置条件：开始前完整读取 [共享执行规范](taptap-suite/references/shared-execution.md)，同一会话已读且未变化时直接沿用。** 身份、权限、写入授权与幂等遵循共享规范。业务操作按下方快速决策选择流程，参数有疑问时用当前命令的 `--help` 或 `schema` 核实。

## 玩法介绍与用户指引

展示位置、材料和写法见[填写指南](taptap-suite/references/taptap-new-version/references/new-version-guide.md)。问[预约礼包码是什么](taptap-suite/references/taptap-new-version/references/gift-runbook.md#玩家怎样获得预约礼包)时举例说明。纯咨询无需定位游戏或收集素材。查具体版本是否展示，按[版本概览](taptap-suite/references/taptap-new-version/references/new-version-runbook.md#版本概览)核对展示、审核和排期。

问[配置建议](taptap-suite/references/taptap-new-version/references/new-version-guide.md#建议补充的内容)时，优先推荐适用且确认未配的预约礼包。用户已跳过就不再推荐。即使同时回答其他问题，首次推荐也要说明奖励如何吸引玩家预约、上线后回来体验。

## 交互提问方式

沿用已知的游戏、版本和本次授权。用户说“发新版”且上下文仍无法区分目标时，先问“这次要让玩家预约版本更新，还是要发布新的游戏安装包？”查询已有版本直接定位记录，仅在多个活动都符合时请用户选择。需要补充配置时，按阶段合并提问。[共享提问规则](taptap-suite/references/shared-execution.md#交互提问方式) · [草稿提问示例](taptap-suite/references/taptap-new-version/references/new-version-runbook.md#信息确认与分步提问)

## 新建与编辑分流

- **只准备方案**：先让用户选文案，再整理已选方案、待定排期和素材缺口。
- **新建运营页**：用户明确要为这次更新另建运营页时，先整理本次方案与已有素材，再创建并回读。只要求创建空活动时，按[面向用户的回复](#面向用户的回复)报告结果，到此结束。创建成功后保存失败，保留这个活动继续处理。
- **编辑已有活动**：先查该活动的最近审核记录。有待审申请时保留当前草稿，等审核结束，或经用户单独授权撤审并回读后再编辑。确认可继续时读取草稿，只补问本次变更。新增玩法时可追加模块。调整单个模块的名称、公告或排期，以及修改某个重点的标题或正文时，用局部编辑保留已有素材。草稿未返回时，先核实来源，只有用户明确要从活动内容起草才切换来源。[编辑已有内容](taptap-suite/references/taptap-new-version/references/new-version-runbook.md#编辑已有内容)
- **专项礼包**：先区分新建、更换或给已有礼包加码。让用户提供本次相关的奖励或文件。普通文案编辑沿用已有礼包；待审时暂停改草稿和挂码，现有礼包仍可补码。[专项礼包](taptap-suite/references/taptap-new-version/references/gift-runbook.md)

## 配置前的信息收集

CLI 默认编辑简体中文条目，标题和正文可用英文或中英混排，无需询问语言。已有外语条目只读，保存时保留，提审时随整页提交。

目标未定先查游戏版本，让用户从已上线版本、草稿版本或其他版本中选。目标已定直接拟名，建议用对外版本号加版本名，省去游戏名和首尾装饰标点。卖点用一句话突出核心更新。拟文案时用宿主选择控件给 2–3 个候选和推荐理由，无控件用编号选项。每轮只问一项，沿用定稿和明确委托，按授权预览、保存。[基础信息提问示例](taptap-suite/references/taptap-new-version/references/new-version-runbook.md#信息确认与分步提问)

针对具体版本问“[标签怎么选](taptap-suite/references/taptap-new-version/references/new-version-runbook.md#选择版本标签)”时先查草稿。列全 `list-tags` 返回的中文选项，标出已选，单列推荐和理由。

首次整理及补填后，按[尚未填写的必填项](taptap-suite/references/taptap-new-version/references/new-version-guide.md#尚未填写的必填项)主动列全缺项，注明怎么补。必填信息填齐，当轮主动列出[建议补充的内容](taptap-suite/references/taptap-new-version/references/new-version-guide.md#建议补充的内容)。生成推广图和品牌专区图前说明用字限制并写入提示词。[上传运营素材](taptap-suite/references/taptap-new-version/references/new-version-runbook.md#上传运营素材)用本域的 `new-version upload-image` 和 `new-version +upload-video`，保存后回读。

分别确认预约页展示时间和更新预计上线时间。用户只给了更新日期时，按授权保存已确认的草稿内容，保留已有展示设置。首次提审前，核对用户是否已选过审即展示或定时展示；尚未选择就说明两种安排，等用户选定后再提交。

## 配置执行顺序

**新建或核对已有活动 → 选定本次变更 → 预览草稿 → 保存并回读草稿 → 按提审授权检查准备度、提交并回读审核记录。** 请求仅覆盖保存时，回读草稿后就交付。只要求提交已有草稿时，直接核对已保存内容和待审状态，无须重新创建或再保存一次。上架、定时展示和标记版本上线分别按用户要求办理。

## 快速决策

| 想做什么 | 使用能力 | 执行前读取 |
| --- | --- | --- |
| 了解预约页、准备材料或参考案例 | 按问题解释，按更新内容整理方案 | [填写指南与常见问题](taptap-suite/references/taptap-new-version/references/new-version-guide.md) |
| 查某个版本或版本概览 | 厂商和游戏已知时直接带上两者的编号查询，无需全账号总览。按名称用 `new-version list-new-versions` 定位，`new-version get` 查详情及后台是否选中，`new-version get-current` 核对前台展示 | [版本概览](taptap-suite/references/taptap-new-version/references/new-version-runbook.md#版本概览) |
| 新建或编辑草稿 | `new-version create`、`new-version get`、`new-version get-draft`、`new-version list-tags`、`new-version preview-draft`、`new-version save-draft` | [准备和编辑草稿](taptap-suite/references/taptap-new-version/references/new-version-runbook.md#准备内容与素材) |
| 检查、提审或撤审 | `new-version check-readiness`、`new-version submit-review`、`new-version withdraw-review` | [审核流程](taptap-suite/references/taptap-new-version/references/new-version-runbook.md#检查与提审) |
| 上下架、设置或取消展示排期、标记上线 | `new-version publish`、`new-version cancel-publication`、`new-version update-publish-time`、`new-version cancel-schedule`、`new-version publish-release` | [展示与上线](taptap-suite/references/taptap-new-version/references/new-version-runbook.md#展示与上线) |
| 准备专项礼包或给已有礼包补码 | `new-version get-gift`、`new-version save-gift-draft`、`new-version upload-gift-codes`、`new-version import-gift-codes` | [新建或更换礼包](taptap-suite/references/taptap-new-version/references/gift-runbook.md#新建或更换礼包) · [给现有礼包补码](taptap-suite/references/taptap-new-version/references/gift-runbook.md#给现有礼包补码) |

## 常用调用

```text
list_tools(category:"new-version")
call_tool(name:"new-version list-new-versions", args:{developer_id:"<developerId>", app_id:"<appId>", data:{page_size:20}, page_all:true, page_limit:1000})
call_tool(name:"new-version get", args:{developer_id:"<developerId>", app_id:"<appId>", data:{id:<activity-number>}})
call_tool(name:"new-version preview-draft", args:{developer_id:"<developerId>", app_id:"<appId>", data:{id:<activity-number>, base_source:"draft", contents:[{title:"<version-title>"}]}})
call_tool(name:"new-version save-draft", args:{developer_id:"<developerId>", app_id:"<appId>", data:{id:<activity-number>, base_source:"draft", contents:[{title:"<version-title>"}]}, idempotency_key:"<edit-intent-key>", dry_run:true})
call_tool(name:"new-version check-readiness", args:{developer_id:"<developerId>", app_id:"<appId>", data:{id:<activity-number>}})
call_tool(name:"new-version submit-review", args:{developer_id:"<developerId>", app_id:"<appId>", data:{id:<activity-number>}, idempotency_key:"<review-intent-key>", dry_run:true})
```

具体 JSON 字段、局部编辑结构和排期/礼包参数见 references 中的命令示例，执行前按 taptap-suite 映射表转成 `call_tool`。

## 执行规则

- `--dry-run` 用来核对将要发送的请求；要看合并后的候选内容，实际调用 `preview-draft`。提审前对已保存的草稿调用 `check-readiness`。有阻塞项时说明具体缺口，修正并回读后再检查。
- 写前核对目标、变更和影响；同名活动仍有歧义时，先按[活动定位](taptap-suite/references/taptap-new-version/references/new-version-runbook.md#定位活动与核对状态)请用户选定。已有授权且内容未变时以同一意图键执行。提审返回结果未知或限流时，先回读同一活动和最新审核记录。仍无法核实就报告待确认，保留原键。[提审恢复条件](taptap-suite/references/taptap-new-version/references/new-version-runbook.md#检查与提审)
- 撤审影响该活动全部待审申请；下架会清除展示排期，并使该页面失去预约数据；标记上线可能触发预约提醒。执行前核对本次授权是否覆盖对应影响。用户仅授权撤回指定一单时，说明该操作会撤回该活动全部待审申请，范围尚未确认就保留待审申请。
- 命令帮助列出 CLI 支持的功能。办理具体游戏的业务时，以当前账号和游戏的服务端权限结果为准。若提示该游戏没有运营入口，向用户说明本次操作受限，到此结束。
- 开发者想检查草稿效果时，用活动详情的 `page_url` 提供后台编辑页，并标明需要开发者登录。用户想分享给玩家时，核实目标版本的正式分享页后再给链接。后台编辑入口和预览能力分开判断。仅查到后台链接时，说明尚未取得可分享的玩家链接。新版开发者中心的入口位于「数据 & 表现 → 新版本运营」。[人工页面交接](taptap-suite/references/shared-execution.md#人工页面交接和链接输出)

## 面向用户的回复

遵循共享规范的[面向用户的用语](taptap-suite/references/shared-execution.md#面向用户的用语)。活动、审核单、礼包、导入记录及厂商和游戏的编号仅供内部核对。回执和列表用版本名，并按[状态映射](taptap-suite/references/taptap-new-version/references/new-version-runbook.md#定位活动与核对状态)用用户的语言解释办理进度。正文、表格、括号和总结均省略编号、状态原值和接口名。

草稿来源、请求字段和报错原文仅在用户问调试细节时解释。拟稿标明待核实的玩法和福利、占位图用途及玩家可见时机。

空活动和草稿按[草稿回复示例](taptap-suite/references/taptap-new-version/references/new-version-runbook.md#草稿回复示例)报告已确认的进度。统计区分零值和缺项。概览分别报告后台是否选中该版本和平台当前可见版本。只有实际核对过正式玩家页，才附上分享链接并说明该入口看到的内容。

- 用户查询多条活动时，按版本名称列出活动进度、最近一次审核结果和当前展示情况，例如“春季更新已提审，审核已通过，目前展示位上是其他版本”。同名或未命名活动优先用已核实的创建时间或更新内容区分。
- 保存回读后、询问是否提审前，主动说明实际阻塞和待核实内容，选填清单仅更新变动项。局部编辑只说本次变更及影响。[材料是否影响提审](taptap-suite/references/taptap-new-version/references/new-version-guide.md#常见问题)
- 提审回执只说本次活动，按回读结果表述，例如“春季更新已提交审核，目前审核中。”已核实上架且平台当前可见版本与目标匹配时，可答“春季更新已通过审核，运营页已上架，目前正在展示。”仅准备就绪或结果未知时，据实说明。
- 排期回复包含日期、时刻和时区。补码受理后可答“本次文件共 200 个码，导入请求已受理，实际入库数量待核实”。按目标礼包回读成功数和失败数，说明能否对应本次文件。示例数据均以实际核对为准。

## 不在本手册范围

本地游戏包体上传走 `taptap-materials`，包体状态与自测走 `taptap-package-management`，游戏资料版本提审走 `taptap-app-edit`；用户说“把详情页的新版本下掉”且对象不清楚时，先问“要下架整个版本预约页，还是只撤下活动与公告里的那条展示？”调整活动与公告位走 `taptap-whats-new`；给关注玩家另发通知走 `taptap-official-message-push`。仅在用户要求串联时进入对应流程。
