# 随包的最小点选样板

当前海洋动物和太阳系是工作台的过渡样板。编辑已有作品时从该作品的实际入口和数据结构开始。新模板按自己的题材、入口和数据结构维护。

## 独立起步

把 `assets/starter/` 复制到独立空目录，以用户的作品命名。用普通静态 HTTP 服务在回环地址打开 [index.html](../assets/starter/index.html)。该样板采用随包的 Three.js ES 模块，无需 npm、外部模型或在线素材。

`lesson.js` 导出 `makeLesson(THREE)`，返回 `title`、`instruction`、`background`（颜色数值）、`accent`（CSS 颜色）、`textScale`（正数）、`objects` 和可选的 `decor`（Three.js Object3D）。每个 `objects` 条目包含 `name`、`description` 和 `mesh`，网格可以是包含子网格的 Object3D。`decor` 供摆放装饰。原样板的桌面眼高约为 1.6 米，正前方是负 Z。

先打开原样板并点选晶体，再改内容。首次点选前应能理解该点什么，点选后能认出目标与结果。调整说明字号时，同时核对桌面提示和 XR 中的空间提示。
