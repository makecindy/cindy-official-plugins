# 图集管理执行手册

使用当前游戏的 `--dev-id` 和 `--app-id`。按所选动作核对 schema，再从 CLI 的业务返回读取结果。示例中的 `<activityId>` 取自该游戏的活动列表或创建回执，`<prizeId>` 取自该活动的奖品列表。替换为实际数字后执行。

## 创建草稿

1. `create-activity` 只创建新活动。用户要改已有活动时走[修改活动](#修改活动)。用户只要方案或素材时按[厂商指南](taptap-suite/references/taptap-image-gallery/references/image-gallery-guide.md)和[素材指引](taptap-suite/references/taptap-image-gallery/references/image-gallery-artwork.md)交付。要创建时，展示目标游戏、名称、话题、起止时间和时区、选定样式、准确文案及逐张素材。默认和定制样式按各自用途准备。
2. `upload-image` 的 `purpose` 对应图集槽位，`image` 传当前工作目录内的本地文件。默认头图用 `DEFAULT_START_BANNER`，定制期间和结束头图用 `START_BANNER`、`END_BANNER`，投稿前、投稿后、评审和按钮背景依次用 `UN_SUBMITTED_BUTTON`、`SUBMITTED_BUTTON`、`REVIEW_BUTTON`、`BUTTON_BACKGROUND`。奖品图用 `PRIZE`。回执中的 `data.result.image` 是完整图片对象，含 `url` 和 `info`。原样绑定到对应活动字段或奖品，不手填图片地址及尺寸。
3. `create-activity` 提交 `title`、`hashtag`、Unix 秒的 `start_time` / `end_time`、`style`（`DEFAULT` / `CUSTOM`）及当前样式的图片和颜色。默认样式填写 `background_color` 和 `description`，其头图回执绑定到 `default_start_banner`。定制样式的六个图片字段取对应上传用途的小写形式，另填 `custom_background_color`、`custom_title_color`、`custom_text_color`、`custom_card_color`。按当前 schema 在本地构建配置并预览。确认执行时沿用同一份配置、同一意图的幂等键，将 `--dry-run` 换为 `--yes`。
4. 从创建回执读取 `activity_id`，使用 `get-activity` 按该 ID 回读标题、时间、话题、样式、素材与审核状态。向用户说明“已保存草稿，待提交审核”，附上[预览与活动链接](#预览与活动链接)并说明两者用途。遇到结果未知时，使用该操作支持的回执或原幂等键核实。已拿到 ID 就先回读它。只凭相同标题或列表第一条无法认领创建结果。

```bash
taptap-cli schema image-gallery create-activity
taptap-cli image-gallery upload-image --dev-id <developerId> --app-id <appId> --data '{"purpose":"DEFAULT_START_BANNER","image":"./album-cover.jpg"}' --idempotency-key <imageIntentKey> --dry-run
taptap-cli image-gallery create-activity --dev-id <developerId> --app-id <appId> --data @album.json --idempotency-key <createIntentKey> --dry-run
```

## 修改活动

1. 用 `get-activity` 定位原活动，读取当前配置、审核和运行状态。审核中须等审核结束，或在用户明确要求后撤回并回读。曾过审且正在进行的活动不可改话题或开始时间；结束后也不可改标题或结束时间。
2. `update-activity` 传原 `activity_id` 和本次要修改的字段。例如只改标题时，预览原名和新名，省略话题、时间、素材等其他字段。更换图片时使用对应用途的上传回执。原样式下可以单改一个槽位；切换样式时一次备齐新样式的所有必需字段，规格见[创建草稿](#创建草稿)。
3. 先说明实际修改后活动会回到待提交，再以同一活动、同一变更和同一幂等键从预览转入已获授权的保存。若回读已是目标值，直接报告当前配置与审核状态。修改后回读同一活动，核对变更项，附上[预览与活动链接](#预览与活动链接)。遇到结果未知也先回读，不另建活动。重新提审需要用户授权。

```bash
taptap-cli image-gallery update-activity --dev-id <developerId> --app-id <appId> --data '{"activity_id":<activityId>,"title":"春日穿搭征集"}' --idempotency-key <editIntentKey> --dry-run
```

## 预览与活动链接

新建或修改活动后、查询指定活动详情、回读审核结果或用户索取链接时，从该活动的 `get-activity` 回读结果取 `data.result.code`。核对活动与当前环境后，分别给出两个可点击的链接：

| 回复中的名称 | 地址 | 用途 |
| --- | --- | --- |
| 预览活动 | `{玩家站点}/act-album/{code}?preview=1` | 主办方用有预览权限的账号登录后核对当前配置 |
| 正式活动链接 | `{玩家站点}/act-album/{code}` | 玩家访问的地址，主办方可提前复制备用 |

首次过审前，给出正式活动链接时说明玩家打开可能还看不到活动内容，核对草稿请用预览。已过审但尚未开场时，页面可能显示“未开始”。曾过审又修改的活动，玩家可能仍看到上次过审的内容。按[查询与审核](#查询与审核)核对审核、活动时间和后台隐藏状态。要确认玩家实际看到的内容，用普通玩家身份打开不带预览参数的正式活动链接。

中国大陆正式环境的玩家站点为 `https://www.taptap.cn`，RND 测试使用 `https://www-beta.xdrnd.cn`，在回复中标明测试环境。使用本地网关时，按其实际连接的环境选站点。活动码缺失或环境无法确定时，说清缺哪一项，不能用数字活动 ID 或本地预览文件代替链接。

## 查看活动投稿

1. 使用目标游戏和活动的 `activity_id`。用户只给活动链接时，从 `/act-album/{code}` 取活动码，在对应环境、当前游戏的 `list-activities` 中逐页精确匹配 `code`，取该条记录的 `activity_id`。查完仍未匹配时，请用户核对游戏和链接。只给名称且有同名活动时，列出话题和活动时间，请用户选定。
2. 用 `list-submissions` 按从新到旧的顺序读取活动投稿，每页 1–20 篇，默认 20 篇。用户指定页码时直接查该页。主办方清单也可能包含在活动中被隐藏的帖子。
3. `total` 统计活动时段内匹配话题的候选帖子。已删除、详情不可读或属于其他论坛的帖子会被略过。需要查全时，即使本页不足或为空，只要 `page × page_size < total` 就继续查下一页。回复篇数时以实际读到的投稿为准。
4. 逐篇显示 `title`、`image_count` 和可点击的 `post_url`。没有标题的帖子显示“无标题投稿”，每篇保留自己的图片数和链接。即使多篇同名，也按各自的 `moment_id` 区分。直接使用返回的帖子链接，用户可从链接打开原帖。

```bash
taptap-cli image-gallery list-submissions --dev-id <developerId> --app-id <appId> --data '{"activity_id":<activityId>,"page":1,"page_size":10}'
```

## 奖品与库存

只咨询玩法时见[奖品怎么发](taptap-suite/references/taptap-image-gallery/references/image-gallery-guide.md#奖品怎么发)。查询库存或导码进度直接读回，无需发奖确认。新增奖品、补库存或导码都先按下节核对。

### 确认发奖方案

1. **查清现状。** 读取活动，分页查全 `list-prizes`。即使待提交也要核对 `is_history_approved`。从未过审且当前待提交或被驳回时才可新增奖品。首次过审后只能给已有奖品补库存或导码。活动已结束则三项都不能执行。
2. **问清缺项。** 每项由主办方指定起始名次（正整数）、份数和领奖截止时间（含时区）。不默认从第 1 名起发，不沿用其他奖项的名次。提审要求全场剩余库存合计至少 10 件，不能据此推算单项数量。截止时间最早为活动结束后第 7 天的同一时刻，不能用最早时间代填。新增时还要核对奖品内容（最多 20 字符）、图片和类型。实物用 `physical`，兑换码用 `redeem_code`，平台头像框用 `avatar_frame`，后者还需平台提供的正整数 ID 和有效期（永久或正整数天）。
3. **核算份数。** 用户指定首尾名次时，按每名一份计算所需份数，包含首尾。数量不足或有余时，说明差额，请用户选择补齐、改份数或改范围。不能自行更改、截取码文件或把余量当备用库存。只用部分码时请用户提供单独的文件。CLI 无法扣减库存或修改已有奖项的起始名次。
4. **比较全部奖项。** 新增按计划份数估算，补库存或导码用该奖品的累计数量 `total` 加本次预计新增份数，另列剩余库存 `inventory`。预计末名为起始名次加预计总份数减一，零份时暂无覆盖。码文件条数只作预估，命中原导入记录时不重复计入。对照已有和拟新增奖项，指出具体重叠名次。同一奖项每人最多一份，遇到重复获奖玩家会顺延，末名无法保证。
5. **单独请用户确认。** 在 `add-prize`、`add-inventory`、`import-codes` 写入前，展示活动、每项发奖规则和本次动作。补库存或导码列出变更前后的数量和预计范围。出现重叠要明确询问是否允许叠加。等用户明确确认后再写入，不能把选了奖品类型、提供文件、授权提审或 `--yes` 当成确认。未确认时停在预览，不能先建零库存奖项。

一次确认可覆盖方案中列明的新增奖品和入库步骤。执行前核对目标和文件，逐步回读。若数量、文件、范围等与已确认的方案不符，暂停剩余写入，重新展示差异并等确认。

确认时按实际方案逐项填写，可省略无关行。

> **〈活动名〉发奖方案**
>
> - 〈奖品名〉（〈类型〉）从第〈起始名次〉名起发，共〈份数〉份，预计覆盖第〈起始名次〉至〈末名〉名，领奖截止〈时间和时区〉。
> - 这次给〈奖品名〉增加〈增量〉份，累计数量预计从〈原数量〉变为〈新数量〉，覆盖范围预计从〈原范围〉扩大到〈新范围〉。
> - 第〈重叠范围〉名的玩家可能同时拿到〈奖品甲〉和〈奖品乙〉。是否允许叠加？
>
> 首次过审后只能补库存或导码。确认按这份方案执行〈本次动作〉吗？

### 配置与回读

- `add-prize` 的 `activity_id`、`type`、奖品说明 `state`、上传回执的 `image`、`prize_start_rank` 与 Unix 秒 `expired_time` 来自确认的方案。新增后库存为零，使用添加回执中的奖品 ID，在 `list-prizes` 中按同一活动和奖品回读名次与截止时间。
- 实物或头像框用 `add-inventory`，将 `<confirmedIncrease>` 替换为本次确认的增量（正整数）。写后回读该奖品，分别报告剩余库存和累计数量。其他人也可能同时操作，库存差值不能证明本次补货成功。结果未知时先核实原操作，不追加库存或换键重试。
- 兑换码用 `import-codes` 传 `activity_id`、`prize_id` 和本地文件 `file`。CSV 或 XLSX 每行一码，无表头，CLI 单文件最多 10 MiB。只有用户的文件超限并询问其他上传方式时，才说明网页版单文件上限为 20 MiB。预览列出活动、奖品和文件，不输出兑换码。保存回执中的 `import_id`。未收到回执时，计算本次上传的原文件字节的 SHA-256，用其十六进制摘要作为 `import_id`，按同一活动和奖品查询。
- 同一奖品再次提交内容相同的文件时，如果命中近期导入记录，即使更换幂等键也只返回原记录，不会再次导入。`accepted` 表示已受理，用同一活动、奖品和文件摘要调用 `get-code-import` 查询进度。查询成功后，按 `data.result.status` 答复本批导入结果：`processing` 为处理中，`completed` 为已完成，`failed` 为处理失败。仅报告回执确实返回的成功数和失败数；缺少计数时不要补零。返回 `unknown` 或查不到近期记录时，向用户说明结果暂时无法确认，先不要重传。处理失败也不能推断零写入。库存变化、其他文件的记录或相同文件名都不能确认本次导入结果。失败或结果未知时不自动重传。
- 创建奖品后导码失败，且核实活动总库存为零时，可答“兑换码奖品已创建，但这批兑换码导入失败。平台没有返回成功数和失败数，也没有提供具体失败原因。当前活动总库存为 0，尚不能提审。”如有其他奖品，以该活动的准备度检查说明能否提审。导入已完成且有失败数时可答“这批兑换码已处理完，成功〈成功数〉个，失败〈失败数〉个。”两项均取本批实际回读。
- 奖品管理按排名与库存运行。用户要管理签到每日奖励或集卡时，转对应业务 Skill。CLI 支持查看已有奖品和库存，暂不支持编辑奖品内容或导出实物名单。

```bash
taptap-cli image-gallery list-prizes --dev-id <developerId> --app-id <appId> --data '{"activity_id":<activityId>}'
taptap-cli schema image-gallery add-prize
taptap-cli image-gallery add-inventory --dev-id <developerId> --app-id <appId> --data '{"activity_id":<activityId>,"prize_id":<prizeId>,"add_count":<confirmedIncrease>}' --idempotency-key <stockIntentKey> --dry-run
taptap-cli schema image-gallery import-codes
taptap-cli schema image-gallery get-code-import
```

## 查询与审核

- 使用 `list-activities` 查询时，`total` 是所选游戏和状态下的分页记录数，可能包含已删除活动；只把本页实际返回的活动展示给用户。需要查全时，即使本页不足或为空，只要 `page × page_size < total` 就继续。用户指定活动时按 `activity_id` 用 `get-activity` 精确定位。审核状态为待提交、审核中、通过或驳回。遇到驳回，说明返回的实际原因。若返回 `moment_count_notice`，仍按 `review_status` 报告审核结果，投稿数按暂不可用处理。历史从未通过审核的活动处于未开始状态，即便当前时间已超过配置的结束时间。曾过审且已到开始时间的活动，到结束时刻仍在进行，超过结束时刻才结束。
- 列表和详情都按目标活动的 `is_hidden` 判断后台隐藏状态。`true` 时说明“后台已隐藏，普通玩家查看活动会受限”。`false` 时只说明“后台未标记为隐藏”。字段缺失时说明“暂时无法确认后台隐藏状态”。主办方能打开预览也不能证明普通玩家可见。
- 要检查或提审时按目标活动执行 `check-readiness`。全部奖品的剩余库存合计至少 10 件。向用户说明当前剩余数、缺口及补货方式。准备度通过仅说明可以进入提审环节。用户授权提交时，预览目标、时间、奖品和库存，再执行 `submit-review`。提交后用返回的活动 ID 回读审核状态，以当次查询为准。用户只问进度时直接用查询。
- 撤回前核对目标活动正在审核和用户授权，调用 `withdraw-review` 后回读同一活动；读到待提交才报告已撤回。如果操作前后有人从其他入口修改，报告最新读到的状态，不能用回执推断属于某次提交。审核驳回时，说明需改哪一项，再按[修改活动](#修改活动)处理用户确认的调整。重新提审前先回读活动并再次检查准备度。
- 审核结果、运行态和玩家实际展示分别核实。向用户提供链接时按[预览与活动链接](#预览与活动链接)区分预览和玩家页面。玩家活动详情页的奖品栏最多读取 10 个奖项。用 `list-prizes` 可分页查看已配置的奖品；第 11 个及以后的奖项不能据此承诺在玩家页展示。没有确认的玩家端效果、审核结果或发放情况如实说明。

```bash
taptap-cli image-gallery list-activities --dev-id <developerId> --app-id <appId>
taptap-cli image-gallery get-activity --dev-id <developerId> --app-id <appId> --data '{"activity_id":<activityId>}'
taptap-cli image-gallery check-readiness --dev-id <developerId> --app-id <appId> --data '{"activity_id":<activityId>}'
taptap-cli image-gallery submit-review --dev-id <developerId> --app-id <appId> --data '{"activity_id":<activityId>}' --idempotency-key <reviewIntentKey> --dry-run
taptap-cli image-gallery withdraw-review --dev-id <developerId> --app-id <appId> --data '{"activity_id":<activityId>}' --idempotency-key <withdrawIntentKey> --dry-run
```
