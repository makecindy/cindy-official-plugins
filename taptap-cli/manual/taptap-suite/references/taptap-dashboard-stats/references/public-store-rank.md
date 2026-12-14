# 中国区商店公开排名

登录后，用 `taptap-cli rank list-boards --app-id <appId> --os android --os ios` 查看这款游戏在两个平台的可选榜单。只查一端时仅传该端的 `--os`。只有游戏名时用 `--app "<gameName>"`；缺少平台时按下方流程询问。

查一款游戏的名次时，使用 `rank app` 查询中国区 TapTap 商店公开排名。普通 TapTap 账号登录即可。把用户已经说清的游戏、平台和榜单一次传入，只追问缺少的信息。

1. **确定游戏。** 已有公开 App ID 时用 `--app-id` 继续，其他厂商的公开游戏也可以查。只有名称时传 `--app "<gameName>"`，并带上已经给出的平台和榜单。
   - **选厂商。** 当前账号只有一家可访问厂商时自动继续。有多家时，`choose_developer` 会返回 `developers`。展示厂商名和 ID。名称为空时显示「厂商 ID {developer_id}」，保留该选项。让用户选一家，再用原命令加 `--dev-id <developerId>`。这一步只列厂商。
   - **选游戏。** 在选定厂商内按名称搜索当前账号有权查看的游戏。全部匹配中只有一款时自动继续。收到 `choose_game` 时展示本页候选的名称和 App ID，让用户选游戏或补充更准确的名称。想看下一页时，沿用厂商、关键词和原查询条件，将 `candidate_page.next_page` 传给 `--page`。选定后用 `--app-id <appId>` 携带原平台和榜单继续。
   - **没有匹配。** 有厂商时说明「在这家厂商的可见游戏中没有找到《{游戏名}》。请提供它的 TapTap App ID，我可以继续查公开排名。」账号没有可访问厂商时直接请用户提供 App ID。读取失败时说明原因，可重试或改用 ID。
2. **查看提审状态。** `never_submitted` 表示已核实该游戏的完整提审记录，可回复「这款游戏还没有提交过审核。审核通过后，才有机会进入 TapTap 商店榜单。」这款游戏到此结束，同批其他游戏继续。无法读取提审记录时，直接沿用公开查询流程。
3. **确定平台。** 用户说了安卓、iOS 或双端，分别传 `--os android`、`--os ios`、`--os android --os ios`。收到 `choose_platform` 时问「想看 Android、iOS，还是两个平台都看？」用 `games[].app_id` 和此前已选的榜单继续。
4. **确定榜单。** 用户点名哪些榜，就按对应的平台和榜单查；明确说“全部”时传 `--all`。没有指定榜单时，所选平台已生效的分发类型为预约，服务端自动查该平台的预约榜；其余平台返回当次官网目录供用户选择。在 `choose_boards` 中，按平台展示 `platforms[].boards[].label`，保留其 `key` 供多选。结果中可能同时有另一平台或同批另一游戏的预约榜名次，保留这些结果，只追问仍待选榜的游戏和平台。若某平台的目录本次没有预约榜，请用户从返回的选项中选择。分发已关闭的游戏也可能出现在公开榜上。用户选定榜单后，以各榜返回的结果出报：有名次就报第几名，榜内未找到且分发已关闭时才提示该平台暂未开放。

查询字段 `--board` 使用官网目录中的 `key`，按每个平台当次返回的名称与标识配对。常见榜名如下。

| 官网榜名 | 查询值 | 官网榜名 | 查询值 |
|---|---|---|---|
| 热门榜 | `hot` | 预约榜 | `reserve` |
| 热玩榜 | `pop` | 新品榜 | `new` |
| 聚光灯榜 | `game_jam` | 热卖榜 | `sell` |
| 新版本榜 | `in_app_event_reserve` | 独家榜 | `exclusive` |
| 动作榜 | `action` | 策略榜 | `strategy` |
| 放置榜 | `idle` | 单机榜 | `single` |
| 休闲榜 | `casual` | 沙盒生存榜 | `sandbox_survival` |
| 模拟经营榜 | `management` | 解谜榜 | `unriddle` |
| 射击榜 | `shooter` | 多人对战榜 | `multiplayer` |
| 二次元榜 | `acgn` | 音乐节奏榜 | `music` |
| 剧情榜 | `scenario` | 武侠榜 | `swordsman` |
| 女性向榜 | `otome` | 独立游戏榜 | `independent` |
| Roguelike榜 | `roguelike` |  |  |

下面的名称和 ID 均为占位符。同端多榜可重复传 `--board`。双端共有的榜直接传标识；限定某端时传 `android:<key>` 或 `ios:<key>`。以下依次为按名称开始、选定厂商后继续、固定日报四项，以及安卓热门和独家加 iOS 热门三项。

```text
call_tool(name:"rank list-boards", args:{app:"<gameName>"})
call_tool(name:"rank list-boards", args:{app:"<gameName>", developer_id:"<developerId>"})
call_tool(name:"rank app", args:{app_id:["<appId>"], os:["android","ios"], board:["hot","management"]})
call_tool(name:"rank app", args:{app_id:["<appId>"], os:["android","ios"], board:["hot","android:exclusive"]})
```

插件会把 `app_id` / `os` / `board` 的数组展开成重复 flag;多款游戏可传 `app_id:["<id1>","<id2>"]`,单批最多 20 个。每个账号对每个排名接口每秒最多 2 次、每分钟最多 20 次,批量计一次。收到 429 时按 `Retry-After` 等待。

向用户直接给出每个游戏、平台和榜单的结果。单款游戏的标题可以写游戏名和共用的榜名，表格只列「平台、结果」；多榜时补上「榜单」列。把名次、榜外范围或无法给出名次的原因写在同一个结果里，省去单独的状态列。用户明确索要原始响应或调试信息时可展示接口状态码。记录 `observed_at` 作为实际采集时间，榜源提供更新时间时另有 `snapshot_time`。

| 接口状态码 | 写给用户的结果 |
| --- | --- |
| `ranked` | 第 {rank} 名（本次榜单共 {total} 项）。 |
| `not_ranked` | 本次榜单公布前 {total} 名，游戏未上榜。`total` 为 0 时写「该榜本次未公布任何名次」。 |
| `not_applicable` | 这款游戏暂未在该平台开放。 |
| `unavailable` | 本次未能获取该榜排名。保留同批成功结果，可单独重试这一项。 |
| `not_found` | 未找到这款游戏的公开资料，请核对 TapTap App ID。 |
| `never_submitted` | 这款游戏还没有提交过审核。审核通过后，才有机会进入 TapTap 商店榜单。 |

脚本遇到非零退出码时，先检查 stdout 是否仍有逐项结果，保留已取得的名次。

## 常见报错与纠正

- **`dev_id` / `page` 只配合 `app` 名称搜索。** 已经拿到 `app_id` 时不要再传这两个参数，否则会报 `invalid_argument`（提示里会明确说明可以改用哪种写法）。按名称搜索时才需要：`app:"<gameName>", developer_id:"<developerId>"`。
- **`rank list-boards` 和 `rank app` 都必须先指定游戏。** 传 `app_id`（可重复，最多 20 个）或 `app:"<gameName>"`；它们不会在无游戏参数时列出全部榜单。只想看一款游戏的全部榜时用 `app_id:["<appId>"], all:true`。
- **`app-id`/`dev-id` 报 unknown flag** 说明把快捷命令的参数用到了服务命令上。`store-rank` 服务操作只接受 `data` JSON（如 `data:{app_ids:"<appId>", os:["android"], board:"all"}`），日常查询请直接用 `rank app`。
- **退出码非零但有逐项结果** 说明是部分失败：逐行读 `status`，`unavailable`/`not_found` 只影响对应行，保留同批成功名次，只重试不可用的榜，不要整批重发。
