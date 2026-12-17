# Actions 状态通知

打开或重看一张进度卡只会读取状态。要开启状态通知，可以在卡片上点击「开启通知」，或者说「开启这次运行的通知，只有最终结果再告诉我」/「开启通知，有异常就告诉我」。普通作业、排队和步骤推进保持静默。收到通知时，同一轮的多项变化合成一条消息。

用户可以在卡片右上角的「Actions 设置」或插件设置页按「本仓库 / 所有任务」配置：

- **启用 Actions 进度卡**（默认开启）：关闭后不再主动展示进度卡，改用简短文字回复。
- **发版/部署时自动开启状态通知**（默认关闭）：助手替用户触发发版、发布或部署后是否自动开启只读状态通知。
- **通知时机**（默认 `exceptions`）：`exceptions`（异常与结果）或 `final`（仅最终结果）。
- **通知模型**（默认跟随当前任务）：后台状态通知轮次使用的模型。

| 新订阅的 follow_rule | 哪些变化会唤起助手 |
| --- | --- |
| exceptions（默认） | 新失败或取消的作业、明确待批准，以及运行的最终结果 |
| final | 仅运行的最终结果 |
| custom | 仅本机规则选中的事件 |

单次运行以该次 attempt 完成为终点。GitHub 运行成功不代表 GitHub 外的部署成功。通知期间重跑会得到新的 attempt。规则做出的筛选与消息送达分别记账，只有原会话和原调度的成功回执才确认自动投递。展开卡片详情可查看规则判定与送达状态；没有成功回执的事件会有限重试。仍无法确认时，详情保留该事件并标为「无法确定」，不会视为已送达。

订阅同时接收 Cindy GitHub App 推送的该仓库 `workflow_run.completed` 与 `check_run.completed` 事件：作业或运行结束时提前检查，其它提交的事件不读取 GitHub。运行调度的电脑确认能收到该仓库推送、且后台检查已成功读取过 GitHub 后，定时检查从每 5 分钟放宽为每 30 分钟兜底（漏掉的事件和待批准都靠它发现）；尚未成功检查、上次检查失败、有通知等待送达回执、推送中断、未连接 App 或 Cindy 版本不支持时保持每 5 分钟。在自动化里改过间隔后，本次订阅不再调整它。

后台只使用运行调度的电脑上的 GitHub CLI（`gh`）及其登录。仅在插件里配置备用 Token 不会让后台获得该凭证；若后台提示无法读取，请检查该电脑的 `gh auth status` 和对应仓库的读取权限。默认权限下，实际通知轮次也可能需要在原会话批准插件调用。

## 给一条新订阅绑定自己的脚本

1. 在本机的 `~/.config/cindy/actions-rules/` 保存自己的 CommonJS 文件，例如 `production.cjs`。文件必须在该目录内，并且是普通文件。
2. 明确说「用自定义规则开启这次运行的通知」。从该订阅的自动化设置打开运行前脚本，在现有命令末尾追加 `--rule-file "/本机绝对路径/production.cjs"`，保留前面的启动器、卡 ID 和参数。工具仅接受预设名称。脚本路径由你在宿主设置中选择。
3. 宿主的「测试运行」会执行这次检查并显示结果；正式订阅的过滤记录和回执不会被测试消费。仅绑定自己信任的代码；这个本地 Node 进程以运行调度的系统用户身份执行，不是安全沙箱。

脚本从标准输入读取一个 JSON 对象。版本 1 提供 `schemaVersion`、`repo`、`workflow`、`runId`、`sha`、当前 `attempt`、`target`（固定为 run）、当前 `jobs` 和待决定的 `events`。每个事件有稳定的 `id`、自己的 `attempt`、`kind`、`state` 和 `final`。kind 可为 job_failure、approval、run_finished。失败作业附带真实 jobId、jobName、step、environment；读取不到环境时值为 null。重试批次中可能含以前 attempt 的事件。

以下脚本只接收 GitHub 明确标为 production、原名为 release 的失败作业。没有环境证据就跳过。

```js
const fs = require('node:fs');
const {events} = JSON.parse(fs.readFileSync(0, 'utf8'));
const allow = events
  .filter(event => event.kind === 'job_failure' && event.state === 'failure' &&
    event.jobName === 'release' && event.environment === 'production')
  .map(event => event.id);
process.stdout.write(JSON.stringify({allow}));
```

退出 0 时标准输出须为上述 JSON，只能选择本批已有的 ID；退出 2 表示跳过本批全部事件。超时（三秒）、其它退出码或无效输出会保留候选事件，从一分钟逐步退避至一小时。过滤后的终态在插件在线时由插件重新核实归属和最新运行后暂停；插件休眠期间可能延后到恢复时处理。
