# TapTap CLI 插件:数据表现(dashboard-stats)

dashboard-stats 覆盖中国区 TapTap 商店公开榜单名次,以及下载、PV、曝光、转化、预约、订单、评分、关注、收藏等后台指标和论坛数据。核心风险不是写入,而是指标口径混用、时间范围不清、游戏形态不匹配。开始前先读 [shared execution](taptap-suite/references/shared-execution.md)(身份、JSON 输出外壳、错误处理)。命令行示例按 [taptap-suite](taptap-suite/MANUAL.md) 的映射表转成 call_tool 调用。

**CRITICAL — 不要把不同游戏形态套同一套口径。指标口径、时间范围或形态不匹配会把数据解释成错误的业务结论;不同形态、平台或渠道分别查询后再汇总。**

## 快速决策

| 用户意图 | 处理 |
| --- | --- |
| 查看一款游戏在所选平台有哪些可选榜单 | 登录后用 `rank list-boards` 传游戏 ID 或名称,按平台展示榜名和查询值。返回预约榜结果时直接展示。 |
| 游戏现在排第几、商店热门、独家、热玩或分类榜、采集排名日报 | 使用 `rank app`,按[公开排名查询流程与榜名对照](taptap-suite/references/taptap-dashboard-stats/references/public-store-rank.md)选择游戏、平台和榜单,用用户的语言直接给出各榜结果 |
| 下载量、PV、曝光、转化、预约、订单、评分、关注、收藏 | 用本手册查询指标 |
| 论坛访问量、活跃、内容发布/删除/移动、区间回复新增、关注与内容总数 | 用 `get-forum-stats`,见 [forum stats](taptap-suite/references/taptap-dashboard-stats/references/forum-stats-cheatsheet.md) |
| 不确定 metric key | 先查 `call_tool(name:"schema", args:{_positional:["dashboard-stats","get"]})` 或 [metrics cheatsheet](taptap-suite/references/taptap-dashboard-stats/references/dashboard-metrics-cheatsheet.md),不要猜 |
| 查询某个推荐位 / 展示位转化 | 先 `get-dashboard-position-options` 取合法 value,再查 `metric:"position"` |
| 用户没给时间范围 | 追问;若上下文有"昨天/上周/最近 7 天",转成具体日期 |
| 用户问"表现怎么样" | 先按游戏形态选核心指标,再补趋势/异常 |
| 对比两个时间段/平台/渠道 | 分别查询后汇总差异,不混用口径 |
| 无数据或指标不适用 | 解释可能原因:时间范围、形态不适用、权限、统计延迟 |
| 评价正文、论坛帖子正文 | 转 `taptap-player-feedback` / `taptap-community-management` 手册;跨社区舆情检索不在 CLI 覆盖范围 |
| 商店/评价/社区总览、商店快照 | `get-store-overview` / `get-review-overview` / `get-community-overview` / `get-store-snapshot`;口径见 [overviews](taptap-suite/references/taptap-dashboard-stats/references/instant-game-overviews.md) |
| 榜单参与人数 | 当前协议没有该指标;说明未开放,不从配置或样本推算 |

## 常用调用

```text
# 查看 operation schema
call_tool(name:"schema", args:{_positional:["dashboard-stats","get"]})

# 公开榜单:先看可选榜,再查名次
call_tool(name:"rank list-boards", args:{app_id:"<appId>", os:"android"})
call_tool(name:"rank app", args:{app_id:"<appId>", os:"android", board:"hot"})

# 推荐位 / 展示位合法取值
call_tool(name:"dashboard-stats get-dashboard-position-options", args:{
  app_id:"<appId>", dev_id:"<developerId>"})

# 指标查询
call_tool(name:"dashboard-stats get", args:{
  app_id:"<appId>", dev_id:"<developerId>",
  data:{metric:"<metricKey>", start_date:"YYYY-MM-DD", end_date:"YYYY-MM-DD"}})

# 论坛数据查询(指标维度走 data.type,与 metric 不同)
call_tool(name:"dashboard-stats get-forum-stats", args:{
  app_id:"<appId>", developer_id:"<developerId>",
  data:{type:["forum_pv","forum_uv"], start_date:"YYYY-MM-DD", end_date:"YYYY-MM-DD"}})
```

## 执行规则

- 查询后台指标缺 `developerId` / `appId` 时转 `taptap-identity` 手册,不要猜 ID;公开榜单按榜单手册允许用 App ID 或游戏名。
- 先确认业务问题,再从 [metrics cheatsheet](taptap-suite/references/taptap-dashboard-stats/references/dashboard-metrics-cheatsheet.md) 和 `call_tool(name:"schema", args:{_positional:[...]})` 选择 metric 与维度。
- `metric:"position"` 查询整体拆分时可不传 `position`;用户指定单个推荐位时必须先用 `get-dashboard-position-options` 取本 scope 的合法 value,不能猜 `home_top` 等 key。
- 自然语言日期转成具体 `YYYY-MM-DD`;回复写清时间范围。用户没有给范围且上下文也无相对日期时先追问。
- 预约游戏优先看预约、预约转化、曝光到预约。
- APK 可下载游戏优先看下载、商店页 PV、下载转化。Windows / PC 当前没有稳定的专属下载或转化指标;用户询问 Windows 下载、PC 转化或独立承接时明确说明"目前暂无 Windows 相关数据",不得用 `download`、`mini_device` 或 `cloud_start` 替代。
- 买断/付费游戏看订单、收入、支付转化时必须说明统计口径。
- 评价相关指标只覆盖数据表现页可查的评分/评价统计,不等于评价正文检索;要评价正文转 `taptap-player-feedback` 手册。
- 社区关注、收藏等是聚合指标,不等于帖子内容分析。
- 论坛数据指标用 `get-forum-stats`,口径与无数据判读见 [forum stats](taptap-suite/references/taptap-dashboard-stats/references/forum-stats-cheatsheet.md)。
- 查询后先给口径、时间范围、汇总值、趋势和异常解释。
- 常规 metric 的 `total` 是汇总对象,不是数字;优先读取 `overview.list`,趋势字段按 `key_map` 解读。
- `version` 是否生效以当前接口结果为准;CLI 不在本地忽略或改写 metadata 已声明的字段。
- 不默认输出原始 JSON、内部字段名、枚举或 schema;用户明确要求 debug/JSON/schema 时例外。
- 无数据时不要直接说"没有表现";先解释可能原因并给下一步查询建议。
- 所有统计查询都是只读;任何修改资料、创建活动、提交审核、发版需求转对应业务手册。

## References

| Reference | 什么时候读 | 读取方式 |
| --- | --- | --- |
| metrics cheatsheet | 选择 metric、platform、position、review_type 等取值时 | `ghost_manual({ghost_id:"taptap-cli", path:"taptap-suite/references/taptap-dashboard-stats/references/dashboard-metrics-cheatsheet.md"})` |
| forum stats | 查论坛数据指标(访问量、活跃、内容发布/回复、关注与内容总数)时 | `ghost_manual({ghost_id:"taptap-cli", path:"taptap-suite/references/taptap-dashboard-stats/references/forum-stats-cheatsheet.md"})` |
| public store rank | 查中国区商店公开榜单、名次和榜名对照时 | `ghost_manual({ghost_id:"taptap-cli", path:"taptap-suite/references/taptap-dashboard-stats/references/public-store-rank.md"})` |
| instant overviews | 查商店/评价/社区总览或商店快照时 | `ghost_manual({ghost_id:"taptap-cli", path:"taptap-suite/references/taptap-dashboard-stats/references/instant-game-overviews.md"})` |

## 不在本手册范围

- 评价正文、单条评价的配图、作者与回复:转 `taptap-player-feedback` 手册。
- 论坛访问量、活跃、内容发布/删除/移动、回复数等论坛数据由本手册的 `get-forum-stats` 覆盖,不是帖子正文检索。
- 论坛帖子正文、一级回复和子回复:转 `taptap-community-management` 手册;跨社区舆情检索不在当前 CLI 范围。
- 修改资料、创建活动、提交审核、发版等写操作转对应业务手册。
