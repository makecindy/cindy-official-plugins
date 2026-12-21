# 评价投诉

用户说“帮我看看”“排查刷评”“清理差评”时先做只读排查。只需分析时，交付清单后停下。需要投诉时，先预览全部批次，用户明确确认后才上传图片并提交。

## 收集与核对

- 确认厂商、游戏和排查范围。有评价 ID 或链接就直接核对。否则用 `list-player-reviews` [分页收集](taptap-suite/references/taptap-player-feedback/references/player-feedback-queries.md)，检查 `meta.pagination.truncated` 并按评价 ID 去重。未指定星级时查全部星级，关键词只用于发现线索。
- 列表按最后编辑时间筛选。排查集中发布时，查询范围从目标时段起点延伸到现在，再按发布时间筛选，避免漏掉后来编辑的评价。
- 查询当次可选理由和候选原文。每次核对 1–50 个不同评价 ID，超过时分次查再合并。`DEV_ID`、`APP_ID` 对应本次厂商和游戏，`IDS_FILE` 是工作目录下的相对路径，内容如 `{"review_ids":"<评价ID>,<另一条评价ID>"}`。

```bash
taptap-cli player-feedback list-complaint-reasons --dev-id "${DEV_ID:?}" --app-id "${APP_ID:?}"
taptap-cli player-feedback get-complaint-candidates --dev-id "${DEV_ID:?}" --app-id "${APP_ID:?}" --data "@${IDS_FILE:?}"
```

接口字段和投诉状态含义按需查 `taptap-cli schema player-feedback get-complaint-candidates`，其他接口替换末尾命令名。组合命令用 `taptap-cli player-feedback +complain-reviews --help`。

## 判断与展示候选

先核对发言人和上下文。回复中的违规内容归到对应回复。只引用已核实的证据，未查看的玩家配图只列链接。

| 情形 | 处理 |
| --- | --- |
| “代充接单，联系……” | 摘录招揽交易的原话，匹配当次可选的广告类理由。 |
| “频道全是代充广告”或一星反馈卡顿、付费问题 | 归入正常反馈。低星、抱怨广告本身不足以投诉。 |
| 短时间出现多条相似评价 | 比对原文和发布时间，核查同期故障。仅凭相似度不能认定刷评。 |
| 侵权、抄袭或不实陈述缺少佐证 | 摘出疑点，列明待补的出处、时间或材料。 |

按平台规则判断，由平台作出审核结论。[TapTap 评价发布规则](https://poster.taptap.cn/r/NB5ZEgOTUgDk.html?f=1) · [评价与评分及异常事件处理](https://developer.taptap.cn/minigameapidoc/tap-operation/operation/basic-operation/review-rating/)

说明游戏、检索时段、实际覆盖数和遗漏范围。分列可投诉、需补证、正常反馈、当前不可投诉的评价。只选依据充分、`can_complain=true` 且没有待核实提交的评价。没有合适候选时说明原因并停下。离线预览不会自动过滤，提交时任一条不可投诉都会导致整批被拒。

| 清单序号 | 评价 ID / 链接 | 星级和发布时间 | 原文关键句与上下文 | 当前状态 | 建议理由和依据 | 对应证据或待补材料 |
| --- | --- | --- | --- | --- | --- | --- |
| <清单序号> | <评价 ID / 原文链接> | <星级、时间> | <原文摘录> | <回读状态> | <当次理由及匹配事实> | <证据说明> |

清单、确认、结果和报错中只展示投诉理由名称（`reasons[].text`），不展示或向用户索要理由编号。名称缺失时重新查询，仍无法匹配就暂缓该条。不要展示原始请求、回执、私有图片地址或凭据。

## 预览与确认

同一游戏一次确认 1–100 条不同评价。把清单存为工作目录下的 JSON 文件，`PLAN_FILE` 用相对路径。替换模板中的占位符，两个 ID 用完整整数，`revision` 从对应候选原样复制。`requires_description=true` 时必须填写补充说明。

```text
{
  "reviews": [
    {
      "review_id": <候选评价ID>,
      "revision": "<这条评价的版本原值>",
      "reason_id": <当次可选理由ID>,
      "additional_reason": "<适用于这条评价的补充说明>",
      "images": ["<截图相对路径>.png", "<本账号为该游戏上传的私有投诉证据图地址>"]
    }
  ]
}
```

- 每条最多 4 张图，按展示顺序混排本地截图和私有投诉证据图，无图可省略 `images`。
- 本地截图用工作目录下的 PNG/JPEG 相对路径，每张最多 5 MiB，无需预先上传。无法解码时重新导出，超限时压缩。
- 仅复用当前账号为同一游戏在 24 小时内取得的投诉私有上传回执中的原始地址。遇到玩家配图、公开链接、临时签名链接或过期地址，请用户提供本地原图，不要擅自去图。
- 如需单独调用 `upload-review-complaint-image`，显式传 `--idempotency-key`。同一次上传的预览和执行沿用原键，换图用新键并重新预览确认。
- CLI 将理由、补充说明、图片及其顺序都相同的评价归为一组，按组首次出现的顺序提交，每批最多 50 条。即使 100 条评价各用不同截图，也可一次确认。超过 100 条时拆成多份清单，逐份预览和确认。

为每份清单生成唯一的 `INTENT_KEY`。离线预览不上传、不提交。

```bash
taptap-cli player-feedback +complain-reviews --dev-id "${DEV_ID:?}" --app-id "${APP_ID:?}" \
  --data "@${PLAN_FILE:?}" --idempotency-key "${INTENT_KEY:?}" --dry-run
```

**展示候选清单和所有批次，等待用户明确确认。** 逐批列出条数、投诉理由名称、完整说明和证据。聊天和导出使用同一清单序号，与评价 ID 分列。用 `uploads[].ref` 找到 `uploads[].path`，按顺序标明每张图对应的清单序号和评价 ID。已上传的图片只展示证据说明。

确认前汇总去重后的本地图片数 `upload_count`、批次数 `batch_count`、评价总数 `review_count` 和限流等待时间 `estimated_wait_seconds`（另计网络耗时）。无需上传或等待时直接说明。询问是否按整份清单执行。账号、游戏、清单或图片变化后重新预览并确认。

确认后用预览的 `data.confirmation_hash` 设置 `CONFIRM_HASH`，沿用原文件、目标和幂等键。同一本地路径跨批只上传一次，全部图片上传成功后才依次提交投诉。

```bash
taptap-cli player-feedback +complain-reviews --dev-id "${DEV_ID:?}" --app-id "${APP_ID:?}" \
  --data "@${PLAN_FILE:?}" --idempotency-key "${INTENT_KEY:?}" --confirm-hash "${CONFIRM_HASH:?}" --yes
```

## 提交后回查

即使退出码非零，也要检查标准输出中的 `data.uploads` 和 `data.batches`。保留回执和原幂等键，按批次报告评价 ID 和结果，不整单重发。

- 图片未全部上传成功时，本次未发送投诉。按路径核对上传状态，处理中或结果不明时不要重传。
- 已提交、处理中或结果不明的投诉不要重发。用 `get-complaint-candidates` 每次回查最多 50 个原 ID。状态同步有延迟，`none` 不能证明未写入，`awaiting_readback=true` 时继续等待回查。
- 仅对明确失败或未发出且仍需投诉的评价重新预览并确认。版本失效时重新展示最新原文、配图和状态，禁止只换 `revision` 继续提交。
