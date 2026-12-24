# 新版本专项礼包 runbook

本流程只操作当前版本的专项礼包。沿用新版本的 scope 和活动 ID；普通运营文案编辑不触发礼包配置。用[定位活动与核对状态](taptap-suite/references/taptap-new-version/references/new-version-runbook.md#定位活动与核对状态)定位活动，需要提审时读[审核流程](taptap-suite/references/taptap-new-version/references/new-version-runbook.md#检查与提审)。

## 玩家怎样获得预约礼包

预约礼包码是开发者为预约本次更新的玩家准备的游戏奖励兑换码。例如，玩家领码后，可以在游戏里兑换 100 金币和 50 钻石。这样的奖励可以吸引玩家预约，也给他们一个在新版本上线后回来体验的理由。示例奖励不作为默认配置。

新版本上线时，TapTap 可向预约了本次更新的玩家发放礼包码。若关联了游戏资料版本，由关联版本生效触发发放。预约成功、审核通过或预约页上架都不代表已发奖。实际发放取决于礼包状态和库存，不承诺人人准时收到。

普通礼包由玩家在有效期内到游戏中兑换。游戏已接入并开启直达服务时，已预选角色的玩家可直接收到对应角色的奖励。

## 信息确认与分步提问

按 [共享提问规则](taptap-suite/references/shared-execution.md#交互提问方式) 收集缺项。先读当前礼包再分流，已有目标和明确意图不重复询问。新建礼包需要活动已保存简体中文运营内容；若当前还是空活动，先按已授权范围完成对应内容，不能用礼包操作代替创建完整运营页。

- 用户说“加一批码”且现有礼包明确：只核对本次码文件与目标礼包，不重问礼包名称、图标或领取时间。
- 用户说“换礼包”：说明这是替换当前活动的礼包配置，审核通过后创建新礼包，不是绑定任意其他礼包 ID。准备、上传和提审时都会核对该活动的预约人数，已有绑定礼包且活动已有人预约时不能更换，说明限制，不重建活动绕过。
- 替换会将同一配置应用于活动全部已有语言，清除草稿旧绑定及文件。只授权某语言且不能接受全语言影响时停止，不擅自扩大范围。

### 预约礼包待填项

用户选了预约礼包或明确要求新建、更换时，核对本次已确认的信息和目标草稿中的礼包。按下表的两列输出，仅保留实际待填的行。名称和奖励分别核对，日期只问仍缺的一端。领取方式已选“不支持”也算填好。

| 待填写项 | 需要用户决定或提供什么 |
| --- | --- |
| 支持直达礼包 | **支持**：游戏已接入直达服务，玩家在 TapTap 领取后，奖励发到所选区服或角色。**不支持**：玩家领码后到游戏内兑换。按本游戏接入情况和用户选择填写。[直达礼包服务说明](https://developer.taptap.cn/docs/sdk/instant-gift/features/) |
| 礼包名称 | 玩家领取时看到的名称。 |
| 礼包码内容描述 | 可兑现的奖励和数量。 |
| 礼包图片 | 玩家看到的方形礼包图标。 |
| 礼包码文件 | 两种领取方式都需要码文件。 |
| 有效期 | 礼包领取的开始和截止时间。 |

奖励须来自实际可兑现方案，名称、内容、起止时间使用用户提供或认可的值；礼包名称和奖励各最多 20 字，图标为至少 150×150 的正方形 PNG。图标字段上限为 20 MB，本地上传上限为 10 MB。用户只要求准备方案就输出待办，不保存或上传；明确先存不完整准备结果时说明还需要哪些步骤。

## 新建或更换礼包

| 阶段 | 操作 | 下一步条件 |
| --- | --- | --- |
| 1 读取 | get-gift，分别按需要选 event／draft | 明确当前礼包、草稿来源和是否允许更换；修改已有活动的礼包草稿前按[编辑已有内容](taptap-suite/references/taptap-new-version/references/new-version-runbook.md#编辑已有内容)核对待审申请 |
| 2 准备配置 | 整理完整名称、奖励、领取起止时间、直发选择和图标元信息 | 方案与全语言影响已在授权范围内，图标真实可用 |
| 3 保存礼包草稿 | save-gift-draft | 回读各语言配置；gift_id=0、file_prepared=false；此时旧生效礼包未被替换 |
| 4 上传码文件 | upload-gift-codes | 回读草稿 file_prepared=true；仅文件就绪，没有创建礼包或完成库存导入 |
| 5 提审与结果 | 按新版本 runbook 检查已保存草稿，获明确提审授权才提交 | 审核通过后读 event 的真实 gift_id 和导码历史；不能使用草稿的 0 作为补码目标 |

保存、上传、提审分别使用不同稳定意图 key；文件预览会校验整份文件并返回目标、码数、字节数和 SHA-256；核对后执行，文件变化须重新预览。每步 dry-run 与真实执行复用同一 payload/key。保存草稿不会单独审批礼包，提审作用于整份运营活动草稿；有其他未完成内容时先说明，不为导码自动提交整份草稿。

新建／重新绑定保存会清除已有草稿文件，不能用它给已绑定礼包补库存。若上传后保存新礼包配置，原文件需要重新准备；不要在恢复时盲目重存。

## 给现有礼包补码

1. 读取 event 来源，按简体中文（zh_CN）条目核对玩家实际领取的礼包、当前奖励和领取期限。补码只使用该条目的 gift_id。若其他语言绑定不同礼包，向用户说明补码对象；简中未绑定时停止。
2. 核对本地码文件。礼包未创建、已过期或未能确认归属时停止，不把草稿文件上传当作当前礼包补码。
3. 用 `import-gift-codes` 预览，授权覆盖时以同一 key 执行；不调用保存礼包草稿或新建活动。
4. 回读同一活动的 event 礼包。按 `gift_id` 在 `gift_imports` 中找到目标礼包的近期导入记录，根据每条记录实际返回的时间、总数、成功数和失败数回复。缺少某项计数时向用户说明尚未提供；返回 0 时按 0 报告。每个礼包最多返回最近 20 条，空列表或旧接口未返回该字段时，只能说明尚未查到礼包导入结果。记录没有本次文件标识，即使时间、条数相近也不能据此确认本次文件。`import_accepted` 只表示请求已受理。

## 文件与素材处理

码文件必须非空、最多 1 MB、UTF-8 单列 CSV/TXT；无 BOM、表头、引号，每行一个码，每个码最多 100 个字符，仅允许英文字母、数字、下划线和连字符，文件内不能重复。不要把真实兑换码内容放进对话、JSON 或日志。Excel 可在用户授权范围内先转换并核对条数；不支持的格式或超限时说明具体问题，不直接换一个业务流程。

单个码过长时，按提示的行号核对原始兑换码。已绑定礼包的文件超过 1 MB 时，可按明确补码意图分批处理，各批独立 key、逐批记录受理结果；部分失败时报告已受理批次，不把所有批次算成功。新礼包草稿上传只保存当前文件，不能通过连续上传多批冒充累计导入；这种情况先商定合规文件或引导页面处理。

用本域的 [`upload-image`](taptap-suite/references/taptap-new-version/references/new-version-runbook.md#上传运营素材) 上传 PNG 礼包图标，指定 `purpose=gift`。把回执的 `data.result` 整体填入 `icon`，用 `save-gift-draft` 保存后回读目标活动的礼包。码文件由本域上传／导入接口处理，不走通用素材上传，不接触私有存储凭据。

## 内部命令参考

各条命令对应不同操作，按需选用。活动编号来自活动详情，补码的礼包编号来自该活动的生效礼包。文件字段传本地路径，不加 @。整份请求文件才用 `--data @request.json`。

保存礼包草稿时，用用户确认的礼包名称、奖励和领取起止时间替换对应插槽。`<direct-enabled>` 按已确认的直达设置填 `true` 或 `false`，不加引号。图标地址、尺寸和字节数取自同一份上传回执。编号、Unix 秒、尺寸和字节数均填整数。

```bash
taptap-cli new-version get-gift --dev-id '<developer-id>' --app-id '<app-id>' --data '{"id":<activity-number>,"source":"event"}'
taptap-cli new-version save-gift-draft --dev-id '<developer-id>' --app-id '<app-id>' --data '{"id":<activity-number>,"base_source":"draft","label":"<gift-label>","reward":"<gift-reward>","started_at":<gift-start-timestamp>,"duration_at":<gift-end-timestamp>,"direct_enabled":<direct-enabled>,"icon":{"url":"<gift-icon-url>","width":<image-width>,"height":<image-height>,"size":<image-size-bytes>,"format":"png"}}' --idempotency-key '<gift-config-intent-key>' --dry-run
taptap-cli new-version upload-gift-codes --dev-id '<developer-id>' --app-id '<app-id>' --data '{"id":<activity-number>,"file":"<local-csv-file>"}' --idempotency-key '<gift-file-intent-key>' --dry-run
taptap-cli new-version import-gift-codes --dev-id '<developer-id>' --app-id '<app-id>' --data '{"id":<activity-number>,"gift_id":<gift-number>,"file":"<local-csv-file>"}' --idempotency-key '<gift-topup-intent-key>' --dry-run
```

预览返回的 `data.request.gift_codes` 中，`event_id` 指向活动，给现有礼包补码时还会返回 `gift_id`。用 `code_count` 核对本次条数，用 `size_bytes` 和 `sha256` 核对本地原文件。遇到超长、重复或含非法字符的码时，按提示的行号修正文件。

保存时完整配置包括 label、reward、started_at、duration_at、direct_enabled、icon；查询 source 和保存 base_source 显式选择 event／draft。没有可读草稿时先说明，只有明确以活动内容起草才使用 event。不能传 oss_key、旧 gift_id 或身份字段去重新绑定。

## 异常恢复与交付

草稿上传报错时，用 `get-gift` 回读同一活动的草稿礼包。`file_prepared` 只表示当前是否挂有文件，无法确认是哪次上传。若原请求仍在处理中，等待后再回读，保留原文件和幂等键；持续无法核实时交由人工查证，暂停上传和提审。

任一步结果未知先停下，保留活动 ID、礼包 ID、原 key 与已完成阶段，回读同一目标，不换 key 重复导码。`legacy_stock_unavailable` 仅表示旧礼包无可查询的库存历史，仍应查看礼包侧的记录。当前无法按文件精确跟踪或撤销导入，不能承诺稍后自动确认；也不以其他旧记录代替本次证据。

审核通过后，生效礼包已绑定时按名称报告。礼包编号和导入记录编号仅供内部回读。用户关心补码时，优先报告礼包记录。例如“这个礼包最近一批共 200 条，成功 198 条、失败 2 条，暂时无法确认是否对应本次上传。”数字和时间以回读为准。只有用户要核对库存处理时才查看 `imports`。库存记录的状态按 `AWARD_STOCK_IMPORT_STATUS_` 后的枚举核对：`PROCESSING` 为“导入中”，`COMPLETED` 为“导入已结束”，`FAILED` 为“导入失败”，未知值为“暂时无法确认”。库存条数与礼包条数分别报告，不相加。

用用户的语言报告结果与待办：保存后“礼包草稿已保存，尚需码文件和审核”；上传后“码文件已准备，礼包尚未生效”；补码后“导入请求已受理，本次文件入库结果尚待核实”。补码时可以报告已核实的文件条数，例如“本次文件共 200 个码，导入请求已受理，实际入库数量待核实”。受理状态原值、文件摘要和内部标识留作核对；不展示兑换码、私有对象 key、存储凭据或导入错误原文。
