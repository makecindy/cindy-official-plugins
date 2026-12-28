'use strict';

// Single source of truth for WebXR authoring, layout, interaction, art direction,
// automated verification, HTTPS publishing, and community catalog submission.
const GUIDE_TOPICS = {
  core: {
    title: 'WebXR 创作总则与工程流程',
    content: [
      '# WebXR 创作总则与工程流程',
      '',
      '## 标准工作流',
      '1. 新建作品：`init_scene`（推荐 `template: "sandbox"` 通用互动沙盘基座，或 `blank` 最小骨架）。',
      '2. 改动前存档：`manage_scene({ action: "checkpoint" })` 保存可回滚快照。',
      '3. 编辑源码：保持纯静态 ES Module 结构，使用相对路径引用本地资源与 `./vendor/three.module.min.js`，避免引入破坏离线或 HTTPS 子路径加载的绝对路径。',
      '4. 静态检查与构建：`check_scene` 执行结构校验与 `esbuild` 打包，修复所有错误后再继续。',
      '5. 自动视觉与交互复验：`verify_scene` 通过本机无头 Chrome/Edge 抓图并检测 console/pageerror、可见性与点选反馈，结合回传截图检查画面构图与可读性。',
      '6. 交付作品时，用相同的 dir 调用 `preview_scene` 打开右侧栏。返回 card 为 created 或 existing 时，可告诉用户从对话里的作品卡重新打开 XR Studio。后续构建自动刷新。确认后调用 `manage_scene({ action: "seal", checkpointId })`。',
      '7. 多端交付：`deliver_scene` 支持 Windows 雷鸟眼镜试玩（`glasses`）、同网分享（`lan_start`）、自管 HTTPS 静态包导出（`export`）与社区投稿预检（`community_check`）。',
    ].join('\n'),
  },
  layout: {
    title: 'WebXR 空间布局与运行时 FOV 适配',
    content: [
      '# WebXR 空间布局与运行时 FOV 适配',
      '',
      '## 入场位置与取景',
      '- 用首个有效 XR 姿态确定入场眼位；沙盘摆定后保持在场景中，体验者可自由转头观察。',
      '- 桌面可用斜俯视相机，XR 必须使用平台真实视图、投影与视口构图；避免照搬桌面俯角导致裁切前沿。',
      '- 用各有效视图自己的投影和视口核对主体、首个操作与退出入口，边缘留出安全余量。',
      '',
      '## 运行时视场适配与滚轮调距（硬规则）',
      '- **所有设备（含 Gemini 与其他眼镜）一律从首个有效 XR 帧读取每个有效视图的 `XRView.projectionMatrix` 与视图姿态**，按实际视口筛掉空视图。验收用的 45° 参考条件仅用于模拟测试，绝不参与运行时硬编码。',
      '- 为一起移动的主体与关键空间面板计算三维包围盒（排除远景与无限地面），联立各有效视图投影矩阵与裁剪平面，解算允许距离区间 `[near, far]`。',
      '- 推荐起步档位：`preferred = min(limit, near * 1.12)`、`far = min(limit, preferred * 1.30)`。支持滚轮及映射摇杆在三档之间连续限位调距；调距后更新世界矩阵与拾取矩阵，退出 XR 后恢复网页原摆位。',
      '',
      '## 坐标、地面与可读性',
      '- WebXR 参考空间单位为米，+Y 向上，-Z 向前；沙盘布局与落点优先使用沙盘局部坐标。',
      '- 贴地场景优先申请 `local-floor`（地面 Y=0）；若回退 `local`，记录地面来源并以参考眼高换算。先应用缩放和倾斜，再以底座几何最低点对齐地面。',
      '- 引导、反馈与退出控件在 XR 中必须位于可见的空间场景内，进出 XR 后核对背景、界面与视图恢复。',
    ].join('\n'),
  },
  interaction: {
    title: 'WebXR 交互设计、射线与状态恢复',
    content: [
      '# WebXR 交互设计、射线与状态恢复',
      '',
      '## 指向、选择与反馈',
      '- 桌面使用画布内鼠标坐标，XR 使用输入源的 `targetRaySpace`，头部运动仅用于观察。核心操作支持单次 `select`。',
      '- 光点、悬停与 `select` 必须共用同一套命中规则；每次输入只分发给一个目标，UI 命中后消费动作。',
      '- **视野外射线提示**：有效射线末端离开所有有效 XR 视图时，在对应视野边缘留隙显示指向末端的方向箭头；末端回到任一有效视图时隐藏箭头并恢复正常反馈。',
      '- 放置类操作先展示经边界约束、吸附与避让后的预览落点，再按同一结果提交；非法位置保留已有布置与手中物件。',
      '',
      '## 导航、返回与会话生命周期',
      '- 让体验者通过明确动作进入沉浸模式；普通网页可独立游玩，XR 不可用或请求被拒时给出明确原因。',
      '- 按层级提供可点选的返回上级、回主场景和「退出 XR」入口，并在退出 XR 或输入中断时清理悬停/临时状态、恢复桌面视图与可再次进入能力。',
    ].join('\n'),
  },
  art: {
    title: 'WebXR 美术方向与空间可读性',
    content: [
      '# WebXR 美术方向与空间可读性',
      '',
      '- 先写清一句画面目标与一个首屏动作，优先完成一个高质量核心片段（主体 + 承托底座 + 空间面板 + 一条可点选路径），精修后再扩展。',
      '- 用真实三维几何建立清晰剪影与空间层次；用主光塑造形体、补光/轮廓光拉开材质粗糙度与明暗对比，选中反馈比装饰更鲜明。',
      '- 标牌、徽记与可点区域保持统一配色与形状语义；视场吃紧时优先调布局、边缘留白与字号，确保在模拟与眼镜中都清晰可读。',
    ].join('\n'),
  },
  verify: {
    title: 'WebXR 自动化复验与实机边界',
    content: [
      '# WebXR 自动化复验与实机边界',
      '',
      '## 自动化复验（verify_scene）',
      '- 每次实质性修改后运行 `check_scene` 与 `verify_scene`。',
      '- `verify_scene` 检查浏览器报错、请求失败和可见画布区域的像素差异。有交互探针时检查目标点选反馈。核对 `passed`、`interactionCheck`、`simulation` 和截图回传结果。模拟使用 45° 垂直视野和 64 mm 眼距检查近、中、远三个距离，不能证明真实 XR 投影无裁切。没有模拟数据时只能检查方形视口构图。',
      '',
      '## 实机与模拟边界声明',
      '- 分别记录**桌面网页**、**模拟单/双视图 XR**与**实体眼镜/头显**的实际验证范围，不得把浏览器模拟结果冒充实体设备验收。',
      '- 实体设备的可读性、舒适度、透视环境光表现与实际输入需在目标设备（如 Windows 妙趣象 XR 浏览器连接雷鸟眼镜，或 Quest/PICO 打开 HTTPS 地址）复核并记录型号与构建版本。',
    ].join('\n'),
  },
  https: {
    title: '跨设备 HTTPS 自托管部署',
    content: [
      '# 跨设备 HTTPS 自托管部署（Quest / PICO / 兼容设备）',
      '',
      '1. 使用默认导出位置，或将 outDir 指向空目录或新目录。运行 `deliver_scene({ action: "export" })` 导出仅包含运行所需公开文件的静态发布目录（不含 `.webxr/`、工程历史或本地配置）。',
      '2. 核对所有脚本、样式、模型与纹理均使用相对路径或可公开访问的 HTTPS 链接，无混合内容（`http://`）或失效路径。',
      '3. 由作者上传至任意 HTTPS 静态托管（如 Cloudflare Pages Direct Upload、GitHub Pages 或自有 Caddy/Nginx HTTPS 站点）。',
      '4. 在 Quest、PICO 等设备内置 WebXR 浏览器打开该 HTTPS 地址，分别验收「网页正常加载」与「点击进入 XR 后点选目标并正常退出」。',
    ].join('\n'),
  },
  community: {
    title: '妙趣象 WebXR 社区目录投稿',
    content: [
      '# 妙趣象 WebXR 社区目录投稿',
      '',
      '- 上游仓库：`miaoquxiang/webxr-community-catalog`（投稿前以仓库内 `CONTRIBUTING.md` 为准）。',
      '- 作者先完成公开 HTTPS 部署，运行 `deliver_scene({ action: "community_check" })` 离线检查构建和网址格式。publicReachability 为 not_checked 表示未验证公网可达性。投稿前需另从外部网络打开 HTTPS 入口，确认作品加载成功。',
      '- 新投稿需准备 `sites/<publisher>/<site>/site.json` 与 `sites/<publisher>/<site>/items/<item>.json`，包含中英文标题（<=100 字符）和简介（<=500 字符），未实测设备留空 `compatibility.testedOn`。',
      '- 向作者展示将公开的文件与 PR 草稿并获明确确认后再提交 PR；合并后从公开 `catalog.json` 与 `translations.en.json` 回读核对收录状态。',
    ].join('\n'),
  },
};

function listTopics() {
  return Object.entries(GUIDE_TOPICS).map(([topic, item]) => ({ topic, title: item.title }));
}

function getGuide(topic = 'core') {
  const key = typeof topic === 'string' && topic.trim() ? topic.trim().toLowerCase() : 'core';
  if (key === 'all') {
    return {
      topic: 'all',
      topics: listTopics(),
      content: Object.values(GUIDE_TOPICS).map(item => item.content).join('\n\n---\n\n'),
    };
  }
  if (!Object.hasOwn(GUIDE_TOPICS, key)) {
    return {
      topic: 'core',
      warning: `未知主题 "${topic}"，已返回 core 指南。可用主题：${Object.keys(GUIDE_TOPICS).join(', ')}, all`,
      topics: listTopics(),
      content: GUIDE_TOPICS.core.content,
    };
  }
  return {
    topic: key,
    title: GUIDE_TOPICS[key].title,
    topics: listTopics(),
    content: GUIDE_TOPICS[key].content,
  };
}

function generateProjectAgentsMd({ title = 'WebXR 互动作品', template = 'sandbox' } = {}) {
  return [
    `# ${title} — WebXR 作品开发约定`,
    '',
    `本作品基于妙趣象 WebXR \`${template}\` 基座初始化，遵循纯静态 ES Module 结构，可直接部署至任意 HTTPS 静态站点并在 Quest、PICO 或兼容眼镜的 WebXR 浏览器中运行。`,
    '',
    '## 硬性规范',
    '- **运行时 FOV 适配**：所有设备（含 Gemini 与其他眼镜）一律从首个有效 XR 帧读取 `XRView.projectionMatrix` 与视图姿态拟合默认/最近/最远距离并支持滚轮调距；45° 仅用于模拟测试，不得写入运行时硬编码。',
    '- **射线与状态恢复**：桌面鼠标与 XR `targetRaySpace` 共用命中与状态逻辑；射线离开全部有效视图时显示边缘方向箭头；退出 XR 清理临时状态并恢复桌面视角。',
    '- **纯静态相对路径**：所有脚本、样式与资源保持相对路径（如 `./vendor/three.module.min.js`），不引入仅本机可用的绝对路径或混合 HTTP 外链。',
    '- **修改与验收闭环**：实质性修改前创建 `checkpoint`，修改后执行 `check_scene` 与 `verify_scene`（核对截图与 console 零错），区分模拟验收与实体设备验收范围。',
    '',
    '完整分主题规范可通过 `manage_scene({ action: "guide", topic })` 或 `webxr guide <topic>` 读取（主题：`core`, `layout`, `interaction`, `art`, `verify`, `https`, `community`, `all`）。',
    '',
  ].join('\n');
}

module.exports = { GUIDE_TOPICS, listTopics, getGuide, generateProjectAgentsMd };
