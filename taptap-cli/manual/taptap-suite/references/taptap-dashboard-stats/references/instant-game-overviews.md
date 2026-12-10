# 商店 / 评价 / 社区总览

```bash
taptap-cli dashboard-stats get-store-overview --dev-id <id> --app-id <id> \
  --data '{"start_date":"2026-11-25","end_date":"2026-11-25"}'
taptap-cli dashboard-stats get-review-overview --dev-id <id> --app-id <id> \
  --data '{"start_date":"2026-11-25","end_date":"2026-11-25"}'
taptap-cli dashboard-stats get-community-overview --dev-id <id> --app-id <id> \
  --data '{"start_date":"2026-11-25","end_date":"2026-11-25"}'
taptap-cli dashboard-stats get-store-snapshot --dev-id <id> --app-id <id>
```

- `totals` 是当前累计值，不受区间过滤；`trend` 才是所选区间序列；商店 `interval` 是区间下载请求汇总。
- 日期为 Asia/Shanghai，起止日均包含；省略时使用最近 30 天，只给一端时补齐另一端；`end_date` 早于 `start_date` 是错误。输出实际范围。
- 单条评价 score 是 1–5 星；商店 `rating_score` 是 0–10 分，不能混用。
- 未知/未接入指标出现在 `unavailable_metrics`；不要补 0，也不要把 0 解释成“没有数据”。关键读取失败保留错误，不生成空趋势。
- 榜单参与人数等指标当前协议未提供；明确说明未开放，不从榜单配置或样本推算。
