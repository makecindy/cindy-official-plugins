# TapTap CLI 插件:H5 试玩(trial)

玩家先看游戏自动演示,第一次点按或拖动就能接手当前这一局。开发者可以把国内 H5 小游戏的一段玩法做成离线 ZIP,预览、扫码自测后单独提审。审核通过会替换线上试玩包,完整版不变。只问玩法时直接介绍,无需登录。管理完整版请用 [packages 手册](taptap-suite/references/taptap-package-management/MANUAL.md)。

操作前读[共享执行规范](taptap-suite/references/shared-execution.md),沿用已知的游戏、文件和授权。只执行用户要求的步骤。

## 快速决策

| 用户想做什么 | 从哪一步开始,交付什么 |
| --- | --- |
| 把 HTML 或构建目录做成试玩 | 按[游戏接入](taptap-suite/references/taptap-trial/references/integration.md)准备演示和接管,制包、验包后交付 ZIP 和摘要 |
| 已有试玩 ZIP,想看效果 | 直接验包并本地预览,报告实际玩到哪一步,无需重打或上传 |
| 上传试玩包 | 验包后用 `upload-package` 更新草稿,回读核对摘要,停在草稿 |
| 给我自测二维码 | 用 `get-status` 找到目标草稿、待审包或线上包,再用 `+test-qr-code` 交付 PNG。找不到对应包时说明缺项,不自动上传 |
| 提审或撤回 | 只提交扫码自测通过的同一份草稿,或撤回指定的待审记录。操作后回读状态 |
| 查进度、上次为何被驳回、哪版已上线 | 只查 `get-status`。按最近一次审核的 `review_status` 和 `reject_reason` 说明结果,单独核对 `live` |

## 本地制包与预览

沿用工程配置或上次制包记录中的项目标识,版本取本次试玩构建号。首次制包可自定稳定标识,格式为 `h5_` 加 1–48 个小写字母、数字、下划线或连字符。版本用 `x.y.z`。将 `<buildDir>` 换成实际构建目录,如 `./dist`。下例始终使用同一份 `trial.zip`。

```text
call_tool(name:"trial pack", args:{_positional:["<buildDir>"], project:"h5_demo", version:"1.0.0", output:"trial.zip", json:true})
call_tool(name:"trial verify", args:{_positional:["trial.zip"], json:true})
call_tool(name:"trial preview", args:{_positional:["trial.zip"]})
```

从制包或验包结果的 `data.sha256` 取完整摘要。已有预期摘要时,验包加 `sha256:"<sha256>"`。打开预览打印的本机地址,检查离线加载、自动演示、首次操作接管、结算与重玩,Ctrl+C 退出。进入完整版的真实跳转要扫码验证。

`trial preview` 是阻塞式本机预览,会一直运行到 Ctrl+C;经本插件调用会占用一次调用直到超时结束,拿不到中途地址。需要人工试玩时,说明这是本机只读预览,请用户在本机终端执行 `taptap-cli trial preview trial.zip` 后访问打印的地址;或先按 `trial verify` 交付摘要并说明本地预览尚未验证。

## 上传、自测与审核

仅限已发布的国内 H5 小游戏,需应用资料更新权限。先查 `call_tool(name:"trial", args:{_help:true})`,按子命令帮助核对参数。以下调用均带 `developer_id` / `app_id`。当前环境没有远程命令时只做本地步骤。

先用 `get-status` 查目标应用,在 `data.result` 中核对草稿 `draft`、最近提审包 `review` 和线上包 `live`。同名或同版本的 ZIP 也要按 SHA-256 区分。

| 子命令 | 调用 | 核对结果 |
| --- | --- | --- |
| `get-status` | `call_tool(name:"trial get-status", args:{developer_id, app_id})` | 核对 `draft` / `review` / `live` 及各自 `sha256` |
| `upload-package` | `call_tool(name:"trial upload-package", args:{developer_id, app_id, data:{file:"trial.zip"}, idempotency_key, dry_run:true})` | 只替换草稿,`draft.sha256` 须与本地一致。待审期间也可上传新草稿 |
| `+test-qr-code` | `call_tool(name:"trial +test-qr-code", args:{developer_id, app_id, sha256:"<sha256>", output:"trial.png", json:true})` | 只用匹配的草稿、待审包或线上包。用支持 H5 试玩的 TapTap 客户端扫码,未审核的码不要公开 |
| `submit` | `call_tool(name:"trial submit", args:{developer_id, app_id, data:{sha256:"<sha256>"}, idempotency_key, dry_run:true})` | 自测摘要与当前草稿一致才提交。核对 `review.sha256` 和 `review_id`,草稿变更须重新自测 |
| `withdraw` | `call_tool(name:"trial withdraw", args:{developer_id, app_id, data:{review_id:"<reviewId>"}, idempotency_key, dry_run:true})` | 仅撤回指定的 `pending` 记录,保留线上包和更新的草稿。没有新草稿时恢复撤回的包 |

上传、提审、撤回各用一个新的 `idempotency_key`。先用 `dry_run:true` 展示目标和影响,用户明确确认后沿用参数和幂等键,将 `dry_run:true` 换成 `yes:true`。上传预演不传 `sha256`。核对预演返回的 `data.request.trial.sha256` 与验包摘要一致后,确认上传时加 `sha256:"<sha256>"`。每次写后用 `get-status` 回读。结果不确定时先查状态,同一操作重试沿用原键。

## 面向用户的回复

交付实际 ZIP 或二维码图片,说明游戏、试玩版本、摘要和已验证的步骤。验包通过后仍需实玩才能说本地预览通过。出码后须有该包的扫码实测结果才能说自测通过。按回读结果说明草稿已上传、已提审(附审核 ID)或已上线。`approved` 后核对 `live.sha256` 与目标包一致再确认上线。`rejected` 时给出原因,原线上包保留。
