---
name: webxr-author
description: 用自然语言新建或修改 WebXR 教学场景、游戏及已有作品。负责选择起点、组合专业 Skill、保存或撤销源码修改、交付预览，以及将已上线作品投稿到妙趣象 WebXR 社区目录。
---

# 创作 WebXR 作品

用户要向妙趣象 WebXR 社区目录投稿、更新作品信息或查询收录进度时，直接使用[社区收录 Skill](specialists/webxr-community-submission/SKILL.md)。投稿可从公开 HTTPS 地址开始，查进度可从 PR 链接开始，两者都可在普通对话中进行。

先确定体验者进场后要做什么。新作品先走通一次「看见 → 指向 → 确认 → 返回」，再扩充内容。修改现有作品时保留原有玩法、表达、启动方式和用户的改动。

## 建立作品

先辨认当前作品目录、入口和构建方式。新作品在独立目录选合适的可运行模板。只需摆物体、点选并显示说明时，可用[随包的最小点选样板](references/starter.md)。先打开所选模板确认起点，再按用户需求修改。

## 按任务组合

在当前会话的可用技能列表按名称读取需要的 Skill。直接使用本套源码时，可从 `skills/` 中相应的同名目录读取各自的 `SKILL.md`。美术、制作和 HTTPS 部署 Skill 随安装版放在创作 Skill 的 `specialists/` 中，可从本 Skill 的目录相对读取。

| 什么时候使用 | Skill | 这一项要确定的结果 |
| --- | --- | --- |
| 要安排入场视图、移动沙盘、对齐地面、改背景或解决面板被裁切 | `webxr-layout` | 入场与取景、世界和局部坐标、玩法面、地面与控件锚点 |
| 要新增或修复导航、按钮、选择、落点、返回和退出 | `webxr-interaction` | 输入目标、可见反馈、状态变化和返回规则。沿用作品的空间与坐标约定 |
| 要交付改动、复查问题或验收已有作品 | `webxr-verify` | 当前版本的可复现结果及网页、模拟 XR、实体眼镜的证据范围 |

对画面品质、素材制作或跨设备发布有要求时，再选下列专业 Skill。

| 什么时候使用 | Skill | 这一项要确定的结果 |
| --- | --- | --- |
| 要做完整的视觉方向、材质光照、空间标牌及动作反馈 | `webxr-art-direction`，安装版 `specialists/webxr-art-direction/SKILL.md` | 一个在实际运行中可审阅的画面片段和同条件对照 |
| 要制作或精修可编辑的三维模型、材质和动作 | `webxr-production`，安装版 `specialists/webxr-production/SKILL.md` | 可复现资源、实际运行集成及资源检查 |
| 要准备 HTTPS 发布，或在 Quest、PICO 等 VR/AR 设备的浏览器试玩 | `webxr-https`，安装版 `specialists/webxr-https/SKILL.md` | 可复制的静态发布目录、用户操作的部署步骤及设备上的验收方式 |

新建沙盘时，按需要组合空间、交互、美术、制作和验收。只修点选偏差时，通常用交互和验收。只调整沙盘高度时，通常用空间布局和验收。用词、贴图等局部改动从受影响的结果选择验收范围。

## 工程修改、预览与撤销

局域网分享收集入口网页直接引用的文件、可解析的模块和样式依赖。运行时按名称加载的额外公开素材放在工程的 `public/` 目录，并让作品使用对应路径。该目录会整体随局域网分享发送，私人文件保存在其他位置。

环境提供本地工程工具时，编辑前调用 `project/checkpoint` 并保存本轮 ID，编辑完成后用 `project/seal` 封存，再调用 `project/build` 和 `preview/start`。读取 `project/diagnostics` 时核对构建版本，浏览器报错归属于实际打开的版本。用户要求撤销时，把本轮 ID 交给 `project/undo`。冲突说明文件在封存后再次变化，应把具体情况告诉用户并保留其编辑。

在 Cindy 的妙趣象插件中，通过 `project_action` 的 `operation` 调用 `checkpoint`、`seal`、`build_preview`、`diagnostics`、`undo`、`status`。`build_preview` 打开右侧电脑预览。用户明确要求在 Windows 上连接的兼容眼镜中试玩时，用 `glasses_preview` 将本次构建交给妙趣象 XR 浏览器，并提示用户在网页点击「进入 XR」。交接结果以实际回执为准。使用 Quest、PICO 等设备浏览器时，按 `webxr-https` 准备用户自行发布的作品地址。

单独设计或评审时可以直接使用相应专业 Skill。交付源码改动时，用当前构建验证受影响的网页和 XR 路径，再给用户可点击的试玩入口和一句能复现变化的操作提示。
