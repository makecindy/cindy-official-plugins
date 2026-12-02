---
name: webxr-community-submission
description: 为已部署的 WebXR 作品生成、校验或提交妙趣象社区目录收录清单，并查看审核与收录状态。
---

# 投稿到妙趣象 WebXR 社区目录

作者负责部署并提供公开的 HTTPS 站点主页和作品入口。收录由 `miaoquxiang/webxr-community-catalog` 的维护者审核。先读[投稿指南](https://github.com/miaoquxiang/webxr-community-catalog/blob/main/CONTRIBUTING.md)或[英文版](https://github.com/miaoquxiang/webxr-community-catalog/blob/main/CONTRIBUTING.en.md)，以当前上游规则为准。

## 准备并校验清单

1. 用未登录的环境核对主页和作品入口的可达性。作品需要登录时声明 `access.loginRequired`，在 PR 说明访问步骤。确认作者或获授权的发布者、作品版本和素材授权，收集实际支持的 XR 模式与输入方式、内容与舒适度提示、年龄建议和访问限制。没有设备测试时留空 `compatibility.testedOn` 或省略该字段，在 PR 中标记未实测。把 HTTPS 可达性和实际 XR 验证分开记录。
2. 新投稿应生成 `sites/<publisher>/<site>/site.json` 和 `sites/<publisher>/<site>/items/<item>.json`。`site.id` 和 `item.siteId` 均为 `<publisher>/<site>`，`item.id` 与作品文件名一致。先查上游的同路径条目，更新已有作品时沿用原 ID，发布新版本时更新 `version`。只修改相关作品及确有变化的站点字段。遇到归属冲突时先请用户确认发布者和站点。
3. 使用[投稿表单](https://miaoquxiang.github.io/webxr-community-catalog/submit.html)生成 JSON，或用[目录 v1 Schema](https://github.com/miaoquxiang/webxr-directory-template/tree/main/schema)校验生成的站点和作品基础字段。社区投稿额外要求新作品的中英文标题和简介。中文写入 `title` 和 `summary`，英文写入 `translations.en.title` 和 `translations.en.summary`。用作品的基础字段进行 v1 校验，单独检查投稿文件中的英文文案。每种语言标题最多 100 字符，简介最多 500 字符。保留作者批准的文案，`recommendedMinAge` 的 `null` 表示未分级，`0` 表示建议全年龄。
4. 交付清单文件和 PR 草稿。PR 正文写明公开入口、授权或素材来源、已验证的兼容情况及未实测的设备范围。账号密码、私有链接和其他仅供内部使用的信息留在公开清单与 PR 之外。报告实际完成的校验和仍待核实的内容。

## 经作者确认后提交

- 使用当前任务可用的 GitHub MCP 确认登录身份和投稿目标。向作者展示将公开的文件、PR 正文、写入的 fork 和上游目标，获得确认后再执行写入。可以用 `fork_repository`、`create_branch`、`push_files` 和 `create_pull_request` 或等价工具。没有连接或缺少所需权限时，交付清单和草稿，并指出具体缺口。
- 从核实的上游 `main` 基线在作者 fork 中创建投稿分支。若连接只支持按分支名创建，先核对 fork 的来源分支是否与上游基线一致。只把确认后的清单变更提交到投稿分支，再向 `miaoquxiang/webxr-community-catalog:main` 开 PR，跨 fork 的 `head` 使用 `<fork-owner>:<branch>`。已有同一投稿 PR 时使用其分支更新并核对变更范围。
- 提交或建 PR 的回执不确定时，先查分支文件和对应 PR，确定操作结果后再决定是否重试。收到 PR 链接后报告「待审核」，并提供 `Validate submission` 的实际结果或待运行状态。修订沿用同一个 PR。

## 核对收录结果

PR 已合并时，先报告合并状态，再从[公开目录清单](https://miaoquxiang.github.io/webxr-community-catalog/catalog.json)按 `siteId`、`id` 核对预期版本和本轮变更的公开字段。提交了英文文案时，还要在[英文文案清单](https://miaoquxiang.github.io/webxr-community-catalog/translations.en.json)确认其内容和目录 revision 一致。回读匹配后报告「已收录」并附目录和作品链接。尚未匹配时报告已合并及实际观察到的发布状态。
