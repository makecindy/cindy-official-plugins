const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),os=require('node:os'),path=require('node:path');
const {score,validateSpec,report}=require('../lib/core.cjs');const {within,dispatch}=require('../node/engine.cjs');
const spec={id:'sample',revision:'v1',scoringVersion:'v1',title:'Sample',groups:[{id:'a',weight:'1/3',mode:'ratio',items:['a','b']},{id:'b',weight:'2/3',mode:'all',items:['c']}]};
test('exact weighted score, missing results never become success',()=>{assert.deepEqual(score(spec,{a:true,b:false,c:true}),{exact:'5/6',value:5/6});assert.throws(()=>score(spec,{a:true,c:true}));assert.throws(()=>score(spec,{a:1,b:true,c:true}));assert.throws(()=>validateSpec({...spec,groups:[...spec.groups,spec.groups[0]]}));});
test('share report escapes injection and never includes private evidence',()=>{const html=report([{title:'<script>alert(1)</script>',model:'<img src=x>',questionId:'sample',revision:'v1',status:'graded',score:1,scoreExact:'1',bank:'/private/secret',receipt:{token:'secret-token'},raw:'private-chat'}]);assert.ok(!html.includes('<script>alert'));assert.ok(html.includes('&lt;script&gt;'));for(const x of ['/private','secret-token','private-chat'])assert.ok(!html.includes(x));assert.ok(html.includes('未知'));});
test('path traversal and symlink blocked',async()=>{const root=await fs.mkdtemp(path.join(os.tmpdir(),'eval-test-'));try{await fs.symlink(os.tmpdir(),path.join(root,'link'));await assert.rejects(within(root,'../escape'));await assert.rejects(within(root,'link/x'));assert.equal(await within(root,'runs/ok'),path.join(await fs.realpath(root),'runs/ok'));}finally{await fs.rm(root,{recursive:true});}});
test('draft calibration must run all controls and freeze preserves immutability',async()=>{const root=await fs.mkdtemp(path.join(os.tmpdir(),'eval-test-'));try{const d=await dispatch('draft',{root,id:'sample',revision:'v1',records:[{sessionId:'selected',text:'Task material'}]});const dir=d.directory;for(const x of ['candidate','reference','controls/incomplete','author'])await fs.mkdir(path.join(dir,x),{recursive:true});await fs.writeFile(path.join(dir,'question.json'),JSON.stringify(spec));for(const x of ['candidate','reference','controls/incomplete'])await fs.writeFile(path.join(dir,x,'result.txt'),x==='reference'?'yes':'no');await fs.writeFile(path.join(dir,'author/grade.py'),"import pathlib,json,sys\np=pathlib.Path(sys.argv[1]);v=(p/'result.txt').read_text()=='yes'\npathlib.Path(sys.argv[2]).write_text(json.dumps({'status':'graded','items':{'a':v,'b':v,'c':v}}))\n");const c=await dispatch('calibrate',{root,id:'sample',revision:'v1'});assert.equal(c.ok,true);await fs.writeFile(path.join(dir,'candidate/result.txt'),'changed');await assert.rejects(dispatch('freeze',{root,checkId:c.checkId}),/recalibrate/);await fs.writeFile(path.join(dir,'candidate/result.txt'),'no');assert.ok((await dispatch('drafts',{root})).some(d=>d.checkId===c.checkId));const f=await dispatch('freeze',{root,checkId:c.checkId});assert.equal(f.key,'custom:sample@v1');assert.equal((await dispatch('drafts',{root})).some(d=>d.id==='sample'&&d.revision==='v1'),false);assert.deepEqual(await dispatch('freeze',{root,checkId:c.checkId}),f);await fs.appendFile(path.join(dir,'author/grade.py'),'sys.exit(1)\n');const failed=await dispatch('calibrate',{root,id:'sample',revision:'v1'});assert.equal(failed.ok,false);assert.ok(failed.results.every(r=>r.status==='environment_invalid'));}finally{await fs.rm(root,{recursive:true});}});

test('different release hashes and repeated samples never produce comparable totals',()=>{const {totals}=require('../lib/core.cjs');const r={questionId:'a',revision:'v1',releaseHash:'one',distributionHash:'one',model:'a',harness:'h',effort:'high',status:'graded',scoreExact:'1'};assert.equal(totals([r])[0].total,'1');assert.equal(totals([r,r])[0].complete,false);assert.ok(totals([r,{...r,model:'b',releaseHash:'two'}]).every(x=>!x.complete));});

test('selected-run report keeps Fast and permission totals separate and labels each row',()=>{
 const {totals}=require('../lib/core.cjs'),sample={questionId:'first',title:'First',revision:'v1',model:'Model',harness:'codex',effort:'high',provider:'private-account',status:'graded',scoreExact:'1'};
 const second={...sample,questionId:'second',title:'Second'},auto={...sample,permissionMode:'auto'},full={...sample,permissionMode:'bypassPermissions'},fast={...auto,fast:true};
 for(const rows of [[auto,{...second,permissionMode:'bypassPermissions'}],[auto,{...second,permissionMode:'auto',fast:true}],[auto,second]]){
  assert.deepEqual(totals(rows).map(row=>row.complete),[false,false]);
 }
 const rows=[sample,auto,full,fast];
 assert.deepEqual(totals(rows).map(row=>row.total),['1','1','1','1']);
 const html=report(rows,'en'),[summary,details]=html.split('<tbody>');
 for(const part of [summary,details]){assert.match(part,/Fast.*Auto approval/);assert.match(part,/Full access/);assert.doesNotMatch(part,/private-account/);}
});

test('shared prerequisite across groups preserves frozen weights without double-counting result fields',()=>{
 const spec={id:'q',revision:'v1',scoringVersion:'v1',title:'Prerequisites',groups:[{id:'core',mode:'all',weight:'1/2',items:['core']},{id:'edge',mode:'all',weight:'1/2',items:['core','edge']}]};
 assert.equal(score(spec,{core:true,edge:false}).exact,'1/2');
 assert.equal(score(spec,{core:false,edge:true}).exact,'0');
 assert.equal(score(spec,{core:true,edge:true}).exact,'1');
 assert.throws(()=>validateSpec({...spec,groups:[{id:'x',mode:'all',weight:'1',items:['core','core']}]}),/Duplicate/);
});

test("public results never expose free-form grader diagnostics",()=>{const {publicResult}=require("../lib/core.cjs");const r={status:"environment_invalid",reason:"Cannot open /Users/example/private/client-secret.txt token=not-a-real-secret"};assert.ok(!JSON.stringify(publicResult(r)).includes("/Users/"));assert.ok(!report([r]).includes("not-a-real-secret"));assert.match(report([r]),/详细诊断保留在本地/);});

test('shared report distinguishes providers with report-local labels and no account identifiers',()=>{
 const row={title:'Question',model:'same-model',harness:'same-harness',effort:'same-effort',questionId:'q',revision:'v1',status:'graded',score:1,scoreExact:'1'};
 const rows=[{...row,provider:'private-account-a',costUSD:1},{...row,provider:'private-account-b',costUSD:2}];
 for(const locale of ['zh-CN','en','ja','ko']){
  const html=report(rows,locale),label=locale==='zh-CN'?'来源':'Source';
  for(const n of [1,2])assert.equal(html.split(label+' '+n).length-1,2);
  assert.ok(!html.includes('private-account'));assert.ok(html.includes('$1'));assert.ok(html.includes('$2'));
 }
});
