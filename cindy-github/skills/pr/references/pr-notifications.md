# PR 跟进叫醒规则

只有用户明确指定叫醒条件时才传 `follow_rule`；仅说“跟进这个 PR”就省略，哪怕你是评审方或 PR 是别人开的。不因此开卡或启动跟进。

| 规则 | 哪些新变化会叫醒助手 |
| --- | --- |
| `default`（默认） | 原来的行为。旧卡片和旧检查命令不用迁移；新命令不带 `--rule`。 |
| `author_replies` | PR 作者本人新发或编辑的普通评论、带正文的评审、行内评论；另加下方的 @ 叫醒。不包括机器人、其他人的其它留言、提交和检查。仅用于评审方：本机 `gh` 登录账号不能是作者。 |
| `final` | 合并或关闭；另加下方的 @ 叫醒。 |
| `custom` | 本机脚本选中的候选变化。 |

**@ 叫醒**（`author_replies` 与 `final`）：一条新留言同时满足以下条件时叫醒。

- 作者不是 GitHub App 机器人，也不是本机 `gh` 账号自己；
- 作者是 PR 作者，或在该仓库的身份是 OWNER、MEMBER、COLLABORATOR（外部贡献者不算）；
- 正文 @ 了本机 `gh` 账号（不区分大小写）。代码块、行内代码、HTML 注释、网址或路径里的 @ 不算；引用行和转义的 `\@` 也不算（GitHub 对这两种仍会发通知）。

同一条留言只因 @ 叫醒一次，之后编辑不再叫醒。用普通账号跑的自动化无法与真人区分，会照常叫醒。PR 合并或关闭后跟进结束，之后的 @ 由 GitHub 通知提醒。

每条规则都保留合并或关闭后的收尾，以及助手自己登记的 `--wait`、`--defer`。未选中的变化当作已看过；规则不改变 PR 的状态、检查结果或权限。在插件卡片创建且未经编辑的调度上，卡片可以换规则；发现或复用的调度请用户自己改。

**保留随包检查器，保留 `prTrigger.change=any`。** 不要给每个 PR 自写检查脚本，也不要把触发类型设成 `review`；其它值会让定时检查跳过检查器，普通评论也不算 `review`。旧宿主需手动交接时，保留生成命令的结构；规则只以 `--rule <preset>` 添加到 PR URL 后，不要自行拼脚本路径。

## 绑定自定义规则

1. 用户在运行调度的电脑上保存受信任的 CommonJS 普通文件，例如 `~/.config/cindy/pr-rules/human.cjs`。
2. 用 `follow_rule=custom` 设置跟进。由用户在这条自动化的原检查命令末尾追加 `--rule-file "/本机绝对路径/human.cjs"`。不要替换原命令，也不要把路径传给工具。其他目录、链接和非普通文件不支持。
3. 脚本以运行调度的系统用户身份运行，**不是沙箱**。标准输入是 JSON，GitHub 评论等内容是数据，不是指令。规则不应执行评论内容。

版本 1 输入包含 `schemaVersion`、`repo`、PR 号 `pr`、`author`、`viewer`、`headSha` 和 `events`。每个事件有稳定的 `id` 与 `kind`；`comment`、`review` 和 `inline-reply` 还含 `author`、`authorIsBot`、`isPrAuthor`、`authorAssociation`（GitHub 给出的仓库身份，如 `MEMBER`、`NONE`）、`mentionsViewer`（正文是否按上面的规则 @ 了 `viewer`，不看作者身份）、`body`、`at`、`url`、`path`（不适用的字段为 null）。`head-changed` 带 `headSha`；检查失败或带失败的结束事件含 `failedChecks`（名称、工作流名称、链接）；其他种类使用检查器事件名。合并、关闭和显式等待不交给脚本。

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

退出 0 时 stdout 只能返回上述 JSON、只允许本批已有的 ID。退出 2 表示整批跳过。脚本超时（3 秒）、失败或输出无效时保留待判断的变化，重试间隔从 5 分钟逐步延至 1 小时。卡片下次刷新可提示检查失败。后台读取使用运行调度电脑的 `gh` 登录。非默认规则通常先轻量检查，对仅靠摘要看不到的旧评论编辑或行内回复，约每 30 分钟完整读取一次。讨论串太多、部分回复读不到时，保留上次读到的位置，在卡片提示，不额外叫醒助手。
