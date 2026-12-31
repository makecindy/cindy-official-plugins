<p align="right">
  <strong>简体中文</strong> · <a href="plugin-authoring.md">English</a>
</p>

# 插件编写与迁移参考

在选型 Manifest 字段或画界面之前，请先读[插件设计理念](plugin-design-principles.zh-CN.md)：
优先给 Cindy 装上眼睛（只读工具）、耳朵（静默 `routineEvents`）和手（安全执行工具），
而不是在聊天里再造一个带卡片和通知刷屏的独立软件。

本文供任何 coding Agent、编辑器或人工开发者使用，不依赖 Cindy Forge 或特定 harness。
最小目录、完整入门 Manifest 与包格式见 [README](../README.zh-CN.md#本地开发)；
官方仓发布要求见 [贡献指南](../CONTRIBUTING.zh-CN.md)。本文补充迁移映射与常用运行时调用。

邮箱插件的可编辑草稿卡、自动保存、统一发送和任务续接，应复用
[公共邮件流程](mail-compose.zh-CN.md)。账号、MIME 和请求方式的服务商差异留在适配器。

## 目标宿主参考与能力导航

在 Cindy 内编写插件时，从内置 `cindy-plugin-creator` Skill 开始。
`ghost_forge_guide` 是同一份随包参考的兼容读取入口，不是另一套 SDK。
在外部 Agent 或编辑器中，沿本仓快速路径和匹配的 Host 参考开发，不要求拥有 Cindy
专用工具，也不要求 checkout 客户端。

[Host Skill 与参考索引](https://github.com/makecindy/cindy/tree/main/apps/desktop/resources/system-skills/cindy-plugin-creator)
及其[版本核对指南](https://github.com/makecindy/cindy/blob/main/apps/desktop/resources/system-skills/cindy-plugin-creator/references/plugin-source-verification.md)
是导航入口。先确认实际执行电脑的 Cindy 版本及已核实的发布 tag 或构建 commit，再读
该 ref 下的资料。`main`、未合并 PR 和“开发中”章节不能证明安装版支持。
无法核实源码时说明限制，使用目标 Host 随包指南和实际运行结果，不自行补出 API 能力。

实现前从匹配的参考索引找到对应能力：

| 需求 | 声明或接口 | Host 参考章节 |
|---|---|---|
| Agent 工具与工作流 | `tools`、`manual`、随包 `skill` | §3、§3.5、§3.6、§4.16 |
| 界面与交互 | `panel`、`mainView`、`taskView`、`settingsHtml`、卡片、`mcpApps.ui` | §4.5、§4.8、§4.20、§4.22、§4.23、§5 |
| 模型与媒体 | 模型目录/选择器、`models`、`cindy`、Agent Core `media` | §4.0.3、§4.0.4、§4.6.3 |
| 宿主交互 | 公开上下文、`notify`、`badge`、`confirm` | §4.1、§4.9、§4.18 |
| 任务与协作 | `agent`、`cindy.tasks`、`cindy.targets` | §4.11 |
| 事件与例行任务触发 | `subscribe`、回复钩子、控制节点、`routineEvents` | §4.6 与例行任务事件参考 |
| 文件与项目上下文 | `fs`、`library`、`sessionContext`、`pick`、`preview`、`workspace` | §4.10、§4.13–§4.17 |
| 随包代码、CLI 与 stdio MCP | 顶层 `node`、入口和凭证绑定 | §4.12 |
| 浏览器集成 | `browserExtension` | §4.24 |
| 手机页面与电脑间同步 | `mobile`、`deviceSync` | §5.1、§4.10.2 |

这是一份阅读导航，不是最低版本或接口可用性保证。检查目标 Host 返回的能力信息及
对应章节的发布状态；实验性或未发布接口不作为稳定兼容承诺。本仓继续定义仓库校验与
发布规则，运行时 API 的参数、返回和授权以匹配的 Host 契约为准。

### 图标

使用用户提供的图片，或征得用户同意后生成。不手绘或保留纯色色块占位图，旧脚手架
带来的占位图同样不提交。尚未提供图标时，按 README 省略 `icon` 和未使用的文件，
由 Host 显示默认符号；不要把默认符号另存成图片打包。声明了 `icon` 时，必须指向
真实存在的包内文件。

## 能力声明不绑定客户端实现进度

插件开发不应等待 Cindy 客户端能力发布。在支持的清单格式内，不认识的能力声明是
数据，不应成为发布或安装阻塞。校验器保留未知顶层字段、能力对象扩展字段
（mainView、panel、card、agent、node 及凭证绑定、preview、skill/manual 及其条目、
subscribe）、Cindy 类目/动作与订阅 topics/hooks；旧 v2 slot 名称也不受仓库私有能力
白名单限制。

接受声明不等于实现接口或授予权限。已知字段类型、安全包路径、格式约束，以及运行时
账号、凭证和会话授权仍然生效。未知声明在 Host 实现前不产生能力；凭证引用无法解析时，
应在使用时报错，不能自动改用其它凭证或账号。

作者必须检测 API 是否存在，或处理“不支持此操作”的结果，只禁用受影响的功能，
明确提示升级或使用已有能力降级；不能绕过拒绝授权，也不能静默报告成功。
`minCindyVersion` 仍按规则用于分发和版本选择，但不是运行时支持证明：用户仍可能在
不适配的客户端直接安装插件。应覆盖这种情况，保留其它可用功能。

## 从任务事实推导改动

作者描述要实现的功能即可。执行任务的 Agent 应读取现有 `ghost.json`、入口代码和相关
资源，自己完成格式转换、声明维护、版本调整、文案同步与校验，不把字段映射清单交给
作者手工执行，也不要求作者在每次任务里重复粘贴本指南。

- 新建插件：从 README 的 v3 示例开始，只增加功能实际需要的声明与资源。
- 修改已有插件：保留 ID、入口、工具接口和已有能力；若包内容变化且仍是 v2，按下表
  迁移。不要用最小示例覆盖已有 Manifest，不要顺手迁移其它插件。
- 普通 HTTPS、工作目录写入、CLI：先选用下文已有接口，不为具体域名、路径、命令
  新增 Slot、客户端白名单或新的执行 API。
- 能从现有实现判断的事项自行处理；只有功能取舍、无法确认的目标客户端版本或尚未
  获得的实机验证证据需要向作者说明。不能猜一个最低版本，也不能把未验证写成已验证。

## Manifest v2 到 v3：保留行为，转换表达

`schemaVersion` 描述清单格式；`minCindyVersion` 描述这个包实际需要的客户端版本，
两者不是同一个概念。迁移时设 `schemaVersion: 3`，确认包的最低版本，完成下表转换
之后才删除 `slots`。下面只描述已有能力的等价写法，不要求插件增加原来没有的能力。

| v2 的 slot / 字段 | v3 表达 | 迁移时保留什么 |
|---|---|---|
| `tool` | `tools` | 完整工具清单、参数、描述；已有字段保留 |
| `card` | `card: {}` 或原 `card` 对象 | 仅渲染也要保留空对象；已有 `externalLinks` 不丢失 |
| `agent` | `agent: {}` 或原 `agent` 对象 | 基础点击触发用空对象；已有可选字段保留，不自动加后台能力 |
| `panel` | `panel` | HTML 路径、标题、位置及尺寸配置 |
| `main-view` | `mainView` | 应用级主视图声明，与 `panel` 不互相替代 |
| `cindy`，旧别名 `model` | `cindy` | 原动作详单；只有旧 `model` 字段时改名，两个都有时以原 `cindy` 为准 |
| `subscribe` | `subscribe` | topics/hooks 及相关 `launch` 配置 |
| `node` | `node` | entry/entries、协议、生命周期、`childSpawn`、凭证绑定 |
| `network` | `network` | hosts、secrets、connections 和各自注入范围 |
| `preview` | `preview` | 原 hosts，不自动扩大可打开的网址范围 |
| `skill` | `skill` | items 与随包 SKILL.md，不改名或换成 Manual |
| `notify` | `notify: true` | 提示能力 |
| `badge` | `badge: true` | 未读点能力，仍需要 `panel` |
| `confirm` | `confirm: true` | 插件业务确认能力，不是安装授权弹窗 |
| `fs` | `fs: true` | 插件私有数据目录能力 |
| `library` | `library: true` | 持久作品库能力，不用 `fs` 代替 |
| `session-context` | `sessionContext: true` | Host 注入的可信会话上下文 |
| `pick` | `pick: true` | 用户选择目录的入口 |
| `workspace` | `workspace: true` | 工作区会话入口 |
| `ios-simulator` | `iosSimulator: true` | 已下线的 Host 内嵌模拟器；当前 Host 拒绝新装声明它的插件，仅用于读取旧清单 |

布尔能力出现时必须为 `true`，不用时省略，不能写 `false` 或 `null`。
`manual`、`setup`、`locales`、`settingsHtml`、`showTaskPreferences`、`releaseNotes`、`command`、`keywords` 等独立字段继续保留；
不能因为它们不在 `slots` 中就删除。只做格式迁移时，不应改动工具行为或源码执行路径。
旧清单中只有名字、没有详单的历史空声明不应被补成新增权限；结合实际代码判断。
不认识的声明不能凭名称猜测映射或静默删除，应依据目标 Host 的真实契约确认。

例如，旧 `slots: ["tool", "card", "node", "session-context", "pick", "preview"]`
迁移后保留原 `tools`、`node`、`preview`，保留原 `card`（没有对象则补 `{}`），
补 `sessionContext: true`、`pick: true`。只删除 `slots` 会漏掉后三类纯声明能力。

未知 v3 顶层字段会由校验器保留；这既不等于自动授权，也不证明 Host 已实现该能力。
新业务若能由现有网络、文件或 Node 接口完成，无需客户端增加具体业务能力注册。
真正没有 Host 实现的接口，不能通过自造字段或方法名获得。

## 更新摘要（可选，强烈建议填写）

本官方插件仓的 `ghost.json.releaseNotes` 是可选字段，v2 和 v3 均支持，强烈建议在版本更新时填写。
摘要面向使用者，写清本版可感知的变化。
插件用途继续写在 `description` 中，更新摘要说明本版本具体改了什么。

```json
{ "releaseNotes": "新增批量处理。\n修复空输入时的结果显示。" }
```

填写时只需提供一份单语言纯文本原文。多语言译文在市场平台按版本、按语言单独录入，
请勿在包内拼接多语内容或新增语言字段。校验会原样保留换行，不裁剪或截断内容，也不把它作为
HTML 或 Markdown 执行。省略或留空不会阻止仓库校验与发布。已有插件不需要补写
历史摘要，也不需要只为补字段单独升版；随下一次实际更新填写，沿用原有包版本规则。

### 生成更新摘要的参考提示词

```text
为 [插件名] [新版本] 用 [语言] 写一份更新说明。以上一个已在市场上架的版本 [版本号] 为比较基准，
根据实际代码差异、测试或发布材料核对变化。如果不知道比较基准，或无法核实重要变化，先向我确认。

写用户现在能做什么、哪个具体问题修好了，以及哪些兼容性变化会影响用户。最重要的变化放在前面。
如果更新后需要用户操作，写清要做什么。合并重复或相关的改动。省略内部重构、仅涉及测试的改动、
提交哈希、PR 编号和「优化体验」之类的空话。不要编造收益。

只输出指定语言的纯文本更新说明，每行一项，简明具体。省略标题、JSON 和其他语言的译文。
```

## 宿主默认配置卡

顶层 `showTaskPreferences` 是可选的布尔显示字段，不是只能以 `true` 声明的能力。
v2 和 v3 均接受 `true`、`false`；省略或设为 `true` 时按原有能力条件显示 Cindy
「模型与任务」卡。插件提供自己的配置界面时，可声明：

```json
{ "showTaskPreferences": false }
```

支持该字段的客户端会隐藏 Desktop 和手机上的宿主默认配置卡。此字段仅控制显示；
任务 API、模型优先级、已有默认配置、权限检查和安装确认均保持原样。
插件仍可通过已有 `tasks.models`、创建时显式 `route` 和 `tasks.setModel` 管理模型，
使用增量接口前检查 `tasks.capabilities`。

旧客户端不识别该字段时仍显示原卡片。依赖隐藏效果或填写 `minCindyVersion` 前，
应取得正式稳定版或 Beta 的发布证据，不能从 PR 已合入推断支持版本。

## 版本与安装事实

- `schemaVersion: 3` 清单必须声明 `minCindyVersion`；它用于分发和版本选择，不是运行时支持证明。
- 新版 `ghost.json` 的编辑器检查可使用公开版本 v3.15.0 的 [TypeScript 声明](https://raw.githubusercontent.com/makecindy/cindy/main/packages/plugin-protocol/author/v3.15.0/ghost.d.ts) 和 [JSON Schema](https://raw.githubusercontent.com/makecindy/cindy/main/packages/plugin-protocol/author/v3.15.0/ghost.schema.json)。Schema 只校验结构；打包和安装还会检查包内文件、字段引用、字节数和宿主批准。
- Agent 应根据这个插件依赖的清单格式、Host 接口及正式稳定版或 Beta 版发布证据确定
  `minCindyVersion`。仅沿用 v2 包的旧值不一定正确；代码已合入也不等于已发布。
  README 的 `1.2.3` 是占位示例，仓库不规定统一客户端版本下限。
- 当前官方仓 CI 要求新插件和包内容变化的插件使用 v3；描述、图标、包内文档也算
  包内容。根目录的 `LICENSE`、`NOTICE`、`TRADEMARKS.md`、`TRADEMARKS.zh-CN.md`
  随各插件下次发版打包。只改根目录文件或被 `export-ignore` 排除的文件不会自动提审或
  递增版本号。PR 验证仍会测试目录内有变化的插件。
- 官方仓常规更新可以保留源码 `ghost.json.version`。`main` 上的
  [官方打包脚本](../.github/scripts/package-plugin.sh) 会计算递增的 patch 版本并写入归档。
  源码版本不得低于 `main`，明确发布 minor 或 major 时手动填写版本。Server 使用归档内版本。
  XD 仓沿用自己的[升版检查](https://github.com/xindong/cindy-xd-plugin/blob/8b3c37ce4b7f2bbf38fc80dce56bd82152088611/.github/scripts/check-plugin-release-version.sh)。
- 迁移 v3 后，兼容范围从能识别 v3 的客户端开始。
  Server 根据包的最低版本向旧客户端选择兼容历史 release；没有则不展示。若任务
  明确要求给仅支持 v2 的客户端继续发修复包，当前仓库门禁不支持，应说明冲突，
  不可降低版本元数据来绕过，也不可自行修改 CI。
- 仓库校验与发布不授予 Host 权限。安装、更新和能力确认按目标 Host 版本与安装来源
  执行，具体阅读匹配版本的指南。开发工具的“打包”只生成产物，安装需有相应用户请求。
  使用时的 Agent 授权、登录、配置凭证和用户选择目录仍是独立步骤。
- 包内 Manifest 应准确描述插件贡献项和自主 Host 使用；不要另造“市场摘要是实际包
  能力上限”的安装门禁。实际使用按 Host 支持、凭证边界和既有运行时授权处理。

### 安装策略不写在插件包里

- `defaultInstall`、`installAudience`、`visibilityAudience` 是服务端和平台策略字段，不是 `ghost.json` 字段。写进清单会被当作未知扩展保留，但不会触发默认安装或改变可见范围。
- 首次发布默认 `defaultInstall=false`。公开市场的默认安装由具备 `plugin.write` 权限的运营配置；组织插件由组织管理员在企业后台按成员、部门等条件配置。插件包只提供版本和能力，不能决定自己是否默认安装。
- 原官方仓根目录通过 `provisioning.json`（`audience`）配置默认下发的能力**已下线**；合入官方仓的插件默认仅上架市场由用户自选安装。如需申请默认分发，请单独提 [Issue](https://github.com/makecindy/cindy-official-plugins/issues/new)。
- 首次安装会列出插件声明的权限并由用户确认；更新只在权限变多时再次确认，权限未变多的市场更新可静默完成。本地 `.cindy` 不自动更新；`defaultInstall` 下发的受信任安装不弹首次确认。

## 运行时接口：先选择执行边界

`main.js` 是浏览器沙箱，不是 Node，不能直接 `require('node:fs')`、启动 CLI 或绕开
Host 直连外网。以下代码在插件运行时执行；编写插件的 Agent 不需要自身拥有 Cindy 工具。

### 工具调用与完成

Host 下发 `{ type: 'tool-call', tool, args, callId }`。按 `tool` 分派，使用这一次
`callId`，完成所有依赖该调用的操作后只返回一次 `tool-result`。不能持久保存、伪造
或在交卷后复用 `callId`，也不能把权限拒绝改成另一条绕过路径。

```js
cindy.onHostMessage(async function (msg) {
  if (msg.type !== 'tool-call' || msg.tool !== 'hello') return;
  await cindy.send({
    type: 'tool-result', callId: msg.callId, ok: true,
    result: { message: '插件已经正常工作。' }
  });
});
```

失败用 `{ type: 'tool-result', callId, ok: false, errorCode, message }` 返回可行动的
说明，避免裸堆栈、凭证和敏感请求内容。发送、删除等外部副作用在超时后可能已经完成，
应说明“结果未知，请先核对”，不能照搬只读示例自动重试。

### 普通 HTTPS

下列函数在对应 `tool-call` 的处理函数内调用，返回值放进最终 `tool-result.result`；
在处理函数中捕获失败，按上面的格式发送失败回包。
`example.test` 是占位域名，使用前替换为业务实际端点。

```js
async function readRemoteText(msg) {
  const response = await cindy.fetch({
    url: 'https://example.test/info', method: 'GET',
    headers: { Accept: 'text/plain' },
    as: 'text', timeoutMs: 30000, callId: msg.callId
  });
  if (!response.ok) throw new Error(response.message || '请求未完成，请检查网络或授权。');
  // ok 表示 Host 代发成功，不表示远端 HTTP 成功。
  if (response.status < 200 || response.status >= 300) {
    throw new Error('远端服务拒绝了请求，请检查服务状态与账号权限。');
  }
  if (response.truncated) throw new Error('响应过大，请缩小查询范围。');
  return { text: response.body };
}
```

当前在途 Agent 调用的普通 HTTPS 不需预登记域名。Host 仍执行 URL、SSRF、超时和
重定向检查。脱离该调用的自主联网需要 `network` 声明。Host 托管凭证、OAuth、动态
连接也需要对应声明并命中目标 host；`callId` 不授予读取或向任意域名注入凭证的权利。
不要把 token 写入 `headers` 或聊天参数。文本请求的 `body` 是字符串，仅用于支持
请求体的方法；4xx/5xx 也可能返回 `ok: true`，必须检查 `status`。

### 文件操作

| 目标 | 可用操作 | 授权与生命周期 |
|---|---|---|
| `root: 'workdir'` | 仅 `write` | 当前 `callId`，遵循会话权限模式；不需 `fs: true` |
| `root: 'save'` | 仅 `write` | Host 注入的 `args.save_deposit.token`；不需 `fs: true` |
| `root: 'data'` | `write/read/list/delete` | 需 `fs: true`；插件私有目录，卸载回收 |

```js
// 在 tool-call 内、发送 tool-result 前完成。
const written = await cindy.fs({
  op: 'write', root: 'workdir', path: 'output/summary.md',
  content: '# Summary\n', callId: msg.callId
});
if (!written.ok) throw new Error(written.message || '写入未完成，请检查工作目录和授权。');
// 成功字段包含 op、path、bytes；将实际结果交给 Agent。
```

`cindy.fs(options)` 等价于 `cindy.send({ type: 'fs-request', ...options })`。
`path` 是相对路径，不接受绝对路径、`..` 或穿透符号链接；内容默认 UTF-8，二进制可用
`encoding: 'base64'`。会话 workdir 的计划/只读模式会拒绝写入，远程工作区不能当本机
目录写入。保存票据必须真实存在且未过期，不能伪造 token。
读取/删除工作区文件不是把 `workdir` 的 `op` 换掉就能做到，应由既有 Agent 文件工具
或确实需要的 Node worker 完成，并遵守该执行路径的授权和范围。用户持久作品需要
`library` 时保留该能力，不能改存卸载即删的 `data`。

声明 `sessionContext` 后可取得可信的 `args.session_context.workdir` 路径；位置元数据
不授予文件访问权。交给 Node worker 前按 Host §4.13 核对 `workdir_is_local` 和
`workdir_is_read_only`，不能把远程路径当作本机目录或忽略只读状态。

### 随包 Node / CLI

随包代码、CLI 和 stdio MCP 始终需要顶层 `node` 字段，包括当前 Agent 调用的场景。
在现有 Manifest 中加入下面的字段片段，并声明实际工具（例如 `git_version`）。
`entry: 'main.js'` 仍是沙箱入口，`node.entry` 是另一个真实的随包文件。

```json
{
  "node": {
    "entry": "node/worker.cjs",
    "protocol": "json-rpc-stdio",
    "lifecycle": "on-demand"
  }
}
```

下例要求 Git 已安装且在 worker 的 PATH 中可用，仅固定执行 `git --version`，
不拼接用户输入到 shell，不需要额外 Node 依赖。缺少 Git 是环境配置失败，不能回报成功：

```js
// node/worker.cjs：stdout 只写一行一个 JSON-RPC 消息，日志写 stderr。
const readline = require('node:readline');
const { execFile } = require('node:child_process');
const reply = (value) => process.stdout.write(JSON.stringify(value) + '\n');
readline.createInterface({ input: process.stdin }).on('line', (line) => {
  let request;
  try { request = JSON.parse(line); }
  catch { reply({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }); return; }
  if (!request || request.id === undefined) return;
  if (request.method !== 'cli/git-version') {
    reply({ jsonrpc: '2.0', id: request.id, error: { code: -32601, message: 'Method not found' } });
    return;
  }
  execFile('git', ['--version'], { timeout: 5000 }, (error, stdout) => {
    reply(error
      ? { jsonrpc: '2.0', id: request.id, error: { code: -32000, message: 'Git 检查失败，请确认已安装 Git 且 PATH 中可用' } }
      : { jsonrpc: '2.0', id: request.id, result: { version: stdout.trim() } });
  });
});
```

```js
// main.js：完整工具回包示例，Manifest 的 tools 中须有 git_version。
cindy.onHostMessage(async function (msg) {
  if (msg.type !== 'tool-call' || msg.tool !== 'git_version') return;
  let result;
  try {
    result = await cindy.node.request({ method: 'cli/git-version', params: {}, timeoutMs: 10000 });
  } catch {
    result = { ok: false, message: '本地工作进程未返回结果，请检查插件运行状态。' };
  }
  await cindy.send(result.ok
    ? { type: 'tool-result', callId: msg.callId, ok: true, result: result.result }
    : { type: 'tool-result', callId: msg.callId, ok: false,
        errorCode: 'NODE_REQUEST_FAILED', message: result.message });
});
```

Node worker 没有全局 `cindy` 或 Electron IPC；需要 Host 能力时先把结果交回 `main.js`。
`cindy.node.request` 的 `timeoutMs` 为 1000–120000，缺省 30000；可选 `entry` 只能
指向 `node.entries` 声明的额外入口。`mcp-stdio` 沿用同一入口，MCP 初始化由 Host
处理，插件不要自行调用 `initialize`。运行具体 CLI 不需要改客户端注册表，也不存在
本指南要求新增的 `cindy.process.run`。真实外部 CLI 的安装、平台支持和参数安全仍须验证。

`node.childSpawn: true` 开启的是 Host 的 `globalThis.__CINDY_NODE__.spawnEntry`
桥接，只能代启 `node.entry` / `node.entries` 中的 JS 文件。它不是普通
`child_process.execFile` 的开关，上面的 Git 示例不需要它。不能把 `process.execPath`
当作 Node 可执行文件：正式 Cindy 包关闭了 Electron RunAsNode；随包 JS 子进程应走
上述宿主桥接。Node worker 拥有当前系统用户权限，不受浏览器沙箱限制，命令、文件和
网络操作仍应限定在任务要求的范围内。

托管 HTTP 凭证用 `network.secrets[].inject` / `network.connections[].inject`；确需
Worker 使用明文时用 `node.secretBindings` 限定方法和入口，Host 在请求的
`cindy.secrets` 注入，不能通过普通 `params` 传入、缓存、回传或写日志。凭证配置与
业务调用分开，不把“安装成功”等同于“账号已连接”。

### 媒体生成与任务协作

新建图片/视频生成功能时，插件返回业务参数与模型偏好，当前 Agent 调 Cindy Core
`media`，需要把结果交回插件时再显式使用 `ghost_call.attachments`。生成结束不会由
Host 自动回调插件。旧 `cindy-request` 图片/视频生成接口用于存量兼容，不作为新插件
起步路径，完整流程见 Host §4.0.4。

独立 Agent 工作使用目标 Host §4.11 的任务接口与对应声明，使用增量操作前先检查
`cindy.tasks.capabilities()`。`archive({taskId})` 仅归档本插件创建的本机空闲任务，
忙时返回 `TASK_BUSY`。向项目、已有任务或伙伴投递须单独声明并获批 `agent.targets`，
同时声明 `agent.tasks`，不代表插件取得所有任务的归属。较新的任务观察、伙伴接口按
各自发布状态与 Host 检查使用；指南中出现接口不等于已发布稳定支持。

## 校验与交付：Agent 自行完成，不增加作者手工步骤

1. 对照旧声明与源码检查迁移后仍有所有原能力，保留引用的资源、工具参数和四语言
   文案；语义变更是本次需求才调整，不自动删权限来让校验通过。
2. `node scripts/validate-plugin-manifest.mjs ./<目录>` 只校验 JSON/Manifest 形状，
   不检查文件存在、包内容、目标客户端实际支持情况或官方仓全部发布规则。
3. 按贡献指南运行仓库门禁及相关插件测试。可直接使用 PR CI 的验证产物，
   [依赖接入指南](binary-dependencies.zh-CN.md)说明本地开发、迁移与下载步骤。
   若选择本地复现 CI，官方打包脚本
   `.github/scripts/package-plugin.sh <目录> <输出.cindy>` 从已提交的 **HEAD** 归档
   该插件并补入固定的仓库法律文件，不会包含插件目录中的未提交修改。
   [声明的二进制依赖](binary-dependencies.zh-CN.md) 也由该脚本收集进同一个包
   （本地复现依赖收集时需要 Python 3.11+，不开放插件构建钩子）。Forge 本地打包则
   须先准备对应依赖输出，不会下载依赖。禁止递归压缩
   工作目录，避免本地凭证文件混入包中；harness
   打包未提交工作区时必须使用经过审查的显式文件清单。检查每个最终归档只含预期文件、
   没有外层插件目录或凭证；验收证据必须适用于最终提交内容。
4. 运行仓库契约校验与插件自动化测试，并在 PR 说明中附上结果（见
   [审查契约](../.greptile/rules.md)）。全新插件首发或接入新宿主能力时建议在 Cindy
   中冒烟验证，但人工实机测试不再作为常规更新的合并硬门禁——上架审核由合并后的
   Global Plugin Platform 承担。

## 文档与注释的解释边界

运行时示例供任意 harness 直接使用，当前 API 细节查阅
[匹配版本的 Host 参考](#目标宿主参考与能力导航)，不把旧的单文件指南视为完整 SDK。
不要求调用 Forge 或 checkout 客户端。
固定校验器的来源在 `.tests/contracts/plugin-manifest.*.mjs` 文件头；它是生成产物，
不手改，也不是完整 SDK 手册。里面保留的 v2“槽”“安装确认框”等历史注释不能用来
恢复安装授权门禁；当前行为以本文、贡献指南和目标 Host 的实际接口为准。修改文档时
同步中英文，不因纠正文案去更改插件包、Host 行为或新增 CI 限制。

官方仓插件通过 PR 和仓库工作流发布；客户端社区投稿有独立贡献流程，Forge 的
`intent: 'publish'` 面向当前组织。仅打包既不选择这些发布目标，也不会发布插件。

### 设置页与 Agent 同步开放

用户能在设置页改的偏好，Agent 也要能读、能改。新增或修改设置页时：

- 在 `agentSettings` 声明设置分组，用一对 `read_settings` / `update_settings` 工具读写，按 `key` 区分。写入走设置页的同一条保存函数，在同一事务里核对 `revision`，一次更新要么全部生效，要么全部不生效。
- 更新工具标 `approval: "each-call"`。新插件的读取工具可标 `approval: "auto"`；给已发布插件补读取工具时不要写 `approval`，新增的 `auto` 工具会让所有老用户在更新时重新确认授权。
- 保存前核对外部引用，例如模型要在所选位置确实可用；不能保存时返回 `errorCode` 和原因，不改动任何设置。
- 会扩大授权的开关，例如自动合并，Agent 可以读取和关闭，开启仍由用户本人在界面确认。需要确认时返回 `USER_CONFIRMATION_REQUIRED`。
- 密码、令牌和账号连接不放进 `agentSettings`，继续走受保护的连接流程。

`.tests/plugin-contract.test.mjs` 会检查每个设置页。只有登录和凭证的页面登记在 `.tests/fixtures/agent-settings-coverage.json` 的 `connectionOnly`；`pending` 是加入检查时已有的欠账，接入后删除对应条目，不为新插件添加。可参考 `cindy-github` 和 `cindy-gitlab`。

### 当前能力声明与后续同步

以下字段以 [Host `v0.1.216-beta`（`12624c9ee5`）](https://github.com/makecindy/cindy/blob/12624c9ee50777eb64dd33d794fb9673fdd8c2d5/packages/plugin-protocol/src/manifest.ts)（2026-12-30）
及对应运行时参考为来源，用于查找能力；实际可用性仍以目标 Host 为准。

| 能力 | 声明字段 |
| --- | --- |
| 工具审批与启动挂载 | `tools[].approval`（`auto / each-call`）、`tools[].exposure: "startup"` |
| 任务与伙伴协作 | `agent.tasks / hiddenTasks / targets / delegation / observe / companions` |
| 宿主工具组 | `agent.hostTools`，可用组与授权见 [Host 工具参考](https://github.com/makecindy/cindy/blob/12624c9ee50777eb64dd33d794fb9673fdd8c2d5/apps/desktop/resources/system-skills/cindy-plugin-creator/references/plugin-host-tools.md) |
| 界面与导航图标 | `mainView.open / side / multiple / navIcon`、`taskView`、`taskView.remote: true`（需声明 `liveScreen: true`）、`mobile` |
| 配置与使用前置 | `showTaskPreferences`、`setup.requires[].anyOf` |
| 设置页高度 | `settingsHeight`（可选，160–800 px；须与 `settingsHtml` 成对） |
| 介绍与邮件 | `readme`、`mail`、`mailReader` |
| 模型与例行任务事件 | `models.types`、`cindy.models`（`decisions`、`rerank`、`media_request`）、`routineEvents.events`。媒体直调沿用 Host 的模型动作授权 |
| 插件执行引擎 | v3 `harnesses` 声明引擎，`entry` 对应 `node.entries`，通过 `PUT /harnesses` 上报运行可用性；可选 `hostModelRouting`（`protocols` 支持 `openai-responses` / `openai-chat` / `anthropic-messages` / `google-generative-ai`，可选 `providers`）、`standaloneProvider`、`byokModelRelay: { protocol: "anthropic-messages" }`。当前 Host 运行 `acp`。见[引擎参考](https://github.com/makecindy/cindy/blob/12624c9ee50777eb64dd33d794fb9673fdd8c2d5/apps/desktop/resources/system-skills/cindy-plugin-creator/references/plugin-harnesses.md) |
| 表单弹窗 | v3 `form: true` 声明表单能力，由 Host 处理 `form-request` 并返回用户填写结果。见[表单参考](https://github.com/makecindy/cindy/blob/12624c9ee50777eb64dd33d794fb9673fdd8c2d5/apps/desktop/resources/system-skills/cindy-plugin-creator/references/plugin-form-dialog.md) |
| 事件订阅 | `subscribe.topics` 的 `turn`、`session`、`activity`、`message`、`task-state`、`tool-execution`、`native-recovery`、`composer-state` |
| 工具生命周期钩子 | `subscribe.hooks` 的 `will-tool-call`、`did-tool-result` |
| 宿主偏好与界面 | `agent.modelPreferences`、`mainView.preferredIcon`、`mcpApps.ui.resources[].assetRoot / localOnly / browserFeatures / hostFullscreenButton / initialHeight`、`composer.header` 扩展位置 |
| 文件打开 | v3 `fileOpener.extensions` 声明可打开的文件扩展名，需同时声明 `node`。见[文件打开参考](https://github.com/makecindy/cindy/blob/12624c9ee50777eb64dd33d794fb9673fdd8c2d5/apps/desktop/resources/system-skills/cindy-plugin-creator/references/plugin-file-opener.md) |
| 工作目录菜单、状态栏、消息操作与输入区宠物 | `mcpApps.host.contributions` 支持 `workdir.menu`、`statusbar.trailing`、`message.selection`（选中 AI 回复正文浮动操作条），状态栏 `status` / `button` 可选 `remoteSessions: true`（需 `history` 授权）及按钮字号 `fontSize: 12 / 13 / 14`，`message.actions` 工具按钮可选 `messageAccess: "read" \| "append" \| "transform"` 与 `iconOnly: true`；`mcpApps.host.capabilities` 支持 `draft` / `context`；`mcpApps.host.composerPet` 声明聊天输入框互动宠物。见[Host UI 参考](https://github.com/makecindy/cindy/blob/12624c9ee50777eb64dd33d794fb9673fdd8c2d5/apps/desktop/resources/system-skills/cindy-plugin-creator/references/plugin-host-ui.md) |
| 凭证上限、多请求头注入、OAuth 设备码、Scope 参数与公共 Cindy 身份 | `network.secrets` 在 Host 与服务端最多 6 条，`network.secrets[].inject` 支持单对象或 1–4 项数组（同一凭证按各项 `hosts` 注入多个不重复请求头；`oidc-token` 与 `gh-cli` 仍限单对象；本仓固定校验器仍限 4 条与单对象）；`oauth.deviceAuthorizationUrl` 选择设备码登录（仍需 `authorizeUrl` 供旧 Host 使用）；`oauth.scopeParam` 支持 `"scope" \| "user_scope"`（缺省 `"scope"`）；服务端已向试点期官方公共插件开放 `network.secrets[].source: "oidc-token"`（本仓当前合约测试仍禁止声明）。见[网络参考](https://github.com/makecindy/cindy/blob/12624c9ee50777eb64dd33d794fb9673fdd8c2d5/apps/desktop/resources/system-skills/cindy-plugin-creator/references/plugin-network.md) |
| IM 入口 | 启用 `imEntrance` 时需同时声明 `agent.tasks` 与 `agent.targets`；可选 `imEntranceMetadata: { name }`（1–80 字符平台名称） |
| 本地更新 | `githubRelease` 为带 `settingsHtml` 的本地插件指定 GitHub.com 的 `owner/repository` |
| 静态系统提示词 | `systemPrompt`（v3，`scope: "selected-task"`） |
| 事件钩子 | `subscribe.hooks` 的 `will-start-turn`、`will-model-request`、`will-compose-context`、`will-search-memory` |
| 凭证检查 | `network.secrets[].check` |
| 电脑间同步与设备屏幕 | `deviceSync`、`liveScreen` |
| 来源检查 | `agent.checks: true`，可选 `agent.checkSources`（1–16 个小写短名，须同时声明 checks）。不授予工具调用。见[控制点参考](https://github.com/makecindy/cindy/blob/12624c9ee50777eb64dd33d794fb9673fdd8c2d5/apps/desktop/resources/system-skills/cindy-plugin-creator/references/plugin-control-points.md) |
| Node 环境 | `node.inheritEnv: true` 全量继承宿主已有环境；缺省只保留基础环境。见[Node 参考](https://github.com/makecindy/cindy/blob/12624c9ee50777eb64dd33d794fb9673fdd8c2d5/apps/desktop/resources/system-skills/cindy-plugin-creator/references/plugin-node-worker.md) |
| 连接来源 | `network.connections[].source` 缺省 `user`；`glab-cli` 在未添加同域名连接时回退本机 glab 登录。见[网络参考](https://github.com/makecindy/cindy/blob/12624c9ee50777eb64dd33d794fb9673fdd8c2d5/apps/desktop/resources/system-skills/cindy-plugin-creator/references/plugin-network.md) |
| Agent 可见设置 | v3 `agentSettings`：`key`、`scope`（`device` / `account`）、`readTool`，可选 `updateTool`。见[清单参考](https://github.com/makecindy/cindy/blob/12624c9ee50777eb64dd33d794fb9673fdd8c2d5/apps/desktop/resources/system-skills/cindy-plugin-creator/references/plugin-manifest.md) |
| 输入区与任务页 | `composerAction: "inline"`、`concurrency`（`queue` / `replace`）、`visible`、`dynamicItems`，任务视图 `readyWhen: "document-load"`。见[Host UI 参考](https://github.com/makecindy/cindy/blob/12624c9ee50777eb64dd33d794fb9673fdd8c2d5/apps/desktop/resources/system-skills/cindy-plugin-creator/references/plugin-host-ui.md) |

- `subscribe.topics` 增加 `activity`（只提供活动边界元数据）与 `composer-state`（推送本机已有任务的输入区快照，需同时声明 `mcpApps.host.capabilities: ["draft", "context"]`）。服务端按既有事件标识规则接受并原样保留，不按名称过滤。
- `subscribe.defaultOn: true` 让只声明优化节点（`will-model-request`、`did-tool-result`）的插件在安装确认后对本机所有任务生效。Host 新包会拒绝其它取值或节点；服务端发布与官方固定校验器仍把该字段当未知扩展保留，本轮不改为拒收。见[事件订阅参考](https://github.com/makecindy/cindy/blob/12624c9ee50777eb64dd33d794fb9673fdd8c2d5/apps/desktop/resources/system-skills/cindy-plugin-creator/references/plugin-event-subscriptions.md)。
- `tools[].exposure: "startup"` 是 v3 工具的可选声明。Host 在本地任务启动时，将当前工作目录可用、已启用且安装已获批准的插件中对模型可见的工具按具名工具提供；未声明时仍按需发现。市场安装读取包内原始清单。服务端规范化省略该字段，因此仓库发布预检不会仅凭该字段的变化识别到运行内容变化。见[工具参考](https://github.com/makecindy/cindy/blob/12624c9ee50777eb64dd33d794fb9673fdd8c2d5/apps/desktop/resources/system-skills/cindy-plugin-creator/references/plugin-tools.md)。
- `mainView.navIcon` 指定包内 `.svg` 安全相对路径（源文件 ≤64 KiB、清洗后 ≤6144 字节，须有有效 `viewBox` 或正数宽高且清洗后仍有矢量图形；移除脚本与外部引用，拒绝纯嵌入位图；对比度、深色配色与动画仅出提醒）。服务端上传强制 `minCindyVersion >= 0.1.92`；`0.1.92–0.1.171` 客户端会忽略该字段并回退显示系统图标 `mainView.icon`，`v0.1.172` 起渲染自定义导航图标。
- `mcpApps.ui.resources[].initialHeight`、`assetRoot`、`browserFeatures`（`worker` / `wasm`）与 `localOnly` 由 Host 的本地新包校验器检查，读取历史快照时丢弃无效项。服务端上传和官方仓固定校验器保留这些字段。市场包和已安装快照按既有路径读取，Host 渲染页面时忽略无效 `initialHeight` 提示并将其限制在 80–720 CSS 像素；`localOnly` 从 `true` 改为非 `true` 视作权限扩大。见[页面声明参考](https://github.com/makecindy/cindy/blob/12624c9ee50777eb64dd33d794fb9673fdd8c2d5/apps/desktop/resources/system-skills/cindy-plugin-creator/references/plugin-host-ui.md)。
- `harnesses[]` 中 `hostModelRouting.protocols` 支持 `openai-responses`、`openai-chat`、`anthropic-messages`、`google-generative-ai`（`v0.1.172` 起；低于 `0.1.172` 的客户端会静默忽略 `google-generative-ai` 并回退引擎自有账号，不影响安装与运行）。`byokModelRelay: { protocol: "anthropic-messages" }` 启用企业 BYOK 转发；纯 BYOK ACP 桥接插件不出现在成员市场，而由企业 BYOK 供应商绑定按插件 ID 交付，服务端在上传与审核阶段按白名单校验原包。
- `fileOpener` 由 Host 在既有安装批准后使用，仅处理用户从 Cindy 打开的本机文件，插件未处理时交给系统默认应用。本地新包校验要求 Node worker；服务端发布与官方固定校验器透传该字段，Host 读取历史快照时忽略无效声明。
- 工作目录菜单、状态栏右侧槽位（`statusbar.trailing`）、远端会话状态栏扩展（`remoteSessions: true`）、选中回复浮动操作条（`message.selection`）、单条回复读取与扩展动作（`messageAccess` / `iconOnly`）和输入区宠物（`mcpApps.host.composerPet`）由 Host 按授权挂载，旧 Host 忽略不识别的位置或字段；`composerPet` 与 `messageAccess` 在 Host 纳入安装与更新确认。服务端和官方固定校验器保留 `mcpApps.host` 声明（`imEntranceMetadata` 亦按顶层扩展原样保留），状态栏无有效字号时 Host 使用默认字号。
- Host 与服务端允许 `network.secrets` 最多声明 6 条凭证，`network.secrets[].inject` 允许写单对象或 1–4 项数组（同一凭证内请求头名大小写不区分去重，单对象归一化形态不变；`oidc-token` 与 `gh-cli` 仍限单对象）；本仓固定校验快照当前仍限 4 条凭证且 `inject` 只接受单对象。设备码端点（`deviceAuthorizationUrl`）须使用 HTTPS、匹配声明的域名，并与 `tokenBroker`、`brokerBounce` 互斥；`oauth.scopeParam` 仅接受 `"scope"` 或 `"user_scope"` 且不得与 `extraAuthorizeParams` 冲突，`"tokenBroker": "slack"` 面向已验签的公共市场/官方内置 `slack` 插件。服务端发布规范化与官方固定校验器的解析结果省略 `deviceAuthorizationUrl` 与 `scopeParam`，官方打包保留原清单，因此服务端的同版本运行内容预检无法识别仅修改这两个字段的变化。
- 服务端已向试点期官方仓库发布者开放公共插件声明 `network.secrets[].source: "oidc-token"`（公共上传不得同时声明 `source: "login-email"`，`inject.hosts` 不得位于共享托管后缀下，且不得使用保留标识 `mivo-canvas`；令牌含 `ctx` 为 `personal` / `org`，企业身份经企业添加授权时另含已签名的 `org` 与 `orgSlug`）。但本仓当前合约测试（`.tests/plugin-contract.test.mjs`）仍禁止官方插件清单声明 `oidc-token`，在仓内门禁放开前暂不能从本仓发布使用该字段的插件。

- `agent.checks`、`agent.checkSources` 和 `node.inheritEnv` 由 Host 校验类型。服务端发布与历史读取仍把它们当未知扩展保留，因此非布尔值目前也会通过；本轮不改为拒收。
- `network.connections[].source` 在 Host 只接受 `user` / `glab-cli`。服务端发布规范化与官方固定校验器省略该字段，所以只改 `source` 时，同版本运行内容预检识别不到变化。市场安装仍读包内原清单。
- `agentSettings` 由 Host 保留合法项，非法项直接省略且清单仍可通过。服务端原样保留作者写入的对象，包括 Host 会省略的非法项。本轮不改变这个规范化差异。
- `agent.hostTools` 的已知组现包含 `github`。Host 只把已知组变成运行时授权；服务端仍只要求字符串数组，不维护组别白名单。
- 输入区 `composerAction`、`concurrency`、`visible`、`dynamicItems` 和任务视图 `readyWhen` 由 Host 的新包入口校验。服务端与官方固定校验器继续整段保留 `mcpApps.host`，不改为拒收。
服务端将 `cindy-org-*` 保留给平台管理的通用插件。官方仓投稿不能用该前缀新建插件，
存量插件沿用既有 ID。详见[服务端发布契约](https://github.com/xindong/cindy-server/blob/6979dc749a49dba5222044bec9579a51e1458548/docs/plugin-server.md)。

页面资源仍由 `mcpApps.ui` 声明：`resources` 与 `tools` 至少一项非空；只提供页面、
由具名入口打开时可以使用空的 `tools: {}`。
Host v0.1.148 的顶层工具与 UI 工具关联各最多 48 项，页面资源最多 16 项。
官方仓固定校验器仍要求顶层工具最多 16 项。

Host 的 `network.hosts` 支持精确 HTTP(S)/WS(S) origin，可包含非默认端口。
域名模式匹配 HTTPS 默认端口，精确 origin 匹配协议、主机和端口。`mcpApps.ui.resources[].csp` 的 `connectDomains`、`resourceDomains`、`frameDomains`、`baseUriDomains` 也按同一精确 origin 规则匹配；官方仓固定校验器仍只接受域名模式。
官方仓固定校验器仍要求域名模式。运行时请求和凭证规则见
[Host 网络参考](https://github.com/makecindy/cindy/blob/12624c9ee50777eb64dd33d794fb9673fdd8c2d5/apps/desktop/resources/system-skills/cindy-plugin-creator/references/plugin-network.md)。

Host 的资源语言包括 `zh-CN / zh-TW / en / ja / ko / es / fr / de / pt-PT / pt-BR`。
Host 能力与官方仓发布要求分别维护；本文更新不改变本仓现有四语要求、固定校验器、
文件检查或包预算，也不修改插件清单或运行行为。

后续更新先记录目标 Host 提交、对应字段和参考章节，再同步声明类型与中英文说明。
继续保留未知能力扩展，不按当前实现能力增加白名单。若确需改变校验、规范化或旧包
读取，单独列出实际行为差异，不随文档更新替换校验快照。无需新增跨仓构建依赖。

## 同账号设备同步

可选的 `deviceSync: true` 能力使用支持它的宿主中的 `cindy.deviceSync`。
使用前先检测函数是否存在；旧宿主保留本地功能。`status` 列出在线电脑，
`request` 向同一插件（namespace + id）发送有界 JSON；对端收到
`device-sync-request` 消息，在数据实际提交后才调用 `reply`。单个 envelope
最多 64 KiB；超时返回 `SYNC_RESULT_UNKNOWN`，只能在对账后重发幂等操作。
宿主负责加密传输和账号、设备、安装 revision、插件身份绑定；插件负责持久化、
冲突合并与删除标记。需要自动接收时使用 `launch: resident`。
两台电脑都需要实现此 API 的宿主，声明本身不会让已发布客户端获得该能力。
手机仍作为执行电脑的控制端。

通讯录通过每台设备上的显式开关使用此可选能力；其现有最低 Cindy 版本仍可
使用本地资料。同步需要同账号的两台电脑同时在线且均包含新宿主接口，
最终 Host/插件组合仍须在正式稳定版或 Beta 上完成双机验收。

## ACP 插件执行引擎（`harnesses`）实操与上架核对清单

凡提交或更新声明了 `harnesses`（`protocol: "acp"`）的官方执行引擎插件（例如
`cindy-antigravity-acp`、`dsh-acp`），除遵循 Cindy Host 的 `plugin-harnesses.md` 契约外，
上架与更新 PR 应逐项核对以下真实踩坑边界：

1. **退出前刷空 stdout**：外部 CLI 退出时先等待 `agent.stdout` 完整排空再结束入口进程，避免丢失最后一条 JSON-RPC 响应或错误。
2. **远程与跨账号隔离（`remoteWorkspace` / `guestWorkspace`）**：收到 `--cindy-remote-workspace` 时必须只针对本次启动关掉 CLI 自带文件／命令工具（不得改写用户全局配置），关不干净直接非零退出；同时收到 `--cindy-guest-workspace` 时必须隔离分享者的个人配置、技能、自定义命令、记忆、会话列表并关闭自带网页抓取工具。远程场景若外部 CLI 有短 MCP 预载超时，入口预热握手失败必须立即关闭半开流并传播断流。
3. **不虚报协议扩展能力**：只有上游 CLI 真实支持时才在 `initialize` 顶层 `_meta` 声明 `steering`（`injected` / `queued` / `promptRequired`）或 `permissionGate`（每轮带 `turnId`，受限轮次每次工具调用均发 `session/request_permission`）；上游不支持时严禁由入口代为声明。
4. **用量探测节流与探测取消**：实现主 worker `usage` 方法时，应对上游探测做活跃短 TTL + 空闲长冷却的持久化节流并合并在途请求，防止菜单栏、小组件与手机高频刷新打爆限流；模型／配置探测必须设置硬超时并响应桥接取消，升级 CLI 后回收旧安装目录。
5. **多账号目录隔离**：声明 `accounts.methods` 后，收到 `--cindy-account-dir <目录>` 必须严格把登录凭据、写入配置与会话历史隔离在该目录内，失败时报错退出，绝不静默回落到原有登录。
6. **不依赖终端 shell 环境**：入口运行在插件精简 Node 环境中，不继承用户 shell 代理或自定义路径变量；自定义 CLI 路径等设置须由插件设置页显式配置。
