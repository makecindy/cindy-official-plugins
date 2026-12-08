# 多维表格常用操作

先用 list_tools(category=bitable) 查看目录、参数和确认规则。所有操作使用已有飞书用户身份，不新增 OAuth scope 或文档权限。/wiki/ 链接先解析为真实 Base app_token；数据表、记录、字段和视图使用真实 ID，不能凭名称猜测目标。

## 附件

- 先明确记录、附件字段（type=17）及现有附件。
- 调用顶层 bitable_upload_attachment：单个聊天文件或图片用 ghost_call 顶层 attachments，已授权本地单文件用顶层 dir。此版本只支持 20 MiB 以内单文件；聊天图片提供原文件名。
- v1 接口在上传素材后再次读取附件列表，合并新 token 后写回该字段。bitable_remove_attachment 仅移除指定记录、字段、file_token，需确认。两者不是原子增删：最后一次读取和写入之间若有他人修改附件格，可能覆盖对方的改动。请避免多人同时修改同一格。
- bitable_download_attachment 按记录下载全部附件，或指定 file_token 下载一个。非图片用顶层 save_dir 授权保存目录，图片可选 as_media；高级权限所需 extra 由工具按实际表、字段、记录和 token 生成，逐文件报告结果。
- 仅 verified=true 表示写入后独立回读成功；结果不明确先重新读取，不要重复上传或删除。

## 查询和唯一键写入

- bitable_search_records 使用官方 records/search，支持 view_id、field_names、filter、sort、page_size 和 page_token。has_more=true 时继续翻页。显式筛选和排序可能覆盖视图设置。
- bitable_batch_get_records 按 ID 批量读取，每条独立报告结果。
- bitable_upsert_record 按普通文本或数字业务键匹配，零条新建、一条局部更新、多条拒绝。先确认账号可以读全表、键稳定且业务唯一；工具没有原子唯一约束，并发写同一个键时不能保证唯一性。附件、关联、公式等不作为普通字段更新。
- bitable_get_field 读取单个字段；bitable_search_field_options 按名称子串匹配单选或多选选项。

## 表与视图

bitable_rename_table、bitable_create_view、bitable_rename_view、bitable_delete_view 使用 v1 原生接口。删除视图会丢失该视图设置，但不会删除表中记录。

bitable_get_view_filter / bitable_get_view_hidden_fields 先读当前配置；对应 bitable_set_view_* 只替换指定属性。筛选使用 v1 结构，例如 {"conjunction":"and","conditions":[{"field_id":"fldExample","operator":"is","value":"[\"文字\"]"}]}（value 为 JSON 编码字符串，类型与运算符须符合官方筛选指南）。隐藏字段传字段 ID 数组；清空筛选传空 conditions，显示全部字段传空 hidden_fields。保留用户未要求改的项。当前写入支持表格视图。视图排序、分组、卡片、时间轴等新版专属配置暂不支持，因需要新增授权；单次记录查询排序仍受支持。

## 使用的现有授权

对应接口均使用原有权限，无需重新连接账号。以下列出本插件实际使用的权限（官方接口可接受多个候选权限之一）：

- `bitable:app`：v1 字段列表、记录 GET/POST/PUT、records/search、records/batch_get、视图 GET/list/POST/PATCH/DELETE、数据表 list/PATCH。见[官方授权范围](https://open.larkoffice.com/document/ukTMukTMukTM/uYTM5UjL2ETO14iNxkTN/scope-list)及[视图更新](https://open.larkoffice.com/document/uAjLw4CM/ukTMukTMukTM/reference/bitable-v1/app-table-view/patch)。
- `bitable:app` 或 `drive:drive`：Drive 素材 upload_all/download。见[素材概述](https://open.larkoffice.com/document/uAjLw4CM/ukTMukTMukTM/reference/drive-v1/media/introduction)及[多维表格附件上传下载 FAQ](https://open.feishu.cn/document/docs/bitable-v1/faq?lang=zh-CN)。
