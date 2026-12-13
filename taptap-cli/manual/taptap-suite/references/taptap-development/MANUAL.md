# TapTap CLI 插件:开发辅助(development)

development 按开发目标组织知识、指导、检查和联调流程。开始前先读 [shared execution](taptap-suite/references/shared-execution.md)(身份、JSON 输出外壳、错误处理)。命令行示例按 [taptap-suite](taptap-suite/MANUAL.md) 的映射表转成 `call_tool` 调用。

它不拥有业务配置或记录:

- 查/改排行榜、分享模板、广告配置、调试反馈 → game-service 手册
- 身份、应用、资料、包体、资质、发布 → 对应已有手册
- 业务指标、聚合统计 → dashboard-stats 手册

**CRITICAL — 教程不等于接口。** 没有实际开放的服务端操作时,明确说明缺口,不注册空壳命令、不伪造测量结果、不生成不存在的客户端 API。

**CRITICAL — 小游戏/H5 是首批适用场景。** 其他引擎按同一场景流程扩展适配;不要把小游戏专属模板直接套到其他运行时。

## 四个场景

| 用户目标 | 入口 | 结果 |
| --- | --- | --- |
| 接入排行榜/分享/广告/联机/云存档/振动 | `development integrate <capability>` | 流程、前置条件、真实配置检查、接入检查 |
| 启动/加载/帧率/内存/包体优化 | `development optimize <problem>` | 证据要求、可用数据路由、分析步骤、缺失能力 |
| 联机/反馈/包体/环境问题 | `development troubleshoot <subject>` | 诊断清单或本地报告 |
| 项目、依赖、构建与产物 | `development build inspect|check` | 工程检查和交接 |

## 常用调用

```text
call_tool(name:"development docs", args:{_positional:["multiplayer"]})
call_tool(name:"development docs", args:{query:"限流"})
call_tool(name:"development docs", args:{api:"showShareboard"})
call_tool(name:"development docs", args:{sources:true})
call_tool(name:"development docs", args:{sources:"leaderboard"})
call_tool(name:"development template", args:{_positional:["multiplayer-manager"]})
call_tool(name:"development optimize", args:{_positional:["startup"]})
call_tool(name:"development build check")
```

接入检查、广告代码、联机检查和反馈报告需要真实配置或文件,示例见 references 和 `args._help:true`。

## 官方文档

`development docs --sources` 是当前适用官方文档的入口清单,按能力给出教程、API 入口、适用运行时和核对日期。

- 本地指南负责流程、前置条件和检查;参数、回调、错误码以 `--sources` 指向的官方页面为准。
- `docs --api` / `--query` 未命中只表示随包参考没有收录,不代表 API 不存在;继续查官方入口。
- 小游戏入口来自 minigameapidoc;H5 运行时是否复用同一 tap API,按 `--sources` 的说明确认。

## 执行规则

- 接入前先用 `--check` 读取真实配置;缺能力、未开通、未审核时停下并说明下一步。
- 广告代码只能由当前应用真实 `selected_space_id` 生成;禁止手填或跨应用复用广告位。
- 性能分析先要证据;没有测量数据时只给方法和采集要求,不输出趋势或“已优化”。
- 调试反馈 GET 永远只读;`--claim` 是写操作,必须已有用户确认并带 `yes:true`。
- 联机静态检查通过不等于联机实测通过;结果里保留这条边界。
- 模板默认返回内容;只有显式 `--out` 才落盘,且不无声覆盖已有文件。
- 文档检索无匹配时明确说明,并按 `development docs --sources` 的官方入口继续查,不编造 API。

## References

| Reference | 什么时候读 | 读取方式 |
| --- | --- | --- |
| [performance checklist](taptap-suite/references/taptap-development/references/performance-checklist.md) | 设计性能证据采集和复测时 | `ghost_manual({ghost_id:"taptap-cli", path:...})` |
| [multiplayer diagnosis](taptap-suite/references/taptap-development/references/multiplayer-diagnosis.md) | 排查联机问题或解释静态检查规则时 | `ghost_manual({ghost_id:"taptap-cli", path:...})` |
