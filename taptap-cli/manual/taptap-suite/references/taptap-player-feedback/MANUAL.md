# TapTap CLI 插件:玩家评价(player-feedback)

`list-player-reviews` 只读;点赞与官方回复需明确授权,按 [review actions](taptap-suite/references/taptap-player-feedback/references/review-actions.md) 执行。投诉评价按 [评价投诉指引](taptap-suite/references/taptap-player-feedback/references/review-complaints.md) 执行:先展示逐条候选清单,一次确认最多 100 条,按理由自动分组,每批最多 50 条。执行前以当前环境的实际命令目录为准:没有 `like-review` / `reply-review` 等命令时按未开放处理,不伪造写入。开始前先读 [shared execution](taptap-suite/references/shared-execution.md)(身份、JSON 输出外壳、错误处理、确认门禁)。命令行示例按 [taptap-suite](taptap-suite/MANUAL.md) 的映射表转成 call_tool 调用。

**CRITICAL — 深分页硬上限:`page × page_size` 必须 ≤ 10000，超限前按时间或评分拆分查询。**

**CRITICAL — `score=positive` 不等同"好评 4-5 星"。接口对 `positive` 按上游实际行为过滤 `score >= 3`,与开发者中心的"好评"标签和统计口径都不一致。用户说"好评"时必须先对齐口径;要 4-5 星就分别传 `"4"` 和 `"5"`。**

**CRITICAL — 不传 `start_date` 时只返回近 1 个月内更新过的评价。用户要"全部评价"时必须显式传 `0`,并说明这是按最后编辑时间全量扫描。**

## 快速决策

| 用户意图 | 首选调用 / 流程 |
| --- | --- |
| 看最近的玩家评价 | `call_tool(name:"player-feedback list-player-reviews", args:{dev_id, app_id, data:{page:1, page_size:20}})`;`order` 默认 `update` |
| 看差评 / 负面评价 | `data:{score:"negative", page:1, page_size:20}` |
| 看 4-5 星评价 | 分别传 `data:{score:"4"}` 和 `data:{score:"5"}`;不要用 `positive`,见 CRITICAL |
| 按关键字找评价正文 | `data` 加 `keyword`;说明只匹配正文,不匹配作者昵称 |
| 看还没互动过的评价 | `data` 加 `examined:false` |
| 看已互动过的评价 | `data` 加 `examined:true` |
| 按热度 / 游戏时长排序 | `data:{order:"hot"}` / `data:{order:"spent"}` |
| 看某条评价的回复 | 响应里的 `comments[]`;总数看 `comment_total` |
| 判断官方有没有回复 | 看 `has_official_comment`,再看 `comments[].is_official` |
| 要"全部评价"或跨月数据 | 显式传 `data:{start_date:0}`,并先读 [queries](taptap-suite/references/taptap-player-feedback/references/player-feedback-queries.md) 确认分页切分 |
| 要评分趋势、好评率、评分分布 | 转 `taptap-dashboard-stats` 手册,优先用 `get-review-overview` |
| 筛选候选、带图投诉 | 按 [投诉指引](taptap-suite/references/taptap-player-feedback/references/review-complaints.md) 用 `+complain-reviews` 的 `dry_run:true` 展示清单和分批，明确确认整单后才上传和提交 |
| 查询投诉进度、处理部分失败 | 按[提交后回查](taptap-suite/references/taptap-player-feedback/references/review-complaints.md#提交后回查)核对原评价，结果不明时勿重发 |
| 评价流、点赞、官方回复 | [review actions](taptap-suite/references/taptap-player-feedback/references/review-actions.md) |

## 常用调用

分页控制用 `page` / `page_size`，也可以写进 `data`;`page_all` 默认最多 10 页，`meta.pagination.truncated=true` 时按下方上限续查或调高 `page_limit`。

```text
# 查看 operation schema
call_tool(name:"schema", args:{_positional:["player-feedback","list-player-reviews"]})

# 最近 20 条评价(默认 order=update,时间窗为近 1 个月)
call_tool(name:"player-feedback list-player-reviews", args:{
  dev_id:"<developerId>", app_id:"<appId>",
  data:{page:1, page_size:20}})

# 差评
call_tool(name:"player-feedback list-player-reviews", args:{
  dev_id:"<developerId>", app_id:"<appId>",
  data:{score:"negative", page:1, page_size:20}})

# 关键字 + 只看未互动
call_tool(name:"player-feedback list-player-reviews", args:{
  dev_id:"<developerId>", app_id:"<appId>",
  data:{keyword:"卡顿", examined:false, page:1, page_size:20}})

# 跨全部时间(start_date=0 表示不限起始时间)
call_tool(name:"player-feedback list-player-reviews", args:{
  dev_id:"<developerId>", app_id:"<appId>",
  data:{start_date:0, page:1, page_size:100}})

# 评价流(独立接口,使用 cursor)
call_tool(name:"player-feedback list-review-feed", args:{
  dev_id:"<developerId>", app_id:"<appId>",
  data:{sort:"new", limit:10, is_collapsed:false, filter_platform:"mobile"}})

# 投诉：先查可选理由与候选原文；再按整单预览，确认后才执行
call_tool(name:"player-feedback list-complaint-reasons", args:{developer_id:"<developerId>", app_id:"<appId>"})
call_tool(name:"player-feedback get-complaint-candidates", args:{developer_id:"<developerId>", app_id:"<appId>", data:{review_ids:"<id1>,<id2>"}})
call_tool(name:"player-feedback +complain-reviews", args:{developer_id:"<developerId>", app_id:"<appId>", data:"@plan.json", idempotency_key:"<key>", dry_run:true})
```

## 分页硬上限

`page × page_size` 必须 ≤ 10000。越界返回 400，应缩小范围再查。

| `page_size` | 允许的最大 `page` | 单次最多可取 |
| --- | --- | --- |
| 20(默认) | 500 | 10000 |
| 50 | 200 | 10000 |
| 100 | 100 | 10000 |

- 需要 >10000 条时**不要继续翻页**:先按 `start_date` / `end_date` 切成多个时间窗,或按评分逐档查,再分别汇总。
- 时间窗切分、越界处理和响应字段解释见 [queries](taptap-suite/references/taptap-player-feedback/references/player-feedback-queries.md)。

## 执行规则

- 缺 `developerId` / `appId` 时转 `taptap-identity` 手册。
- 泛问"评价"时先确认三件事:**时间范围**、**是否只看差评**、**是否需要正文关键字**。不要默认近 1 个月就是全部。
- `list-player-reviews` 是 APP scope 只读接口,权限为 observer 或评价管理权限;缺权限时按共享错误契约解释,不要改用其它接口绕过。
- `list-player-reviews` 的 `data` 只写以下筛选字段:`score` / `examined` / `keyword` / `start_date` / `end_date` / `order` / `page` / `page_size`。`app_id` / `dev_id` 用 scope 参数,不要重复写进 `data`。
- `score` 与 `order` 是枚举:非法值返回 400(不再静默降级)。`order` 只接受 `update` / `hot` / `spent`;`score` 只接受 `positive` / `negative` / `"1"`–`"5"`。
- 单页返回条数可能少于 `page_size`:服务端已剔除被删除的评价,这不是缺页,不要因此自动补翻。
- 遇到越界错误，缩小时间窗后从第一页查询。
- `author` 可能为 `null`(评价者资料不可见)。此时不要编造昵称,也不要回退到 `user_id` 展示给用户。
- `comments` 只是该评价下的前若干条回复,总数以 `comment_total` 为准。
- 原管理列表只读;点赞和回复只走独立接口,回复必须有用户授权。

## 输出规则

- 面向用户优先讲:评分、正文要点、评价时间、是否已互动、官方是否回复、回复条数。
- 常规查询默认用评分、时间和正文摘要指代评价。仅在投诉清单或排查时展示评价 ID,用户 ID 和回复 ID 按需提供。
- `played_tips` 与 `device` 是展示文案,不是精确统计;不要拿来算平均值或做分群结论。
- 必须区分"本次返回的条数"和"`total`"。当查询越界时说明未覆盖的范围，并缩小时间窗重新查询。
- 玩家配图给 URL，不描述未查看的图片。投诉用本地截图或本账号为同一游戏上传的私有证据图。展示本地路径和适用范围，不展示私有地址、凭据、原始请求或回执。
- 投诉清单附原文链接，只展示投诉理由名称，理由编号仅供内部使用。

## References

| Reference | 什么时候读 | 读取方式 |
| --- | --- | --- |
| [评价投诉指引](taptap-suite/references/taptap-player-feedback/references/review-complaints.md) | 筛选候选、自动分组、确认与提交、核对部分失败的批次和审核状态时 | `ghost_manual({ghost_id:"taptap-cli", path:"taptap-suite/references/taptap-player-feedback/references/review-complaints.md"})` |
| player feedback queries | 需要切分时间窗、处理分页越界、解释 `total` 与评分口径,或核对响应字段含义时 | `ghost_manual({ghost_id:"taptap-cli", path:"taptap-suite/references/taptap-player-feedback/references/player-feedback-queries.md"})` |
| review actions | 评价流、点赞或官方回复前 | `ghost_manual({ghost_id:"taptap-cli", path:"taptap-suite/references/taptap-player-feedback/references/review-actions.md"})` |

## 不在本手册范围

- 评分/评价统计、好评率、评分分布与趋势:转 `taptap-dashboard-stats` 手册。
- 评价删除与平台审核裁决由平台处理。厂商发起投诉按上方指引。
- 资料提审、撤审、发布:转 `taptap-app-edit` 手册。
- 测试计划资格、激活码:转 `taptap-test-plan` 手册。
- 社区帖子、动态和评论区的非评价内容:转 `taptap-community-management` 手册。
