'use strict';
const auditBytes=n=>n==null?'待打包':n<1024?n+' B':n<1048576?(n/1024).toFixed(1)+' KiB':(n/1048576).toFixed(2)+' MiB';
function auditLine(label,value,tone=''){
  return el('div',{class:'audit-line'},el('span',{},label),el('b',{class:tone},value));
}
function auditMeter(label,n,max,unit,goal){
  const tone=n>max?'poor':goal&&n>goal?'fair':'';
  return el('div',{class:'audit-meter'},auditLine(label,(n==null?'待打包':unit.includes('个')?String(n):auditBytes(n))+' / '+unit,tone),
    el('div',{class:'audit-track'},el('i',{class:tone,style:'width:'+Math.min(100,100*(n||0)/max)+'%'}),goal?el('em',{style:'left:'+goal/max*100+'%'}):''));
}
function auditPackage(target){
  const {metrics:m,build}=target,mb=1048576;
  if(!m)return miniText('请刷新以读取平台包。');
  if(target.id==='itch')return inspectorGroup(groupTitle('HTML5 ZIP',miniText(build?auditBytes(build.bytes):'待打包')),
    auditMeter('解压后',target.size,500*mb,'500 MiB'),auditMeter('文件数',target.files,1000,'1000 个'),
    auditMeter('最大文件',m.largest[0]?.bytes,200*mb,'200 MiB'),
    auditLine('最长路径',(m.pathLength??'—')+' / 240'),
    auditLine('butler dry-run',build?.verification==='butler-dry-run'?'已通过预检':'未确认'),
    miniText('按 UTF-8 和大小写检查路径。包内预检不代表已上传或公开。'));
  if(target.id==='xiaohongshu')return inspectorGroup(groupTitle('离线包',miniText(build?'已打包':'待打包')),
    auditMeter('最终 ZIP',build?.bytes,10*mb,'10 MiB',2*mb),miniText('刻度为 2 MiB 性能建议，10 MiB 为上传上限。'),
    auditMeter('解压后',target.size,30*mb,'30 MiB'),auditMeter('文件数',target.files,2000,'2000 个'),
    auditLine('官方上传预检',build?.verification==='passed'?'已通过上传预检':'未确认'),
    miniText('导出 ZIP 后仍需在创作服务平台核对权限与审核结果。'));
  if(target.id==='bilibili')return inspectorGroup(groupTitle('Toy 资源',miniText(target.files+' 个文件')),
    auditMeter('入口 HTML',m.entry,mb,'1 MiB'),auditMeter('解压资源',target.size,50000000,'50 MB'),
    miniText('按常规作品检查，大包额度以账号为准。'),
    auditLine('外部地址线索',m.hosts.length?m.hosts.length+' 个':'未检出'),
    m.hosts.length?el('div',{class:'audit-hosts'},...m.hosts.map(host=>el('code',{},host))):'',
    miniText('请核对实际请求和已授权域名。字符串扫描无法识别所有动态请求。'));
  if(target.id==='douyin')return inspectorGroup(groupTitle('抖音小站包',miniText(target.files+' 个文件')),
    auditMeter('最终 ZIP',build?.bytes,50000000,'50 MB'),
    auditMeter('解压后',target.size,256*mb,'256 MiB'),auditMeter('文件数',target.files,10000,'10000 个'),
    auditLine('官方 CLI check',({passed:'检查通过',failed:'有阻断项'})[build?.verification]||'未确认'),
    auditLine('外部地址线索',m.hosts?.length?m.hosts.length+' 个':'未检出'),
    m.hosts?.length?el('div',{class:'audit-hosts'},...m.hosts.map(host=>el('code',{},host))):'',
    miniText('最终 ZIP 须小于 50 MB，素材本地离线、零外链。'));
  return inspectorGroup(groupTitle('开放发布检查'),auditLine('TapTap CLI',({passed:'检查通过',failed:'有阻断项'})[build?.verification]||'未确认'),
    auditLine('平台目录',auditBytes(target.size)),auditLine('入口直接引用估算',auditBytes(m.first)),
    miniText('本地自检和 SDK 模拟独立运行。打包时才调用官方 check。'));
}
function auditChecklist(target,key,open){
  const red=target.id==='xiaohongshu',bili=target.id==='bilibili',dy=target.id==='douyin';
  const entries=target.id==='itch'?[
    ['已验证桌面嵌入与全屏缩放','嵌入'],['手机横竖屏可操作，声音在手势后播放','嵌入'],
    ['存储受限时仍能打开和重试','指南'],['封面、截图与实际玩法一致','页面'],
    ['HTML 类型和浏览器运行文件已选对','版本'],['已核对内容声明和访问范围','版本']
  ]:red?[
    ...(target.metrics?.hits||[]).map(h=>['核对 '+h.title+' · '+h.method,'权限',h.file]),
    ['上传时已勾选实际使用的权限','权限'],['拒绝授权后仍可用','权限'],['iOS 真机检查全屏与半屏','窗口'],['Android 真机检查离线启动与恢复','窗口']
  ]:bili?[
    ['普通与沉浸模式下控件可点','容器'],['横竖屏切换后安全区正确','容器'],['已核对视频联动需求','视频'],['已核对云存档和榜单降级','云端'],['已用官方预览核对可见范围','发布']
  ]:dy?[
    ['Feed 首屏可玩并上报 deferFeedReady','场景'],['详情页避让顶栏与右侧 ≥ 44pt 左滑区','场景'],['已核对离线无外链与零文本输入','自检'],['云存档先读后存且 ≤ 500 KB','云档'],['已准备 9∶16 竖屏封面并扫码复测','小站']
  ]:[
    ['演示可接管，重开后正常计分','运行'],['存档恢复后可继续玩','存档'],['已核对官方试玩版本','版本']
  ];
  const name=['gp-review-v1',key,target.id,target.digest,JSON.stringify(target.fields?.map(f=>f.value))].join('/');
  const saved=()=>{try{return new Set(JSON.parse(localStorage.getItem(name)||'[]'));}catch{return new Set();}};
  const done=saved(),total=miniText('');
  const refresh=()=>{total.textContent=entries.filter(([text])=>done.has(text)).length+' / '+entries.length+' 已核对';};
  refresh();
  return inspectorGroup(groupTitle('人工核对',total),miniText('只记在本机，随平台和内容版本区分。'),
    el('div',{class:'audit-checks'},...entries.map(([text,pane,file])=>el('div',{},
      el('label',{},el('input',{type:'checkbox',checked:done.has(text),onchange:e=>{
        const checked=e.target.checked;
        try{
          const next=saved();checked?next.add(text):next.delete(text);
          localStorage.setItem(name,JSON.stringify([...next]));checked?done.add(text):done.delete(text);refresh();
        }catch{e.target.checked=!checked;toast('无法保存核对记录');}
      }}),el('span',{},text,file?miniText(file):'')),trialBtn(pane,()=>open(pane))))));
}
function auditHistory(target){
  const stateLabel={running:'进行中',failed:'失败',done:'成功',unknown:'结果未知'};
  const items=target.history||[];
  return inspectorGroup(groupTitle(target.id==='itch'?'itch.io 上传记录':target.id==='bilibili'?'Toy 预览与送审':target.id==='xiaohongshu'?'离线包与上传':target.id==='douyin'?'抖音小站上传与投稿':'公开发布记录',miniText('本机记录')),
    auditLine('当前内容',target.digest?.slice(0,10)||'—'),auditLine('本次打包',target.build?auditBytes(target.build.bytes)+' · '+ago(target.build.createdAt):'尚未打包'),
    ...(items.length?items.map(a=>el('div',{class:'audit-receipt'},
      auditLine(a.step,stateLabel[a.state]||'待确认',a.state==='failed'?'poor':''),
      miniText([ago(a.at),a.current?'当前打包':a.digest?.slice(0,10)||'早期记录'].join(' · ')),
      a.message?miniText(a.message):'')):[miniText('还没有通过本机工作台执行过此平台操作。')]),
    target.id==='bilibili'?miniText('生成预览和提交审核分开记录。审核状态请在 Toy 后台确认。'):target.id==='xiaohongshu'?miniText('导出和上传分开记录。审核、上架与回退请在创作服务平台确认。'):target.id==='douyin'?miniText('上传调试包与打开投稿页分开记录。每个互动内容仅可投稿一次，不可覆盖更新。'):'');
}
function auditCost(target){
  const m=target?.metrics;
  if(!m)return '';
  return inspectorGroup(groupTitle('平台资源',miniText('静态估算')),auditLine('入口及直接引用',auditBytes(m.first)),
    ...(target.id==='xiaohongshu'?[auditLine('最终 ZIP',auditBytes(target.build?.bytes)),auditLine('解压文本合计',auditBytes(m.text)),auditLine('最长 Base64 估算',m.base64?auditBytes(m.base64):'未检出大段编码'),miniText('建议 ZIP ≤ 2 MiB，单个文本 ≤ 2 MiB，文本合计 ≤ 5 MiB。')]:[auditLine('解压资源',auditBytes(target.size)),auditLine('外部地址线索',(m.hosts?.length||0)+' 个')]),
    el('details',{class:'audit-files'},el('summary',{},'体积最大的文件'),...m.largest.map(x=>auditLine(x.file,auditBytes(x.bytes)))));
}
