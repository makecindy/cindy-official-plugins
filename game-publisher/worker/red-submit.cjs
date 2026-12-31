'use strict';
// For the supported npm CLI, use its own command parser, project checks and login.
// Classify only a rejected save response. Never print server text, headers or credentials.
const fs=require('node:fs');
const path=require('node:path');
const {createRequire}=require('node:module');
const reasons={
  realname:'当前创作者账号未完成实名认证，请在小红书 App（设置 → 账号与安全 → 实名认证）完成后重试，或直接在下方切换已实名账号。',
  reward:'平台提示赞赏设置异常，请核对赞赏资格和设置。',
  leaderboard:'平台提示排行榜或头像昵称权限异常，请核对勾选项。',
  title:'平台提示作品名称有问题，请核对名称及是否重名。',
  version:'请核对版本号和正在审核的版本。',
  artwork:'请核对封面和图标的要求。',
  permission:'请核对账号发布资格和本次申请的权限。',
  package:'请检查安装包与小工具配置。',
  quota:'请检查平台的发布次数限制。',
  content:'请核对作品简介及内容规范。',
  pricing:'请核对收费设置与账号资格。',
  account:'请核对当前创作者账号是否符合发布条件。',
  unknown:'平台未说明具体原因，请核对账号资格、作品资料和所选权限。'
};
function classification(body){
  const code=String(body?.code??'');
  if(!body || (body.success!==false && (!code||code==='0'||code==='OK')))return null;
  const msg=[body.msg,body.message,body.error?.message,body.data?.msg,body.data?.message,body.error_msg].filter(s=>typeof s==='string').join(' ').slice(0,1000);
  const rules=[
    ['realname',/实名|身份认证|real.?name/i],['reward',/赞赏|打赏|reward/i],
    ['leaderboard',/排行榜|头像|昵称|apiCloudStore|榜单/i],['quota',/次数|频繁|配额|上限|quota/i],
    ['title',/名称|重名|同名|appName/i],['version',/版本|审核中|version/i],
    ['artwork',/图标|封面|图片|cover|icon/i],['package',/安装包|代码包|压缩包|md5|mini_tool|zip/i],
    ['pricing',/付费|定价|价格|pay_setting/i],['content',/简介|敏感|违规|违禁|slogan/i],
    ['permission',/权限|授权|白名单|资质|资格|permission/i],['account',/账号|帐号|创作者|用户状态/]
  ];
  const reason=rules.find(([,re])=>re.test(msg))?.[0]||'unknown';
  return {reason,code:/^-?\d{1,10}$/.test(code)?code:''};
}
function submitTool(tool){
  try{
    const bin=fs.realpathSync(tool.path);
    if(path.basename(bin)!=='redminitool.js')return tool;
    const pkg=JSON.parse(fs.readFileSync(path.resolve(path.dirname(bin),'../package.json'),'utf8'));
    if(pkg.name!=='@skillbuilder/minitool-cli'||pkg.version!=='0.2.4')return tool;
    const node=require('./tools.cjs').nodeTool(__filename);
    return node?{...node,prefix:[...node.prefix,bin]}:tool;
  }catch{return tool;}
}
function explain(stderr){
  const m=/^RED_SUBMIT_REASON:([a-z]+):(-?\d{1,10})?$/m.exec(stderr||'');
  const reason=m && Object.hasOwn(reasons,m[1])?m[1]:'unknown';
  return '小红书拒绝提审'+(m?.[2]?'（'+m[2]+'）':'')+'。'+reasons[reason];
}
async function main(){
  const [bin,...args]=process.argv.slice(2);
  if(args[0]!=='submit'||!args.includes('--json'))throw new Error('invalid invocation');
  const cliRequire=createRequire(bin);
  const {assertMiniToolManagementEnabled}=cliRequire('../lib/core/capabilities');
  assertMiniToolManagementEnabled();
  const {createCliServices,registerCommands,flushCliApm}=cliRequire('../lib');
  const {Command}=cliRequire('commander');
  process.CLI_VERSION=cliRequire('../package.json').version;
  const services=createCliServices({request:async(url,options)=>{
    const response=await fetch(url,options);
    if(options?.method==='POST'&&response.url==='https://edith.xiaohongshu.com/api/sns/v2/creator/red_app/third/save'&&response.ok){
      try{
        const detail=classification(await response.clone().json());
        if(detail)process.stderr.write('RED_SUBMIT_REASON:'+detail.reason+':'+detail.code+'\n');
      }catch{/* Diagnostic errors must never change the outcome of a submission. */}
    }
    return response;
  }});
  try{
    const program=new Command().name('redminitool').option('--json').exitOverride();
    await registerCommands(services,program);
    await program.parseAsync([process.execPath,bin,...args]);
  }finally{await services.dispose();await flushCliApm();}
}
if(require.main===module)main().catch(e=>{
  const denied=e?.code==='CAPABILITY_DISABLED';
  process.stdout.write(JSON.stringify({ok:false,error:denied?{code:'CAPABILITY_DISABLED',message:'请先授权当前项目。'}:{code:'OUTCOME_UNKNOWN',message:'无法确认提审结果，请先核对作品列表。'}})+'\n');
  process.exitCode=1;
});
module.exports={classification,submitTool,explain};
