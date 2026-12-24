# TapTap CLI 插件:图集活动(image-gallery)

本手册对应 CLI 的 `image-gallery` 域和 `taptap-image-gallery` 官方 Skill。开始前先读 [shared execution](taptap-suite/references/shared-execution.md)(身份、JSON 输出外壳、错误处理和写门禁),命令行示例按 [taptap-suite](taptap-suite/MANUAL.md) 的映射表转成 `call_tool` 调用。

图集活动把同一主题的玩家投稿汇成图文帖合集。玩家可以按模板投稿，也可以为喜欢的作品投票。活动结束后，优秀作品可以通过榜单继续展示，适合做长期的社区专题。

主办方可用 CLI 设置话题和时间、创建或修改活动、配奖、提审、查进度和投稿。只问玩法或发奖规则时直接解释，不进入配置流程。

开始前读取[共享执行规范](taptap-suite/references/shared-execution.md)。沿用对话中的游戏、目标活动、素材及授权，只询问完成本次动作所缺的信息。能力和参数以当前 Catalog 的命令帮助与 schema 为准。

## 快速决策

| 用户意图 | 执行动作 | 对应指引 |
| --- | --- | --- |
| 图集活动管理是什么、玩家怎么玩 | 用一个征集例子说明玩家怎么参与、主办方可以用 CLI 做什么。只问概念时直接回答，无需登录 | [厂商指南](taptap-suite/references/taptap-image-gallery/references/image-gallery-guide.md) |
| 准备活动 | 按活动主题说明所需素材和奖品；话题省略开头的 `#`，活动开始后不可改 | [厂商指南](taptap-suite/references/taptap-image-gallery/references/image-gallery-guide.md) |
| 给玩家做一组图、图文投稿、逐张浏览的作品 | 参考游戏选主题，按实际张数写分镜，按阅读顺序预览并交付本地文件和图注 | [玩家投稿作品制作](taptap-suite/references/taptap-image-gallery/references/image-gallery-work-series.md) |
| 做活动页头图、按钮或奖品图 | 盘点已有主视觉和真实奖品图；针对缺项生成本地候选，提供逐张预览 | [图集素材生成与验收](taptap-suite/references/taptap-image-gallery/references/image-gallery-artwork.md) |
| 查活动收到哪些投稿、看帖子或分享作品 | 按活动分页查询，每篇列出标题、图片数和可点击的帖子链接 | [查看活动投稿](taptap-suite/references/taptap-image-gallery/references/image-gallery-runbook.md#查看活动投稿) |
| 看活动预览、取活动链接 | 读取目标活动，分别给出可点击的「预览活动」和「正式活动链接」，说明当前能看到什么 | [活动链接](taptap-suite/references/taptap-image-gallery/references/image-gallery-runbook.md#预览与活动链接) |
| 查指定活动、库存、审核结果或是否被隐藏 | 读取目标活动，按需查询奖品。分别说明审核进度、活动时间和后台隐藏状态 | [查询与审核](taptap-suite/references/taptap-image-gallery/references/image-gallery-runbook.md#查询与审核) |
| 上传素材、保存一场新活动 | 按实际用途上传已选文件，核对样式与时间，创建并回读同一活动草稿 | [创建草稿](taptap-suite/references/taptap-image-gallery/references/image-gallery-runbook.md#创建草稿) |
| 修改已有活动的标题、话题、时间或页面素材 | 读取原活动，核对可改项和变更前后内容。实际修改会回到待提交。保存后回读同一活动 | [修改活动](taptap-suite/references/taptap-image-gallery/references/image-gallery-runbook.md#修改活动) |
| 实物与兑换码能否同发、如何分配名次 | 各奖项独立设置，可举例说明分档和叠加 | [奖品怎么发](taptap-suite/references/taptap-image-gallery/references/image-gallery-guide.md#奖品怎么发) |
| 新增奖品、补库存或导码 | 单独展示发奖方案，逐项列出起始名次、数量、预计覆盖范围和领奖截止时间。说明重叠或范围变化，等用户明确确认后再写入 | [确认发奖方案](taptap-suite/references/taptap-image-gallery/references/image-gallery-runbook.md#确认发奖方案) |
| 查导入结果 | 只查同一活动、奖品和文件的处理结果，无法核实时说明结果未知，不重传 | [配置与回读](taptap-suite/references/taptap-image-gallery/references/image-gallery-runbook.md#配置与回读) |
| 提交或撤回审核 | 读取当前活动，提审前检查准备度；执行用户指定动作后再读同一活动 | [查询与审核](taptap-suite/references/taptap-image-gallery/references/image-gallery-runbook.md#查询与审核) |

## 常用调用

```text
list_tools(category:"image-gallery")
call_tool(name:"image-gallery list-activities", args:{developer_id:"<developerId>", app_id:"<appId>"})
call_tool(name:"image-gallery get-activity", args:{developer_id:"<developerId>", app_id:"<appId>", data:{activity_id:<activityId>}})
call_tool(name:"image-gallery list-submissions", args:{developer_id:"<developerId>", app_id:"<appId>", data:{activity_id:<activityId>, page:1, page_size:10}})
call_tool(name:"image-gallery list-prizes", args:{developer_id:"<developerId>", app_id:"<appId>", data:{activity_id:<activityId>}})
call_tool(name:"image-gallery check-readiness", args:{developer_id:"<developerId>", app_id:"<appId>", data:{activity_id:<activityId>}})
call_tool(name:"image-gallery create-activity", args:{developer_id:"<developerId>", app_id:"<appId>", data:<album>, idempotency_key:"<createIntentKey>", dry_run:true})
call_tool(name:"image-gallery submit-review", args:{developer_id:"<developerId>", app_id:"<appId>", data:{activity_id:<activityId>}, idempotency_key:"<reviewIntentKey>", dry_run:true})
```

具体 JSON 字段、素材槽位、奖品与库存参数见 references 中的命令示例，执行前按 taptap-suite 映射表转成 `call_tool`。

保存活动、上传素材或提审的授权不能代替发奖方案确认。只要求设计、上传、保存或检查时，在对应阶段交付结果。用户要求等确认时，展示实际方案后等候。已确认的同一方案无需重复询问。

回复写明具体活动、已完成的动作和仍缺的条件。新建或修改活动后、查询指定活动详情或回读审核结果时，随结果附上[预览与活动链接](taptap-suite/references/taptap-image-gallery/references/image-gallery-runbook.md#预览与活动链接)。多步操作部分失败时，首句说明哪一步失败以及已办成什么。涉及兑换码时按[奖品与库存](taptap-suite/references/taptap-image-gallery/references/image-gallery-runbook.md#奖品与库存)说明本批结果。用户要求隐藏或取消隐藏投稿、关联单品库或导出实物名单时，说明 CLI 暂不支持对应操作。
