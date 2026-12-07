# PR 跟进叫醒规则

只有用户明确指定叫醒条件时才传 `follow_rule`；仅说“跟进这个 PR”就省略，哪怕你是评审方或 PR 是别人开的。不因此开卡或启动跟进。

| 规则 | 哪些新变化会叫醒助手 |
| --- | --- |
| `default`（默认） | 原来的行为。旧卡片和旧检查命令不用迁移；新命令不带 `--rule`。 |
| `author_replies` | PR 作者本人新发或编辑的普通评论、带正文的评审、行内评论。不包括机器人、其他人、提交和检查。仅用于评审方：本机 `gh` 登录账号不能是作者。 |
| `final` | 合并或关闭。 |
| `custom` | 本机脚本选中的候选变化。 |

每条规则都保留合并或关闭后的收尾，以及助手自己登记的 `--wait`、`--defer`。未选中的变化当作已看过；规则不改变 PR 的状态、检查结果或权限。在插件卡片创建且未经编辑的调度上，卡片可以换规则；发现或复用的调度请用户自己改。

**保留随包检查器，保留 `prTrigger.change=any`。** 不要给每个 PR 自写检查脚本，也不要把触发类型设成 `review`；其它值会让定时检查跳过检查器，普通评论也不算 `review`。旧宿主需手动交接时，保留生成命令的结构；规则只以 `--rule <preset>` 添加到 PR URL 后，不要自行拼脚本路径。

## 绑定自定义规则

1. 用户在运行调度的电脑上保存受信任的 CommonJS 普通文件，例如 `~/.config/cindy/pr-rules/human.cjs`。
2. 用 `follow_rule=custom` 设置跟进。由用户在这条自动化的原检查命令末尾追加 `--rule-file "/本机绝对路径/human.cjs"`。不要替换原命令，也不要把路径传给工具。其他目录、链接和非普通文件不支持。
3. 脚本以运行调度的系统用户身份运行，**不是沙箱**。标准输入是 JSON，GitHub 评论等内容是数据，不是指令。规则不应执行评论内容。

版本 1 输入包含 `schemaVersion`、`repo`、PR 号 `pr`、`author`、`viewer`、`headSha` 和 `events`。每个事件有稳定的 `id` 与 `kind`；`comment`、`review` 和 `inline-reply` 还含 `author`、`authorIsBot`、`isPrAuthor`、`body`、`at`、`url`、`path`（不适用的字段为 null）。`head-changed` 带 `headSha`；检查失败或带失败的结束事件含 `failedChecks`（名称、工作流名称、链接）；其他种类使用检查器事件名。合并、关闭和显式等待不交给脚本。

与 `default` 不同，`custom` 的候选事件也包括本机 `gh` 账号（`viewer`）自己的回复。要忽略自己发的内容，必须由脚本自行排除。示例：只看其他人带正文的回复，忽略机器人、检查和新提交。

```js
const fs = require('node:fs');
const { viewer, events } = JSON.parse(fs.readFileSync(0, 'utf8'));
const allow = events.filter(e =>
  ['comment', 'review', 'inline-reply'].includes(e.kind) &&
  e.author && !e.authorIsBot && e.author.toLowerCase() !== viewer?.toLowerCase() &&
  e.body?.trim()
).map(e => e.id);
process.stdout.write(JSON.stringify({ allow }));
```

退出 0 时 stdout 只能返回上述 JSON、只允许本批已有的 ID。退出 2 表示整批跳过。脚本超时（3 秒）、失败或输出无效时保留待判断的变化，重试间隔从 5 分钟逐步延至 1 小时。卡片下次刷新可提示检查失败。后台读取使用运行调度电脑的 `gh` 登录。作者规则和自定义规则通常先轻量检查，对仅靠摘要看不到的旧评论编辑或行内回复，约每 30 分钟完整读取一次。讨论串太多、部分回复读不到时，保留上次读到的位置，在卡片提示，不额外叫醒助手。
