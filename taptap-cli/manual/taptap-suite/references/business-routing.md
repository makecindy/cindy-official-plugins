# 业务 Skill 路由

业务操作必须路由到对应 skill；完整路由表见 `taptap-cli` 主文件的「快速决策」。本文件只在请求横跨多个业务域或路由不确定时做边界消歧，各域流程规则以对应业务 SKILL.md 和共享执行规范为准。

### 跨 skill 边界（防误路由 / 防混淆）

- **成员权限与当前身份**：问当前登录账号可见哪些厂商或游戏，走 `taptap-identity`。问厂商有哪些成员、某人能否给指定游戏改资料或传包，以及添加、移除、改角色或查变更历史，走 [`taptap-member`](taptap-suite/references/taptap-member/MANUAL.md)。
- **资料编辑 ≠ 创建游戏**：还没有 appId、只是要新建游戏时走 `taptap-publish-game`；已有 appId 后要改资料、换包体、提交审核或处理版本生命周期时走 `taptap-app-edit`
- **带包发布**。用户明确要求发布游戏时，已有游戏转 `taptap-app-edit` 核对[发布范围](taptap-suite/references/taptap-app-edit/references/app-edit-audit-and-history.md#发布范围)。唯一构建和目标明确且匹配快捷流程时，用 `app +publish-game` 上传、绑定、提审并在过审后开放。未创建时先走创建流程，保留原意图。询问流程、只上传或自测不触发。
- **H5 试玩包**。离线试玩的制包、上传、预览、扫码自测和提审走 [`taptap-trial`](taptap-suite/references/taptap-trial/MANUAL.md)。完整版包体和玩家测试计划各走原流程。
- **题材预审 ≠ 质检验收**：发行前题材、玩法、奖励的风险自查走 [`taptap-game-content-review`](taptap-suite/references/taptap-game-content-review/MANUAL.md)，先读取证边界；预审只给风险提示与依据，不改变服务端结论，也不承诺过审。
- **本地预览调试 ≠ 云端包体自测二维码**：改完代码尚未上传时，用 `development` 的 `development preview` 启动本机 H5/WebGL 浏览器预览（含安全区检查、日志抓取与画布截屏）或小游戏局域网扫码调试（需开发者中心真实 `miniapp_id` 且手机账号有测试权限）；已上传云端包体要查状态或生成线上自测二维码，走 `package-management` 手册
- **准备上线与提交审核**：按用户请求推进当前准备阶段。用户明确要求提交游戏资料审核时，转 `taptap-app-edit` 处理提审
- **发布状态 ≠ 玩家测试计划**：用户说「开公开测试 / 开放测试 / 小范围邀请测试 / 封闭测试 / 公测 / 封测 / 邀请测试 / 内测」时，一律走 `taptap-test-plan` 建玩家测试计划，**严禁改 `region_flag_*`**——把 `region_flag_*` 改成 `0`/`4` 只会让游戏直接以「正式上线」状态对玩家可见，不是测试。反过来，用户说「正式上线 / 开放试玩 / 提供游玩 / 开放下载」时才走 `taptap-app-edit` 的分发状态。H5 与关卡当前都不能建玩家测试计划，必须显式拦截并只给自测二维码
- **包体管理 ≠ 资料草稿包体切换**：查"包体管理页 / 当前线上包 / Windows 或 H5 包列表 / 云玩或 TapPlay 用哪个包"走 `taptap-package-management`；改资料版本草稿绑定哪个包体走 `taptap-app-edit`
- **包体管理**。本地上传走 `taptap-materials`，版本查询、自测和创建小游戏开发版本走 `taptap-package-management`。上传产物不等于创建版本，创建前须预览并确认。仅当包体库明确要求初始化 Tap 小游戏能力时，先征得用户同意再开通。H5 与小游戏互斥。Spark 包体由 TapTap 制造传入，已有 ready 版本的主包绑定转 `taptap-app-edit`。
- **玩家测试计划 ≠ 包体自测**：创建或管理玩家测试计划（小范围邀请测试 CBT / 公开测试 OBT）、资格批次、激活码、报名用户走 `taptap-test-plan`；查看包体状态或生成可自测版本二维码走 `taptap-package-management`
- **上架资质 ≠ 测试玩家资格**：版号、备案、隐私、防沉迷、AI/IP 等上架要求走 `taptap-qualification`；小范围邀请测试（CBT）/ 公开测试（OBT）的玩家资格、资格批次和激活码走 `taptap-test-plan`
- **素材库收录 ≠ 资料字段写入**：找参考图、收录图片走 `taptap-asset-library`；把图片设为图标、宣传图或截图字段走 `taptap-app-edit`
- **物料上传 ≠ 资料写入或包体绑定**：新版本运营和签到的素材按用途交给对应业务手册上传，无需商店资料编辑权限。游戏资料的目录/zip 或多种本地物料走 `taptap-materials` 盘点和逐项上传；图片和视频再交给 `taptap-app-edit` 写入字段，包体先交给 `taptap-package-management` 查询状态，绑定由 `taptap-app-edit` 按包体槽位契约确认式完成
- **敏感资质页面填写 ≠ CLI 已执行**：资质工具要求人工填写时，只给完整开发者后台链接并等待用户完成；不要调用前端卡片工具或声称已代填
- **数据表现只读**：用户问下载量、PV、转化、订单、评分统计等经营数据时走 `taptap-dashboard-stats`；不要把数据查询结果当作资料字段或版本状态写回
- **商店公开榜单 ≠ 后台排行指标 ≠ 游戏内排行榜配置**：按游戏和平台列出可选榜名、查名次走 `dashboard-stats` 的 `rank list-boards` / `rank app`；后台按日排行指标走 `dashboard-stats get`；配置玩家排行榜、成就、小游戏内购、分享模板、广告、云存档或调试反馈，以及导配置常量、同步测试用户等聚合工作流走 `taptap-game-service`。
- **接入教程 ≠ 资源修改**：接入、性能、联机、构建与排障走 `taptap-development`；实际配置和记录仍在 `taptap-game-service` 或对应业务域。
- **论坛数据统计 ≠ 论坛帖子/回复内容**：论坛访问量、活跃用户、内容发布/删除/移动、按时间区间的全论坛回复新增量、论坛关注与内容总数等统计走 `taptap-dashboard-stats` 的 `get-forum-stats`；某个帖子当前的回复总数（`moment.stat.comments`）、一级回复与子回复内容走 `taptap-community-management`。回复新增量与回复内容不是同一接口、同一口径，不能互相替代
- **活动与公告 ≠ 签到/推送**：详情页与 PC 库上的展示条目（公告、反馈、活动、征稿、置顶、排期、上下线、失效检查）走 `taptap-whats-new`；签到活动的奖励、集卡、奖励图和卡片封面上传、兑换码与提审走 `taptap-game-sign`，站内推送给关注用户走 `taptap-official-message-push`。系统同步类型（签到/礼包/新版本/抽奖）不能通过 `taptap-whats-new` 创建，只能调整排期、置顶和上下线
- **评分统计 ≠ 评价正文**：评分/评价的统计指标、趋势和分布走 `taptap-dashboard-stats`；单条评价的正文、配图、作者和回复走 `taptap-player-feedback`。两者口径不同，不能用对方的数据替代；用户说「好评」时必须先区分是统计口径还是列表筛选口径
- **图集活动 ≠ 素材库 ≠ 公告位**：图集活动、玩家投稿作品、活动页素材与奖品走 `taptap-image-gallery`；检索、收录或生成普通游戏资料素材走 `taptap-asset-library`（materials 手册）；版本更新预约页走 `taptap-new-version`；活动公告位排期、置顶与上下线走 `taptap-whats-new`。
- **预约里程碑 ≠ 签到**：预约里程碑按游戏预约人数配置阶梯奖励（档位、奖励图、提审/撤回）走 `taptap-reserve-milestone`；签到按玩家累计签到天数配置奖励、集卡与兑换码走 `taptap-game-sign`。两者奖励对象、人数口径和配置字段不同，不能互相套用问卷或库存设置
- **玩家评价 ≠ 论坛帖子**：评分/评价的正文、配图、作者和回复走 `taptap-player-feedback`；论坛帖子（动态）的标题、正文、图片、一级回复和子回复走 `taptap-community-management`。两者是不同接口、不同口径，不能互相替代
- **社区内容处置 ≠ CLI 可写**：置顶、加精、沉底、删除都不由 CLI 执行，列表和详情只返回可读状态；论坛域发帖链路和帖子回复链路见 `taptap-community-management`

### 跨 skill 串联（一次任务要换 skill 接力）

- **创建游戏后**。交接游戏和首批物料，用业务名称说明各端当前状态。沿用原目标，未定时再按[创建后推进方式](taptap-suite/references/taptap-app-edit/references/publish-game-creation.md#5-创建后推进方式)选择。资料和分发走 `taptap-app-edit`，资质走 `taptap-qualification`，玩家测试走 `taptap-test-plan`，包体状态与自测走 `taptap-package-management`，参考图片检索和收录走 `taptap-asset-library`；版本更新运营页走 `taptap-new-version`，图集活动走 `taptap-image-gallery`。

- **新版本运营与包体更新分流**：运营详情页、运营活动草稿及其图片、视频和礼包图标上传走 `taptap-new-version`；包体上传和游戏资料版本继续走原对应域。运营内容编辑、审核、发布、排期以及专项礼包配置、重新绑定、导码使用新版本域接口，不复用资料提审命令。
