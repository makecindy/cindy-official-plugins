/* -- 多维表格附件、记录查询与视图配置 -- */
var BT_TARGET_DOC = 'app_token*:string(真实多维表格 app_token 或 /base/ 链接), table_id*:string(明确的 table_id)';
var BT_RECORD_DOC = BT_TARGET_DOC + ', record_id*:string';
var BT_FIELD_TARGET_DOC = BT_TARGET_DOC + ', field_id*:string';
var BT_VIEW_DOC = BT_TARGET_DOC + ', view_id*:string';

function btExtraTarget(a) {
  var app = a.app_token, table = a.table_id, view = a.view_id;
  if (typeof app === 'string' && app.indexOf('https://') === 0) {
    // Do not accept a conflicting URL and explicit ID.
    var match = /^https:\/\/(?:[a-zA-Z0-9.-]+\.)?feishu\.cn\/base\/([A-Za-z0-9]+)(?:\?([^#]*))?(?:#.*)?$/.exec(app);
    if (!match) return { err: '请提供 /base/ 链接或真实 app_token；wiki 链接先解析节点' };
    var query = match[2] || '';
    var tableMatch = /(?:^|&)table=([^&]+)/.exec(query);
    var viewMatch = /(?:^|&)view=([^&]+)/.exec(query);
    var recordMatch = /(?:^|&)record=([^&]+)/.exec(query);
    if ((tableMatch && tableMatch[1] !== table) || (viewMatch && view && viewMatch[1] !== view) || (recordMatch && a.record_id && recordMatch[1] !== a.record_id)) return { err: '链接与指定 table_id/view_id/record_id 不一致' };
    app = match[1];
  }
  if (!btExtraId(app) || !btExtraId(table)) return { err: '必须提供明确 app_token 和 table_id' };
  return { app: app, table: table, v1: btBase(app, table),
    url: btUrl(app, table) };
}
function btExtraId(s) { return typeof s === 'string' && /^[A-Za-z0-9_-]+$/.test(s); }
function btExtraObject(o) { return o !== null && typeof o === 'object' && !Array.isArray(o); }
function btExtraString(s) { return typeof s === 'string' && s.trim().length > 0; }
function btExtraEqual(a, b) {
  if (a === b) return true;
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every(function (v,i) { return btExtraEqual(v,b[i]); });
  if (btExtraObject(a) && btExtraObject(b)) {
    var ak = Object.keys(a), bk = Object.keys(b);
    return ak.length === bk.length && ak.every(function (k) { return Object.prototype.hasOwnProperty.call(b,k) && btExtraEqual(a[k],b[k]); });
  }
  return false;
}
async function btExtraApi(url, c, method, body) {
  try { return await api({ url: url, method: method || 'GET', body: body, callId: c, requireEnvelope: true, noRetry: Boolean(method && method !== 'GET') }); }
  catch (e) { return { err: e.message || String(e), resultUnknown: true }; }
}
// Unlike the older general pagination helper, mutation preflight cannot accept partial data.
async function btExtraList(url, c) {
  var items = [], token, seen = new Set();
  for (var i = 0; i < 100; i++) {
    var r = await btExtraApi(url + qs({page_size:100,page_token:token}), c);
    if (r.err) return r;
    var d = r.data;
    if (!d || !Array.isArray(d.items) || typeof d.has_more !== 'boolean') return { err: '飞书没有返回完整列表' };
    items = items.concat(d.items);
    if (!d.has_more) return { items: items };
    if (!btExtraString(d.page_token) || seen.has(d.page_token)) return { err: '分页游标异常，无法确认完整列表' };
    token = d.page_token; seen.add(token);
  }
  return { err: '列表过长，无法确认完整列表' };
}
async function btExtraField(t, fieldId, c) {
  if (!btExtraId(fieldId)) return { err: '需要明确 field_id' };
  var r = await btExtraList(t.v1 + '/fields', c);
  if (r.err) return r;
  var fields = r.items.filter(function(f) { return f.field_id === fieldId; });
  return fields.length === 1 ? { field: fields[0] } : { err: '指定字段不存在或不唯一' };
}
async function btExtraRecord(t, id, c) {
  if (!btExtraId(id)) return { err: '需要明确 record_id' };
  var r = await btExtraApi(t.v1 + '/records/' + encodeURIComponent(id), c);
  if (r.err) return r;
  var record = r.data && r.data.record;
  return record && record.record_id === id && btExtraObject(record.fields) ? { record: record } : { err: '未完整读回指定记录' };
}
// Readbacks can briefly lag writes. A mismatch triggers bounded read-only
// retries; API errors and ambiguous targets stop instead of replaying writes.
async function btExtraVerifyRead(read, matches) {
  var after,verified=false;
  for(var delay of [0,400,1200,2000]){
    if(delay)await sleep(delay);
    after=await read();
    if(after.err)break;
    if(matches(after)){verified=true;break;}
  }
  return {verified:verified,after:after};
}
function btExtraResult(t, verified, details, write, after) {
  return { data: Object.assign({ url: t.url, verified: verified }, details, verified ? {} : {
    message: '写入已发出但未能确认最终状态；请先重新读取，不要直接重试。' + (write && write.err ? ' ' + write.err : '') + (after && after.err ? ' ' + after.err : '')
  }) };
}
op('bitable_search_records', 'bitable',
  '按条件、排序、字段和视图查询记录（官方 records/search），返回单页；显式 filter/sort 可覆盖视图设置。需要完整结果时逐页读取。',
  BT_TARGET_DOC + ', view_id?:string, field_names?:string[], filter?:{conjunction:and|or,conditions:[{field_name,operator,value:string[]}]}, sort?:[{field_name,desc:bool}], ' + PP_DOC,
  async function(a,c) {
    var t = btExtraTarget(a); if (t.err) return t;
    var page = a.page_size === undefined ? 20 : a.page_size;
    if (!Number.isSafeInteger(page) || page < 1 || page > 500) return {err:'page_size 必须在 1-500'};
    var body = {};
    ['view_id','field_names','filter','sort'].forEach(function(k) { if (a[k] !== undefined) body[k] = a[k]; });
    if (body.view_id !== undefined && !btExtraId(body.view_id)) return {err:'需要有效 view_id'};
    if (body.field_names !== undefined && (!Array.isArray(body.field_names) || !body.field_names.every(btExtraString))) return {err:'field_names 必须为字段名称数组'};
    if (body.sort !== undefined && (!Array.isArray(body.sort) || !body.sort.every(function(s){return btExtraObject(s) && btExtraString(s.field_name) && typeof s.desc === 'boolean';}))) return {err:'sort 必须为 {field_name,desc} 数组'};
    if (body.filter !== undefined && (!btExtraObject(body.filter) || !['and','or'].includes(body.filter.conjunction) ||
      !Array.isArray(body.filter.conditions) || !body.filter.conditions.every(function(f) {
        return btExtraObject(f) && btExtraString(f.field_name) && ['is','isNot','contains','doesNotContain','isEmpty','isNotEmpty','isGreater','isGreaterEqual','isLess','isLessEqual'].includes(f.operator) && (f.value === undefined || Array.isArray(f.value) && f.value.every(function(v){return typeof v === 'string';}));
      }))) return {err:'filter 必须使用官方字段名、操作符和字符串数组'};
    var r = await btExtraApi(t.v1 + '/records/search' + qs({page_size:page,page_token:a.page_token}),c,'POST',body);
    if (r.err) return r;
    var d=r.data;
    if (!d || !Array.isArray(d.items) || typeof d.has_more !== 'boolean' || d.has_more && !btExtraString(d.page_token)) return {err:'飞书返回不完整的分页结果'};
    return {data:{records:d.items,total:d.total,has_more:d.has_more,page_token:d.page_token}};
  });

op('bitable_batch_get_records','bitable','按明确的 record_id 批量读取记录，逐条报告无权访问或未返回的 ID。',
  BT_TARGET_DOC + ', record_ids*:string[](1-100 个唯一 ID)',
  async function(a,c) {
    var t=btExtraTarget(a); if(t.err)return t;
    if(!Array.isArray(a.record_ids)||a.record_ids.length<1||a.record_ids.length>100||!a.record_ids.every(btExtraId)||new Set(a.record_ids).size!==a.record_ids.length) return {err:'需要 1-100 个唯一 record_id'};
    var r=await btExtraApi(t.v1+'/records/batch_get',c,'POST',{record_ids:a.record_ids});
    if(r.err)return r;
    var records=r.data && r.data.records;
    if(!Array.isArray(records))return {err:'飞书未返回批量读取结果'};
    var results=a.record_ids.map(function(id){
      var matches=records.filter(function(record){return record.record_id===id;});
      return matches.length===1 ? {record_id:id,record:matches[0]} : {record_id:id,error:'未唯一返回记录'};
    });
    return {data:{results:results,complete:results.every(function(x){return !x.error;})}};
  });

op('bitable_get_field','bitable','按 field_id 查一个字段完整定义，包括选项与类型。',BT_FIELD_TARGET_DOC,
  async function(a,c){var t=btExtraTarget(a);if(t.err)return t;var r=await btExtraField(t,a.field_id,c);return r.err?r:{data:r.field};});
op('bitable_search_field_options','bitable','在指定单选/多选字段中按名称子串搜索选项（不区分大小写）；空 keyword 返回全部。',BT_FIELD_TARGET_DOC+', keyword?:string',
  async function(a,c){var t=btExtraTarget(a);if(t.err)return t;var r=await btExtraField(t,a.field_id,c);if(r.err)return r;
    var f=r.field;if(![3,4].includes(f.type))return {err:'仅支持单选和多选字段'};
    var options=f.property&&f.property.options;if(!Array.isArray(options))return {err:'飞书未返回选项定义'};
    if(a.keyword!==undefined&&typeof a.keyword!=='string')return {err:'keyword 必须是字符串'};
    var q=(a.keyword||'').toLowerCase();
    return {data:{field_id:f.field_id,options:options.filter(function(x){return typeof x.name==='string'&&x.name.toLowerCase().includes(q);})}};
  });

// The unique key mode is deliberately restricted to one ordinary text or number field.
// It is a query + create/update, not a server-side unique constraint or atomic upsert.
async function btExtraFindKey(t, name, value, c) {
  var r=await btExtraApi(t.v1+'/records/search'+qs({page_size:2}),c,'POST',{
    field_names:[name],filter:{conjunction:'and',conditions:[{field_name:name,operator:'is',value:[String(value)]}]}
  });
  if(r.err)return r;
  var d=r.data;
  if(!d||!Array.isArray(d.items)||typeof d.has_more!=='boolean')return {err:'唯一键查询结果不完整'};
  if(d.has_more||d.items.length>1||Number(d.total)>1)return {err:'唯一键冲突：多条记录命中，拒绝写入'};
  if(typeof d.total==='number'&&d.total!==d.items.length)return {err:'唯一键查询条数不一致，拒绝写入'};
  if(d.items.length===1&&!btExtraId(d.items[0].record_id))return {err:'唯一键查询未返回明确 record_id'};
  return {record:d.items[0]};
}
function btExtraCellEqual(actual,expected,fieldType) {
  // Multi-select values represent selected options, not their display order.
  if(fieldType===4&&Array.isArray(actual)&&Array.isArray(expected)&&
    actual.every(function(v){return typeof v==='string';})&&expected.every(function(v){return typeof v==='string';})){
    var selected=new Set(actual),wanted=new Set(expected);
    return selected.size===wanted.size&&Array.from(wanted).every(function(v){return selected.has(v);});
  }
  // Some v1 record reads serialize numeric/date cells as decimal strings.
  // Only normalize when the caller's value has already been validated against
  // the numeric/date field definition (not for text keys).
  if(typeof expected==='number'&&typeof actual==='string'&&/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(actual))
    return Number(actual)===expected;
  // v1 reads rich text as segments; accept only plain text equivalent, not links.
  if(typeof expected==='string'&&Array.isArray(actual)&&actual.every(function(v){return v&&v.type==='text'&&typeof v.text==='string';}))
    return actual.map(function(v){return v.text;}).join('')===expected;
  return btExtraEqual(actual,expected);
}
wop('bitable_upsert_record','bitable',
  '按明确的普通文本/数字业务唯一键查找：0 条则新建、1 条则部分更新、多个命中拒绝。先确认当前账号有全表记录读取权限以及键确实唯一；非原子操作，不适合并发写同一个键。执行前与用户确认。',
  BT_TARGET_DOC+', key_field_id*:string, key_value*:string|number, fields*:object(普通文本/数字/已有选项/日期/复选框；不支持清空或自动增选项，不能改键、附件、公式、系统字段)',
  async function(a,c){
    var t=btExtraTarget(a);if(t.err)return t;
    if(!btExtraId(a.key_field_id)||!btExtraObject(a.fields)||!Object.keys(a.fields).length)return {err:'需要 key_field_id、key_value 和 fields 对象'};
    var list=await btExtraList(t.v1+'/fields',c);if(list.err)return list;
    var key=list.items.find(function(f){return f.field_id===a.key_field_id;});
    if(!key||!btExtraString(key.field_name)||!((key.type===1&&btExtraString(a.key_value))||(key.type===2&&typeof a.key_value==='number'&&Number.isFinite(a.key_value))))return {err:'唯一键必须是明确的普通文本或数字字段，值非空且类型匹配'};
    var fields=Object.assign(Object.create(null),a.fields);
    if(Object.prototype.hasOwnProperty.call(fields,key.field_name)&&!btExtraEqual(fields[key.field_name],a.key_value))return {err:'fields 中的唯一键与 key_value 冲突'};
    fields[key.field_name]=a.key_value;
    // Only common values with an unambiguous independent readback.
    var fieldTypes=Object.create(null);
    for(var name of Object.keys(fields)){
      var defs=list.items.filter(function(f){return f.field_name===name;});
      if(defs.length!==1||![1,2,3,4,5,7].includes(defs[0].type))return {err:'字段不存在或类型不支持本工具：'+name};
      var def=defs[0],v=fields[name],valid=false;
      fieldTypes[name]=def.type;
      if(def.type===1)valid=typeof v==='string'&&v.length>0;
      if(def.type===2)valid=typeof v==='number'&&Number.isFinite(v);
      if(def.type===5)valid=Number.isSafeInteger(v);
      if(def.type===7)valid=typeof v==='boolean';
      if(def.type===3||def.type===4){
        var options=def.property&&def.property.options;
        var wanted=def.type===3?[v]:v;
        valid=Array.isArray(options)&&Array.isArray(wanted)&&wanted.length>0&&wanted.every(function(x){return typeof x==='string'&&options.some(function(opt){return opt.name===x;});});
      }
      if(!valid)return {err:'字段值不符合类型或包含不存在的选项（不会自动创建选项）：'+name};
    }
    var found=await btExtraFindKey(t,key.field_name,a.key_value,c);if(found.err)return found;
    var id=found.record&&found.record.record_id;
    if(id){
      var pre=await btExtraRecord(t,id,c);if(pre.err)return pre;
      if(!btExtraCellEqual(pre.record.fields[key.field_name],a.key_value))return {err:'目标记录的键值已变化，拒绝写入'};
    }
    var patch=Object.assign(Object.create(null),fields);
    if(id)delete patch[key.field_name]; // do not reserialize an unchanged business key
    if(id&&!Object.keys(patch).length)return btExtraResult(t,true,{action:'unchanged',record_id:id});
    var write=await btExtraApi(t.v1+'/records'+(id?'/'+encodeURIComponent(id):''),c,id?'PUT':'POST',{fields:patch});
    var returnedId=write.data&&write.data.record&&write.data.record.record_id;
    var expectedId=id||returnedId,actualId,after,ok=false;
    // Feishu may briefly read a previous record version after a successful PUT.
    // Retry only independent readbacks, never the write.
    for(var delay of [0,400,1200,2000]){
      if(delay)await sleep(delay);
      var afterKey=await btExtraFindKey(t,key.field_name,a.key_value,c);
      if(afterKey.err){after=afterKey;break;}
      actualId=afterKey.record&&afterKey.record.record_id;
      if(actualId&&actualId!==expectedId){after={err:'唯一键回读命中不同记录，未确认写入'};break;}
      if(actualId){
        after=await btExtraRecord(t,actualId,c);
        if(after.err)break;
        ok=Object.keys(fields).every(function(k){return btExtraCellEqual(after.record.fields[k],fields[k],fieldTypes[k]);});
        if(ok)break;
      }
    }
    var observed=Object.create(null);
    if(after&&after.record)Object.keys(fields).forEach(function(k){observed[k]=after.record.fields[k];});
    return btExtraResult(t,ok,{action:id?'update':'create',record_id:actualId||returnedId||id,observed_fields:observed},write,after);
  });
OP_RULES.bitable_upsert_record=['bitable-edit','mutation-confirm'];

// v1 record fields carry attachment metadata. Only send file_token back to the
// record endpoint; no read-only metadata or other field values are overwritten.
function btExtraAttachmentItems(record,field) {
  var items=record.fields[field.field_name];
  if(items===undefined||items===null) return {items:[]};
  if(!Array.isArray(items)||!items.every(function(x){return x&&btExtraId(x.file_token);}))return {err:'附件列表结构不完整'};
  return {items:items};
}
async function btExtraAttachmentCell(t,a,c) {
  var f=await btExtraField(t,a.field_id,c);if(f.err)return f;
  if(f.field.type!==17||!btExtraString(f.field.field_name))return {err:'目标字段不是附件类型'};
  var r=await btExtraRecord(t,a.record_id,c);if(r.err)return r;
  var cell=btExtraAttachmentItems(r.record,f.field);
  return cell.err?cell:{field:f.field,items:cell.items};
}
async function btExtraWriteAttachments(t,a,field,items,c) {
  return btExtraApi(t.v1+'/records/'+encodeURIComponent(a.record_id),c,'PUT',{
    fields:{[field.field_name]:items.map(function(x){return {file_token:x.file_token};})}
  });
}
function btExtraTokens(items){return items.map(function(x){return x.file_token;}).sort();}

wop('bitable_upload_attachment','bitable','将一个聊天图片/文件或已授权本地单文件追加到明确的附件字段。使用旧版记录接口读后合并写回（非原子，避免多人同时编辑同一附件格，否则可能覆盖并发改动）。调用同名顶层工具交接。最大 20 MiB，执行前确认。',
  BT_RECORD_DOC+', field_id*:string, file_name?:string(聊天图片名)',
  async function(a,c){
    var t=btExtraTarget(a);if(t.err)return t;
    var source=shCellMediaSource(Object.assign({},a,{media_type:'image'}));if(source.err)return source;
    if(!btExtraString(source.name)||/[/\\\x00-\x1f]/.test(source.name))return {err:'需要有效原文件名'};
    if(!source.hash&&(!Number.isSafeInteger(source.size)||source.size<1||source.size>20*1024*1024))return {err:'只支持大于 0 字节且不超过 20 MiB 的文件（暂不支持分片）'};
    var before=await btExtraAttachmentCell(t,a,c);if(before.err)return before;
    var url=API+'/open-apis/drive/v1/medias/upload_all';
    var fields={file_name:source.name,parent_type:'bitable_file',parent_node:t.app,size:'{bytes}'};
    var up=source.hash?await uploadMedia(url,[source.hash],'file',fields,c):source.token?
      await uploadWorkdirFile(url,source.token,'file',fields,c):parseUploadResponse(await cindy.fetch({url:url,method:'POST',callId:c,timeoutMs:300000,upload:{handoff:[source.ref],field:'file',fields:fields}}));
    var token=up.data&&up.data.file_token;
    if(up.err||!btExtraId(token))return {err:'素材上传未获得有效回执（单文件最大 20 MiB），未发出附件追加。'+(up.err||'')};
    // Upload may take time. Re-read the field schema and then the record immediately
    // before updating; include any concurrent additions made during the upload.
    var latest=await btExtraAttachmentCell(t,a,c);
    if(latest.err||latest.field.field_name!==before.field.field_name)return {data:{verified:false,file_token:token,message:'素材上传成功，但目标字段或记录已变化，未发出写入。请先核对。'}};
    var wanted=latest.items.concat({file_token:token});
    var write=await btExtraWriteAttachments(t,a,latest.field,wanted,c);
    var check=await btExtraVerifyRead(async function(){
      var read=await btExtraRecord(t,a.record_id,c);
      return read.err?read:btExtraAttachmentItems(read.record,latest.field);
    },function(after){return Boolean(after.items&&btExtraEqual(btExtraTokens(after.items),btExtraTokens(wanted)));});
    return btExtraResult(t,check.verified,{record_id:a.record_id,field_id:a.field_id,file_token:token,file_name:source.name},write,check.after);
  });
wop('bitable_remove_attachment','bitable','仅从指定记录的指定附件字段移除一个 file_token，保留其他附件；旧版接口读后写回，非原子，避免多人同时编辑同一格。不是删除云盘文件。执行前确认目标文件。',
  BT_RECORD_DOC+', field_id*:string, file_token*:string',
  async function(a,c){
    var t=btExtraTarget(a);if(t.err)return t;
    if(!btExtraId(a.file_token))return {err:'需要明确 file_token'};
    var before=await btExtraAttachmentCell(t,a,c);if(before.err)return before;
    var matches=before.items.filter(function(x){return x.file_token===a.file_token;});
    if(matches.length!==1)return {err:'目标附件不存在或不唯一，未发出删除'};
    var wanted=before.items.filter(function(x){return x.file_token!==a.file_token;});
    var write=await btExtraWriteAttachments(t,a,before.field,wanted,c);
    var expected=btExtraTokens(wanted);
    var check=await btExtraVerifyRead(async function(){
      var read=await btExtraRecord(t,a.record_id,c);
      return read.err?read:btExtraAttachmentItems(read.record,before.field);
    },function(after){return Boolean(after.items&&btExtraEqual(btExtraTokens(after.items),expected));});
    return btExtraResult(t,check.verified,{record_id:a.record_id,field_id:a.field_id,file_token:a.file_token},write,check.after);
  });
op('bitable_download_attachment','bitable','下载指定记录中的所有或一个附件（可选 file_token）；非图片需 ghost_call 顶层 save_dir，图片也可使用宿主媒体。逐文件报告下载结果。',
  BT_RECORD_DOC+', file_token?:string, as_media?:bool(仅图片；否则需 save_dir)',
  async function(a,c){
    var t=btExtraTarget(a);if(t.err)return t;
    if(a.file_token!==undefined&&!btExtraId(a.file_token))return {err:'file_token 无效'};
    if(!a.as_media&&!(a.save_deposit&&a.save_deposit.token))return {err:'请在 ghost_call 顶层 save_dir 指定已授权本地目录'};
    var list=await btExtraList(t.v1+'/fields',c);if(list.err)return list;
    var rec=await btExtraRecord(t,a.record_id,c);if(rec.err)return rec;
    var seen=new Set(),items=[];
    for(var f of list.items.filter(function(f){return f.type===17;})){
      if(!btExtraId(f.field_id)||!btExtraString(f.field_name))return {err:'附件字段结构不完整'};
      var cell=btExtraAttachmentItems(rec.record,f);if(cell.err)return cell;
      for(var x of cell.items){
        if(!seen.has(x.file_token)&&(!a.file_token||x.file_token===a.file_token)){
          items.push({file:x,field_id:f.field_id});seen.add(x.file_token);
        }
      }
    }
    if(!items.length)return {err:'记录没有匹配附件'};
    if(items.length>16)return {err:'单次最多下载 16 个附件，请逐一指定 file_token'};
    var results=[],names=new Set();
    for(var entry of items){
      var item=entry.file;
      var name=typeof item.name==='string'?item.name:'';
      if(!btExtraString(name)||/[/\\\x00-\x1f]/.test(name)||name==='.'||name==='..'||names.has(name.toLowerCase())){
        results.push({file_token:item.file_token,error:'文件名无效或与本次附件重名，请单独处理'});continue;
      }
      names.add(name.toLowerCase());
      // Official FAQ: construct the exact record/field/token authorization context.
      var extra=JSON.stringify({bitablePerm:{tableId:t.table,attachments:{[entry.field_id]:{[a.record_id]:[item.file_token]}}}});
      var u=API+'/open-apis/drive/v1/medias/'+encodeURIComponent(item.file_token)+'/download'+qs({extra:extra});
      var saved;
      try{saved=a.as_media?await mediaSave(u,c,name):await saveFile(u,{save_deposit:a.save_deposit},c,name);}
      catch(e){saved={err:e.message};}
      results.push(Object.assign({file_token:item.file_token,name:name},saved.err?{error:saved.err}:saved.result||{media:saved.media}));
    }
    return {result:{results:results,complete:results.every(function(x){return !x.error;})}};
  });
OP_RULES.bitable_upload_attachment=['mutation-confirm'];
OP_RULES.bitable_remove_attachment=['mutation-confirm'];

async function btExtraViews(t,c){return btExtraList(t.v1+'/views',c);}
async function btExtraView(t,id,c){
  if(!btExtraId(id))return {err:'需要明确 view_id'};
  var r=await btExtraApi(t.v1+'/views/'+encodeURIComponent(id),c);
  if(r.err)return r;
  var view=r.data&&r.data.view;
  return view&&view.view_id===id?{view:view}:{err:'未明确返回目标视图'};
}
wop('bitable_create_view','bitable','新建指定表的视图；仅改视图，不改记录。名称不得与已有视图重复。执行前与用户确认。',
  BT_TARGET_DOC+', view_name*:string, view_type?:grid|kanban|gallery|gantt|form',
  async function(a,c){
    var t=btExtraTarget(a);if(t.err)return t;
    var type=a.view_type||'grid';
    if(!btExtraString(a.view_name)||!['grid','kanban','gallery','gantt','form'].includes(type))return {err:'需要 view_name 和受支持的 view_type'};
    var name=a.view_name.trim(),before=await btExtraViews(t,c);if(before.err)return before;
    if(before.items.some(function(v){return v.view_name===name;}))return {err:'已有同名视图，请改用其它名称'};
    var write=await btExtraApi(t.v1+'/views',c,'POST',{view_name:name,view_type:type});
    var id=write.data&&write.data.view&&write.data.view.view_id;
    var check=await btExtraVerifyRead(function(){return btExtraViews(t,c);},function(after){
      var match=after.items&&after.items.filter(function(v){return v.view_name===name&&v.view_type===type;});
      return Boolean(id&&match&&match.length===1&&match[0].view_id===id);
    });
    return btExtraResult(t,check.verified,{view_id:id,view_name:name},write,check.after);
  });
wop('bitable_rename_view','bitable','按 view_id 重命名已有视图，不改视图设置或记录。执行前确认。',
  BT_VIEW_DOC+', view_name*:string',
  async function(a,c){
    var t=btExtraTarget(a);if(t.err)return t;
    if(!btExtraString(a.view_name))return {err:'需要 view_name'};
    var name=a.view_name.trim(),before=await btExtraView(t,a.view_id,c);if(before.err)return before;
    if(before.view.view_name===name)return btExtraResult(t,true,{view_id:a.view_id,changed:false});
    var list=await btExtraViews(t,c);if(list.err)return list;
    if(list.items.some(function(v){return v.view_id!==a.view_id&&v.view_name===name;}))return {err:'已有同名视图'};
    var write=await btExtraApi(t.v1+'/views/'+encodeURIComponent(a.view_id),c,'PATCH',{view_name:name});
    var check=await btExtraVerifyRead(function(){return btExtraView(t,a.view_id,c);},function(after){return Boolean(after.view&&after.view.view_name===name);});
    return btExtraResult(t,check.verified,{view_id:a.view_id,view_name:name},write,check.after);
  });
wop('bitable_delete_view','bitable','删除明确指定的视图（会丢失该视图全部设置，但不会删除表中记录）；执行前展示目标视图名称、ID 和影响并确认。',
  BT_VIEW_DOC,
  async function(a,c){
    var t=btExtraTarget(a);if(t.err)return t;
    var before=await btExtraView(t,a.view_id,c);if(before.err)return before;
    var write=await btExtraApi(t.v1+'/views/'+encodeURIComponent(a.view_id),c,'DELETE');
    var check=await btExtraVerifyRead(function(){return btExtraViews(t,c);},function(after){return Boolean(after.items&&!after.items.some(function(v){return v.view_id===a.view_id;}));});
    return btExtraResult(t,check.verified,{view_id:a.view_id,view_name:before.view.view_name},write,check.after);
  });
wop('bitable_rename_table','bitable','按 table_id 重命名数据表，保留数据、字段、视图；执行前确认。',
  BT_TARGET_DOC+', name*:string',
  async function(a,c){
    var t=btExtraTarget(a);if(t.err)return t;
    if(!btExtraString(a.name))return {err:'需要新表名 name'};
    var name=a.name.trim(),url=btBase(t.app)+'/tables';
    var before=await btExtraList(url,c);if(before.err)return before;
    var tables=before.items.filter(function(v){return v.table_id===t.table;});
    if(tables.length!==1)return {err:'未明确找到目标数据表'};
    if(tables[0].name===name)return btExtraResult(t,true,{table_id:t.table,changed:false});
    if(before.items.some(function(v){return v.table_id!==t.table&&v.name===name;}))return {err:'已有同名数据表'};
    var write=await btExtraApi(t.v1,c,'PATCH',{name:name});
    var check=await btExtraVerifyRead(function(){return btExtraList(url,c);},function(after){return Boolean(after.items&&after.items.some(function(v){return v.table_id===t.table&&v.name===name;}));});
    return btExtraResult(t,check.verified,{table_id:t.table,name:name},write,check.after);
  });
['bitable_create_view','bitable_rename_view','bitable_delete_view','bitable_rename_table'].forEach(function(n){OP_RULES[n]=['mutation-confirm'];});

// The public v1 View PATCH only supports filter_info/hidden_fields here.
// Server-generated condition_id/field_type are not writable and are excluded
// from semantic comparison.
function btExtraFilter(value,fromRead) {
  if(value===null||value===undefined) return fromRead?{conjunction:'and',conditions:[]}:null;
  if(!btExtraObject(value)||!['and','or'].includes(value.conjunction)||!Array.isArray(value.conditions)||value.conditions.length>50||value.condition_omitted)return null;
  var conditions=[];
  for(var condition of value.conditions){
    if(!btExtraObject(condition)||!btExtraId(condition.field_id)||!['is','isNot','contains','doesNotContain','isEmpty','isNotEmpty','isGreater','isGreaterEqual','isLess','isLessEqual'].includes(condition.operator))return null;
    var item={field_id:condition.field_id,operator:condition.operator};
    if(condition.value!==undefined&&condition.value!==null){
      if(typeof condition.value!=='string')return null;
      try {item.value=JSON.stringify(JSON.parse(condition.value));} catch(e){return null;}
    } else if(!['isEmpty','isNotEmpty'].includes(condition.operator))return null;
    conditions.push(item);
  }
  return {conjunction:conditions.length?value.conjunction:'and',conditions:conditions};
}
function btExtraHidden(value,fromRead) {
  if(value===null||value===undefined)return fromRead?[]:null;
  return Array.isArray(value)&&value.length<=300&&value.every(btExtraId)&&new Set(value).size===value.length?value.slice().sort():null;
}
var BT_VIEW_CONFIG={
  filter:{param:'filter_info',label:'筛选',doc:'{conjunction:and|or,conditions:[{field_id,operator,value?:string(JSON 编码的值)}]}',normal:btExtraFilter},
  hidden_fields:{param:'hidden_fields',label:'隐藏字段',doc:'string[](字段 ID；空数组显示全部)',normal:btExtraHidden}
};
Object.keys(BT_VIEW_CONFIG).forEach(function(k){
  var cfg=BT_VIEW_CONFIG[k],getName='bitable_get_view_'+k,setName='bitable_set_view_'+k;
  function readConfig(view){
    // In v1 a newly created grid view may omit the entire property object
    // until the first property is set. This is the documented optional field.
    if(view.property===null||view.property===undefined)return view.view_type==='grid'?cfg.normal(undefined,true):null;
    if(!btExtraObject(view.property))return null;
    return cfg.normal(view.property[cfg.param],true);
  }
  op(getName,'bitable','读取指定视图'+cfg.label+'设置（v1）。',BT_VIEW_DOC,async function(a,c){
    var t=btExtraTarget(a);if(t.err)return t;
    var view=await btExtraView(t,a.view_id,c);if(view.err)return view;
    var actual=readConfig(view.view);
    return actual===null?{err:'飞书未完整返回视图属性'}:{data:{view_id:a.view_id,[cfg.param]:actual}};
  });
  wop(setName,'bitable','只替换指定表格视图的'+cfg.label+'配置。先调用 '+getName+' 读取旧值，保留未要求修改的项；执行前确认。',
    BT_VIEW_DOC+', '+cfg.param+'*:'+cfg.doc,
    async function(a,c){
      var t=btExtraTarget(a);if(t.err)return t;
      var view=await btExtraView(t,a.view_id,c);if(view.err)return view;
      if(view.view.view_type!=='grid')return {err:'当前工具仅支持表格视图'};
      var old=readConfig(view.view);
      if(old===null)return {err:'未完整读取旧配置，拒绝写入'};
      var value=cfg.normal(a[cfg.param],false);
      if(value===null)return {err:'配置无效；请按 v1 结构提供'};
      var fields=await btExtraList(t.v1+'/fields',c);if(fields.err)return fields;
      var ids=new Set(fields.items.map(function(f){return f.field_id;}));
      if(!(k==='filter'?value.conditions.map(function(x){return x.field_id;}):value).every(function(id){return ids.has(id);}))return {err:'配置包含不存在的字段 ID'};
      if(btExtraEqual(old,value))return btExtraResult(t,true,{view_id:a.view_id,changed:false,[cfg.param]:value});
      var url=t.v1+'/views/'+encodeURIComponent(a.view_id);
      var write=await btExtraApi(url,c,'PATCH',{property:{[cfg.param]:value}});
      var actual=null;
      var check=await btExtraVerifyRead(function(){return btExtraView(t,a.view_id,c);},function(after){
        actual=after.view?readConfig(after.view):null;
        return Boolean(actual!==null&&btExtraEqual(actual,value));
      });
      return btExtraResult(t,check.verified,{view_id:a.view_id,[cfg.param]:actual},write,check.after);
    });
  OP_RULES[setName]=['mutation-confirm'];
});
