# 技术设计：手游网络场景与证据报告

状态：首期范围已获用户确认；以下记录最终本地实现与边界。

## 入口与架构

扩展现有 `cindy-simulator`，只支持插件自己的 Android 模拟器。设备、App、截图、文字等待与日志复用现有 core 分发；场景不安装／卸载、擦除、创建设备，不改变宿主网络。

- Agent：`device action=scenario scenarioAction=presets|list|get|save|import|export|devices|preview|execute|reports|report`。清单已用满 16 个工具，复用 device 分组，保留全部旧工具。
- 设置：同源 `scenarios.html` 懒加载面板，浏览／编辑／排序步骤、导入、预览、确认、查看及导出报告。
- 页面用 BroadcastChannel 与逻辑页握手；只有 readiness ping 重试，实际请求只发一次，不另建 HTTP 服务。
- 普通插件页下载被 Host 拦截。因此首期导出为可全选复制的 JSON 文本，导入接受粘贴 JSON；不声称已保存文件，不增加 picker／Library／文件系统权限。
- 草稿与报告存于插件私有 `BaguetteCindy/scenarios-data/scenarios`，不自动写项目或 Git。

## 数据格式

可移植 JSON 只含 `schemaVersion:1`、`name`、`platform:"android"`、可选 `bundleId`／`description` 和 `steps`。本机草稿的 UUID、hash、修改时间与运行证据不进入场景导出。

上限：128 KiB、24 步、名称 64 字符、包名 100 字符、说明 500 字符。固定步骤：

- `network {profile}`：已有命名档位或有限 `{bandwidth,latency}`；不支持任意 packet loss。
- `launch {bundleId}`：`relaunch:false,showViewer:false`，不强停旧进程。
- `wait_text {text,timeout}`：文字最多 160 字符，等待 1–30 秒，附图由原等待实现处理。
- `screenshot`：由设备层生成私有截图，不接收路径。
- `logs {bundleId,last_seconds,level}`：5–300 秒，固定日志级别，只查选中包当前精确 PID。
- `checkpoint {prompt}`：人工检查，标为待判断并停止后续测试步骤。

未知字段／动作、命令、脚本、路径或 URL 参数均拒绝。所有 launch/logs 必须匹配选中的包名。两个预设为弱网登录与断网重连；用户替换示例包名、文字条件并准备游戏会话，不自动填写登录凭证。

## 预检与确认

预检读取真实 runtime 的任务注解，要求精确设备 UUID、Android、Booted、thisTaskActive、activeTasks===1，且无并发操作／观察。检查目标包已安装，读取无线开关。预览 hash 包括任务、设备、完整步骤、App 版本／可用 fingerprint、初始无线开关和恢复计划。

逻辑页的页面／Agent 入口共用字段白名单。执行先生成新预览，再调用 `cindy.confirm`；300 字符内优先显示完整设备 UUID、包名与恢复边界。只有原生确认返回同意后，逻辑页才加入内部 `_scenarioConfirmed` 标记。用户输入的批准字段和任务身份不转发。runtime 不接受单独 `confirmed`，在锁内重新预检 hash。确认期间切任务、改草稿、App／无线状态变化均拒绝。

## 执行与恢复

先规范化设备 ID，再取得已有设备锁；整个运行及恢复期间阻止并发变更和闲置清理。固定步骤直接调 core，避免重入自己的 runtime 锁；每一步重新检查当前任务活动，恢复不受后来新增任务活动阻挡。

步骤严格串行，分别记录参数、时间、status、not_executed／executed／unknown。错误、不确定、观察不足或人工判断立即停止；余下步骤记录为 not_run，不自动重放。文字未匹配是断言失败，观察故障是待判断，空日志或无 PID 不构成业务通过。

Android emulator 的速度／延迟无法可靠读回，历史插件档位也不证明当前状态。因此每次网络测试都要求明确接受：finally 恢复全速／无延迟，并开启 Wi-Fi 和移动数据，即使开始前开关关闭。只在网络变更已尝试（含部分／未知失败）时恢复，单独启动失败不触发网络修改。预检及普通观测不写网络。

110 秒 worker 预算内预留 30 秒用于恢复和报告，恢复使用独立截止时间。恢复中每个固定字段有短预算，控制台失败仍尝试后续无线启用命令；不重试已发命令。无线开关读回独立记录，shapingVerified 始终为 false，exactOriginalRestored 为 false。无法保证全流量弱网等价、原样恢复或被强杀后的清理。

## 草稿、证据与报告

草稿更新串行、原子写入、名称冲突拒绝，显式 replaceId 才能更新；最多 500 草稿。损坏记录不会当作空记录覆盖。

报告包含场景版本／摘要、完整预览计划、目标设备／系统／App、时间线、步骤参数及执行归属、断言、截图路径、有限日志与独立恢复结果。截图由原设备层生成，报告 JSON 不打包图片字节。日志最多 120 行、每行 800 字符，保留底层最近 3000 条／当前 PID 限制、时间窗、截断及错误，不扩大到无关设备日志。

报告用插件生成的 runId 命名，仅接受 UUID 读取，无任意输出路径。文件权限 0600，目录 0700；保存失败保留完整内存结果和 reportError，不据此重跑。报告文件 hash 按实际字节计算。最近报告入口最多返回 100 条。导出报告文本之前提示游戏文字、日志、本机路径可能含隐私；导出场景不夹带这些证据。

`passed` 只说明配置的文字断言通过；人工检查、缺失证据、纯截图／日志运行均为 needs_review。恢复结果单独判断，不把执行命令成功冒充游戏验收成功。

## 验证与后续

自动化覆盖 schema、并发草稿、预检零写入、真实任务注解、规范化锁、确认取消／过期、未知停止、恢复保留预算／部分失败、范围日志、报告写盘失败／hash／路径、实际 Agent 与页面桥接、编辑器握手和文本导出。运行完整模拟器测试、仓库门禁、清单验证和本地打包；审阅实际 diff 和相关 GitHub 反馈。不用设备手测作合并门槛，也不宣称已有真实手游端到端验收。

首期不做权限／首次启动、切后台恢复、动作录制、引擎 SDK、云同步、真实性能采集或 FPS／耗电／温度指标。后续按已确认优先级推进。
