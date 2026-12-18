<p align="right">
  <strong>简体中文</strong> · <a href="CONTRIBUTING.md">English</a>
</p>

# 贡献指南

感谢你为 Cindy 官方插件贡献代码、文档和反馈。本仓库是官方插件（Ghost）的源码仓，
每个子目录就是一个完整的插件；Cindy 客户端与 Plugin Server 位于独立仓库，不在本仓库的
贡献范围内。

## 开始之前

- 先读[插件设计理念](docs/plugin-design-principles.zh-CN.md)：把插件定位成 Cindy 的
  眼睛（只读工具）、耳朵（静默 `routineEvents`）和手（安全写操作），默认不做自绘
  卡片、多余界面和直接会话推送，把呈现方式与打扰节奏交给 Cindy 和伙伴。
- 先读 [README.zh-CN.md](README.zh-CN.md)：仓库结构、插件清单、审查标准和发布流程
  都以它为准，本指南不重复维护副本。
- 本仓库的源码、校验与发布契约由 `README.zh-CN.md`、本指南、`.tests/contracts/` 中固定
  版本的 Manifest 校验器和打包门禁共同组成正本。无论用哪一种 Agent 或 harness
  创建文件都遵循同一契约；Cindy Forge 命令只是可选捷径。
  Host API 细节从[版本与能力导航](docs/plugin-authoring.zh-CN.md#目标宿主参考与能力导航)
  进入目标版本随包参考。
- 字段映射与具体运行时调用见[插件编写与迁移参考](docs/plugin-authoring.zh-CN.md)。
  执行任务的 Agent 根据现有代码处理适配，作者不需要自行提供迁移步骤。
- 增加 Manifest 字段前先判断谁执行：插件工具是否执行由既有 Agent 授权决定；普通
  HTTPS 与 workdir 操作使用 Host 下发的在途 `callId`，CLI 继续走已有 Node 工作进程。
  具体命令、域名或路径无需预登记；脱离该调用的插件自主 Host 能力须有对应声明。
  随包 Node 入口与 Host 托管凭证即使在工具调用内使用，也仍需显式声明。
- 参与社区时请遵守 [`CODE_OF_CONDUCT.zh-CN.md`](CODE_OF_CONDUCT.zh-CN.md)；普通使用问题见
  [`SUPPORT.zh-CN.md`](SUPPORT.zh-CN.md)。
- 不要提交凭证、令牌、邮箱授权码、OAuth refresh token、个人数据或真实用户邮件内容——
  测试夹具一律用 `example.test`、`git.example.com` 这类占位域名和假 UUID。

## 开发与验证

从 [`README.zh-CN.md` 的「工具无关的快速路径」](README.zh-CN.md#工具无关的快速路径)
开始：

1. 对齐设计与最小能力，确认目标 Host 版本；图标由用户提供，或征得同意后生成。
   再使用普通文件操作在仓库根目录创建新的插件目录。
2. 从文档中的 Manifest v3 与 `main.js` 示例开始。**不要复制本仓现有插件的
   `ghost.json`**：未改动的官方插件可能刻意保留旧 v2 清单。现有源码只能用于参考
   实现方式。
3. 运行 `node scripts/validate-plugin-manifest.mjs ./<插件目录>` 校验 Manifest。
4. 把插件目录的**内容**（不是目录本身）压成 `.cindy` ZIP 包，并从 Cindy 本地插件
   入口导入这一个确切的包。
5. 如果当前 harness 提供 Cindy Forge 命令，可以用它替代手工脚手架/打包步骤；它不会
   改变源码格式和审查契约。安装仍然必须来自用户的明确要求。
   不保留脚手架占位图。官方仓改动通过 PR 发布，客户端社区投稿和组织发布是其它路径，
   不能代替官方插件 PR。
6. 提交官方插件 PR 前，补充 `provisioning.json` 条目，并完成恰好 `zh-CN`、`en`、
   `ja`、`ko` 四份 locale 资源。

大型预编译依赖按[依赖接入指南](docs/binary-dependencies.zh-CN.md)迁移：本地保留输出
调试，Git 只提交源码、声明和许可证，CI 下载并打包。Python 不是本地开发前置条件。
可以先开 Ready PR，从 **Verify pull request** 的 Artifacts 取得测试包（保留 7 天，
未审核，不进入 Platform/OSS）。

**提交后会发生什么：**

- **Verify pull request** 以只读权限运行（不接触发布密钥），校验清单契约、本地化、
  provisioning、改动插件单测与试打包。首次 fork 运行可能需要维护者批准工作流。
- **PR contributor guidance** 保持一条评论提示 DCO 与 fork 运行状态；只读元数据，
  不执行 PR 代码。
- **分级合并（L1 / L2 / L3）**：已有插件的常规迭代（L1，尤其由
  `.github/plugin-owners.json` 登记的维护者或插件 Owner 提交且未扩大边界）在 CI 全绿、
  Greptile 批准且 Codex 无 P0/P1 时直接合并。人工实机测试不再作为合并门禁；上架审核
  在合入后由 Global Plugin Platform 承担。边界变更（L2：新插件、`audience: "all"`、
  权限/域名扩大、未就绪 OAuth/宿主授权）与仓库治理改动（L3）需维护者确认。

完整判定口径见 [审查规则](.greptile/rules.md)。

`.tests/` 下的 `*.test.mjs` 用 Node 内置 test runner 运行，例如：

```bash
node --test .tests/localization.test.mjs
```

`.tests/` 下的 `*.test.ts` 按 vitest 编写，但本仓目前没有接入 vitest（没有根
`package.json`），处于存档状态，接入 runner 之前无法直接运行。

改动任何插件的 `ghost.json` 或 `locales/` 后，**必须**跑一遍
`node --test .tests/localization.test.mjs`——发布流水线会在打包前执行同一份检查，
四语言（`zh-CN` / `en` / `ja` / `ko`）资源不完整会直接拦下整次发布。

CI 还会在本仓检查每份 `ghost.json`，并按 Server / Desktop 交付限制的交集验证最终
`.cindy` 包，包括文本长度、声明文件、安全路径、包大小和条目数。贡献者无需 checkout
其他仓库。

带 Node Worker 的插件（`163-mail`、`icloud-mail`、`qq-mail`）的 `node/worker.cjs` 是
esbuild 产物，不要手改。改 `src/` 后在插件目录里重新构建并把产物一起提交：

```bash
cd 163-mail && npm ci && npm run build
```

如果这次改动引入或升级了内嵌依赖，同步更新该插件目录下的 `THIRD-PARTY-LICENSES.txt`
（列出全部内嵌包、版本和完整许可证文本，双许可要写明选用哪一个）。

`taptap-maker/vendor/taptap-maker/` 是随包分发的官方 `@taptap/maker` npm 包，升级时
整体替换发布内容，不要手改生成的 `dist/maker.js`。

## 提交 Pull Request

1. 从最新的 `main` 创建短生命周期分支，保持一个 PR 只解决一个清晰的问题。
2. PR 标题使用 `<type>(<scope>): <简短描述>`，scope 一般写插件目录名，例如
   `fix(qq-mail): 校验移动结果`。type 取
   `feat` / `fix` / `refactor` / `perf` / `chore` / `docs` / `test` / `revert` /
   `build` / `ci`。
3. **`ghost.json` 的 `version` 不得低于 `main` 上的版本。** 存量插件日常修复或
   优化不再强制在 PR 里手工 bump patch——当 `ghost.json.version` 未变时，
   `.github/scripts/package-plugin.sh` 会在打包阶段按 `main` 提交历史自动计算
   严格递增的 patch 版本写入 `.cindy` 包，避免并行 PR 抢同一版本号。需要显式
   提升 minor / major 版本时再手工修改 `ghost.json.version`。
   同一个改动还必须把现有 v2 清单迁移为 `schemaVersion: 3`：增加
   `minCindyVersion`、移除 `slots`，并用对应顶层字段表达等价能力。按
   [映射表](docs/plugin-authoring.zh-CN.md#manifest-v2-到-v3保留行为转换表达)
   保留 `card`、`sessionContext` 等纯声明能力；仅删除 `slots` 不算完成迁移。`minCindyVersion`
   应填写支持这个具体插件所需 Host 能力与 Manifest 字段的第一个已发布的 Cindy 版本（正式稳定版或 Beta 版）；
   Manifest v3 本身不设置仓库级 Cindy 版本下限。
   未改动的 v2 插件刻意保持原样，禁止批量迁移。
   Plugin Server 按用户当前 Cindy 版本选择最近曾上架的兼容 Release；current 不兼容时
   回退到兼容历史版本，没有兼容历史版本时不展示该插件。
   Desktop 以该 Server 选择为准，不再追加 `minCindyVersion` 二次筛选或安装确认，
   因此必须准确填写这个字段。
   `ghost.json.releaseNotes` 更新摘要**可选，强烈建议在版本更新时填写**。
   作者只需填写一份单语言纯文本原文。译文在市场平台按语言单独录入。
   缺失或留空不阻止校验与发布。
   详见[更新摘要格式和参考提示词](docs/plugin-authoring.zh-CN.md#更新摘要可选强烈建议填写)。
4. 改动工具声明时说明对 Agent 行为的影响，并附上跑过的自动化测试结果；常规更新
   不再把人工实机验证作为合并门禁。若变更第三方 OAuth scope 或依赖未就绪的
   Cindy 本体授权，在 PR 说明中写明 scope、平台批准与宿主发布状态。

每个非草稿 PR 的 **Verify pull request** 会运行 Server/Desktop 交付契约、localization、
provisioning、改动插件的定向测试与实际试打包。请在任务摘要中核对海外提审候选名单。
PR 涉及至少 5 个可发插件时，检查清单会提醒确认，无需回复即可合并。
只有插件自身的随包文件变化才会触发自动提审。全量提审须在 `main` 手动运行并勾选 `publish_all`。

5. Review 完整 diff，确认没有凭证、无关生成文件或误提交的 `node_modules`。
6. 等待 review；不要直接向 `main` 推送。合入后，选中的包会提交到海外 Plugin Platform，
   批准后的 release 才会对兼容客户端可见。国内推包逻辑保持移除。
7. 成对的双语文档必须同 PR 同步：改动 `README.md`、`CONTRIBUTING.md` 或任何有
   `.zh-CN` 对应版本的文档时，两份必须在同一个 PR 内一起更新，反之亦然。只改
   一边的 PR 不予合并。

Bug 修复和小改进直接提 PR（走 L1 快车道）。新插件、新内置供应商和 audience
变更**无需事先开提案等批准**，可直接提交 PR（提案 issue 或 Draft PR 纯属可选），
合并前由维护者按下方标准做 L2 边界确认。

### 准入与受众

按同一标准直接判定。有用但够不上 `all` 时按自选接受，不要搁成个案待决定。

1. `all`（装给所有人）：多数用户受益；开箱即用，无需自备第三方密钥或账号；
   不绑定某一个人或某一个团队的流程；质量稳定。热度或投稿数量本身不能作为
   `all` 的理由。
2. 自选接受（`provisioning.json` 的 audience 为 `{ "emails": [] }`，用户在市场
   自行选择）：有用但小众，或需要用户自己的密钥或账号。
3. 不予接受：非常个人（只服务作者自己的数据、流程或私有服务）；纯演示或示例
   （改放到 `docs/`）；或 Agent 不装插件就能直接完成的事。

`author` 必须是真实作者，不得冒充官方团队。与标准不符是具体审查意见。L2 边界确认
（新插件入仓、受众扩大到 `all`、权限/凭证/自主域名/子进程扩大）以及 L3 仓库治理
改动（`.github/workflows/**`、`.greptile/**`、`AGENTS.md`、
`.github/plugin-owners.json`、放宽 `.tests/` 门禁、重命名或删除已发布插件）须在
合并前取得维护者确认或批准。

## 贡献的许可与署名（DCO）

本仓库使用 [Apache-2.0](LICENSE) 许可证。按照其第 5 条，你有意提交到本仓库的任何
贡献，默认按 Apache-2.0 的条款并入并对外分发，无需额外签署 CLA。

我们要求每个 commit 通过 [Developer Certificate of Origin](https://developercertificate.org/)
声明来源合法（DCO 1.1 全文见仓库根的 [`DCO`](DCO) 文件）：提交时使用 `git commit -s`，
在 commit message 末尾生成 `Signed-off-by: 你的名字 <你的邮箱>` 行，表示你有权按上述
条款提交这份贡献。签名里的**名字和邮箱都**必须与该 commit 的 author（或 committer）
一致——这一行是本人声明，不能替别人签。请不要提交你无权授权的代码（例如未经许可
复制的专有代码）。

PR 上的 **DCO check**（[DCO GitHub App](https://github.com/apps/dco)）会校验这个 PR
的每个 commit，merge commit 与 bot 提交豁免，不追溯 DCO 生效前的历史提交。本地可以
提前自查每个 commit 的 author 与签名是否对得上：

```bash
git log origin/main..HEAD --format='%h %an <%ae>%n  %(trailers:key=Signed-off-by,valueonly)'
```

漏签时补签：

```bash
# 只有最新一个 commit 漏签
git commit --amend -s --no-edit

# 多个 commit 漏签（<base> 用 PR 的 base commit）
git rebase --signoff <base>

# 改完后更新 PR
git push --force-with-lease
```

如果不想改写历史（例如 PR 上已经有想保留的 review 讨论），可以改推一个
**remediation commit**：正文里包含下面这行原样格式，其中 sha 是被补签 commit 的完整
40 位 sha，并且这个 commit 自己也要带签名。

```text
I, 你的名字 <你的邮箱>, hereby add my Signed-off-by to this commit: <40 位完整 sha>

Signed-off-by: 你的名字 <你的邮箱>
```

两个 commit 的 author 以及这行里的名字、邮箱必须完全一致。替别人的 commit 补签用：

```text
On behalf of 原作者 <原作者邮箱>, I, 你的名字 <你的邮箱>, hereby add my Signed-off-by to this commit: <40 位完整 sha>

Signed-off-by: 你的名字 <你的邮箱>
```

`git commit` 本身没有「自动签名」的配置项（`format.signOff` 只作用于
`git format-patch` / `git am`），所以要么每次带 `-s`，要么自己装一个
`prepare-commit-msg` hook。

## 安全问题

### 预编译依赖

使用 [binary-dependencies.json](docs/binary-dependencies.zh-CN.md) 按需收集大依赖，
小二进制仍可直接入仓，不接受自定义构建钩子。每个插件直接入仓的二进制按所有平台
合计，上限 10 MiB。新插件或新增/修改二进制时触发检查；仅改代码/文档或删除二进制
不强制迁移存量文件。两条路径均保留许可证、来源审查和总包大小要求。依赖声明
变化必须提升插件版本，核对来源、哈希和再分发许可证；仅实际权限/信任边界扩大
或证据不足时转维护者，普通维护更新可自动审查。
`node --test .tests/binary-dependencies.test.mjs` 运行离线打包回归；
PR CI 还会对实际改动的插件试打包。下载、打包与 OIDC 发布分属不同 job。

不要在公开 issue、PR 或讨论中披露漏洞、凭证或可利用细节。请按
[SECURITY.zh-CN.md](SECURITY.zh-CN.md) 的流程私下报告。英文版见
[SECURITY.md](SECURITY.md)。
