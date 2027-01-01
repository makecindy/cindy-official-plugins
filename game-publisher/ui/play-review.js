'use strict';

const playCopy = {
  publish:['发布','Publish','公開','게시'],
  review:['评审','Review','審査','심사'],
  versions:['线上版本','Versions','公開版','버전'],
  live:['线上版','Live','公開版','라이브'],
  community:['社区版','Community','コミュニティ版','커뮤니티'],
  submitted:['送审版','Submitted','審査対象','제출 버전'],
  candidate:['候选版','Candidate','候補版','후보 버전'],
  check:['基础检查','Basic check','基本チェック','기본 검사'],
  sync:['同步到平台副本','Sync platform copy','作業用コピーに同期','플랫폼 사본 동기화'],
  behind:['线上有更新，发布前请先同步。','Sync the newer online version before publishing.','公開前に最新のオンライン版を同期してください。','게시 전에 최신 온라인 버전을 동기화하세요.'],
  conflict:['同步已暂停。请对照两个目录，逐项合并后再确认。','Sync paused. Compare both folders and finish merging before confirming.','同期を一時停止しました。両方のフォルダを比較し、マージ後に確定してください。','동기화가 중지되었습니다. 두 폴더를 비교하고 병합 후 확인하세요.'],
  recover:['备份并结束同步','Back up and end sync','バックアップして同期を終了','백업 후 동기화 종료'],
  interrupted:['上次同步中断或线上版本已变化，请保留副本后重新同步。','Sync was interrupted or the online version changed. Back up your work before syncing again.','同期中断または更新を検出しました。バックアップ後に再同期してください。','동기화가 중단되었거나 온라인 버전이 바뀌었습니다. 백업 후 다시 동기화하세요.'],
  resolved:['确认已合并','Confirm merge','マージを確定','병합 확인'],
  busy:['正在核对版本…','Checking versions…','版を確認中…','버전 확인 중…'],
  unbound:['关联已发布的 TapTap Play 作品后，可在这里查看进度。','Link a published TapTap Play game to view its status.','公開済み作品を連携すると進捗を確認できます。','게시한 작품을 연결하면 진행 상황을 볼 수 있습니다.'],
  retry:['刷新','Refresh','更新','새로고침'],
  follow:['开启跟进','Follow','追跡を開始','추적 시작'],
  unfollow:['停止跟进','Stop following','追跡を停止','추적 중지'],
  apply:['申请推荐','Apply for recommendation','推薦を申請','추천 신청'],
  replace:['替换送审版','Replace submission','審査対象を差し替え','심사 버전 교체'],
  round:['轮次','Round','審査回','심사 회차'],
  queue:['排队位置','Queue position','待ち順','대기 순서'],
  shots:['查看评审截图','Review screenshots','審査画像を見る','심사 스크린샷'],
  missing:['部分截图暂不可用','Some screenshots are unavailable','一部の画像を表示できません','일부 이미지를 볼 수 없습니다'],
  reply:['回复','Reply','返信','답장'],
  recheck:['请求复核','Request recheck','再審査を依頼','재심사 요청'],
  compose:['写回复或复核理由','Write a reply or reason for recheck','返信や再審査の理由を入力','답변 또는 재심사 사유 입력'],
  reason:['复核理由至少 10 个字','Use at least 10 characters for a recheck','再審査理由は10文字以上','재심사 사유는 10자 이상'],
  author:['作者','Author','作者','작성자'],
  reviewer:['评审员','Reviewer','審査員','심사자'],
  fix:['让 Cindy 处理','Ask Cindy to fix','Cindy に修正を依頼','Cindy에게 수정 요청'],
  rollback:['回退到此版','Roll back','この版に戻す','이 버전으로 복원'],
  paused:['推荐已暂停','Recommendation paused','推薦停止中','추천 일시 중지'],
  recommended:['推荐中','Recommended','推薦中','추천 중'],
  unknown:['上次操作结果不确定，请先刷新。仍未核实时，请到官方后台确认。','Refresh first. If the result is still unknown, verify it in the official console.','まず更新し、結果が不明な場合は公式管理画面で確認してください。','새로고침 후에도 결과가 불확실하면 공식 콘솔에서 확인하세요.'],
  done:['确认已完成','Verified complete','完了を確認','완료 확인'],
  unsent:['确认未执行','Verified not sent','未実行を確認','미실행 확인'],
  pending:['等待基础检查结果','Waiting for basic checks','基本チェック待ち','기본 검사 대기 중'],
  failed:['未通过','Failed','不合格','실패'],
  passed:['已通过','Passed','合格','통과'],
  rejected:['已驳回','Rejected','却下','반려'],
  approved:['已获推荐','Approved','承認済み','승인됨'],
  reviewing:['评审中','Under review','審査中','심사 중'],
  queued:['排队中','Queued','待機中','대기 중'],
  changes_requested:['需要修改','Changes requested','修正依頼','수정 필요'],
  needs_changes:['需要修改','Changes requested','修正依頼','수정 필요'],
  needs_reply:['等待作者回复','Reply required','返信待ち','답변 필요'],
  awaiting_decision:['等待评审结论','Awaiting decision','判定待ち','결과 대기 중'],
  review_failed:['评审未完成','Review failed','審査未完了','심사 실패'],
  withdrawn:['已撤回','Withdrawn','取り下げ済み','철회됨'],
  none:['尚未申请推荐','No application yet','推薦未申請','추천 미신청'],
  offline:['暂时无法读取评审信息','Review unavailable','審査情報を取得できません','심사 정보를 불러올 수 없습니다'],
  empty:['没有可显示的线上版本','No online versions available','公開版はありません','표시할 버전이 없습니다'],
  saved:['操作已完成','Done','完了しました','완료되었습니다'],
};

function playLabel(key) {
  const idx={'zh-CN':0,en:1,ja:2,ko:3}[window.GP_I18N?.getLocale()] || 0;
  return Object.hasOwn(playCopy,key) ? playCopy[key][idx] : key;
}

const playDrafts = new Map();
let playPanel = {key:null,tab:'publish'};

function playDetail(platform) {
  const key=state.game.key;
  if(playPanel.key!==key) playPanel={key,tab:'publish'};
  const panel=playPanel;
  const t=playLabel;
  const body=el('div',{class:'gp-play-body'});
  const nav=el('div',{class:'gp-play-tabs',role:'group','aria-label':'TapTap Play'});
  const root=el('div',{class:'gp-play'},nav,body);
  const row=(...kids)=>el('div',{class:'gp-play-row'},...kids);
  const box=(...kids)=>el('section',{class:'gp-play-box'},...kids);
  const hint=msg=>el('p',{class:'gp-play-hint'},msg);
  const action=(name,params={})=>call('managePlay',{...params,action:name,gameKey:key},{timeout:240000});
  const retry=()=>button(t('retry'),refresh,{kind:'link',image:'reload'});
  let generation=0;
  const active=n=>n===generation && root.isConnected && state.game?.key===key;
  async function change(name,params={},draftKey) {
    const r=await action(name,params);
    if (draftKey && r.execution==='executed') playDrafts.delete(draftKey);
    if (state.game?.key!==key) return;
    toast(r.message || (r.conflict?t('conflict'):t('saved')));
    if (root.isConnected) await refresh();
  }
  function overview(r) {
    const version=(name,value)=>el('div',{},hint(t(name)),el('code',{title:value||''},value||'—'));
    return box(row(el('strong',{},r.title || 'TapTap Play'),retry()),
      el('div',{class:'gp-play-versions'},version('live',r.live),version('community',r.community),version('submitted',r.reviewSnapshot),r.candidate&&version('candidate',r.candidate)),
      row(r.account && hint(r.account),r.paused?hint(t('paused')):r.recommended?hint(t('recommended')):null,
        r.check && hint(t('check')+' · '+t(r.check))));
  }
  function conflicts(r) {
    const c=r.conflict;
    if(!c) return r.behind ? box(hint(t('behind')),row(button(t('sync'),()=>change('sync')))) : null;
    return box(el('strong',{},t(c.recovery?'interrupted':'conflict')),el('code',{},c.dir),c.incoming&&el('code',{},c.incoming),
      ...c.files.map(f=>hint(f.path+' · '+f.reason)),row(button(t('fix'),()=>askCindy('taptap','playReview')),
        button(t(c.recovery?'recover':'resolved'),()=>change('resolve_sync'))));
  }
  function issue(r,i) {
    const replies=i.replies.map(m=>hint((m.by==='author'?t('author'):t('reviewer'))+' · '+m.message+(m.verdict?' · '+m.verdict:'')));
    const block=box(row(el('strong',{},i.message),i.thread&&el('code',{},i.thread)),
      i.path&&hint(i.path+(i.line?':'+i.line:'')),...[i.reproduce,i.actual,i.expected,i.fix].filter(Boolean).map(hint),...replies);
    if(!i.canReply && !i.canRecheck || r.unknown || r.unknownPublish) return block;
    const id=JSON.stringify([key,r.applicationId,r.reviewSnapshot,r.round,i.thread]);
    const input=el('textarea',{rows:3,maxlength:1000,placeholder:t('compose'),'aria-label':t('compose')+' '+i.thread});
    input.value=playDrafts.get(id)||'';
    input.oninput=()=>{
      if(input.value) playDrafts.set(id,input.value); else playDrafts.delete(id);
      if(playDrafts.size>40)playDrafts.delete(playDrafts.keys().next().value);
    };
    const send=name=>{
      const message=input.value.trim();
      if(!message) return input.focus();
      if(name==='recheck' && [...message].length<10) return toast(t('reason'));
      return change(name,{round:r.round,thread:i.thread,message,snapshot:r.reviewSnapshot},id);
    };
    block.append(input,row(i.canReply&&button(t('reply'),()=>send('reply')),i.canRecheck&&button(t('recheck'),()=>send('recheck'))));
    return block;
  }
  function review(r) {
    const disabled=r.unknown || r.unknownPublish;
    const controls=row(button(t(r.following?'unfollow':'follow'),()=>change(r.following?'unfollow':'follow')),
      !disabled && !r.pendingPublish && r.canApply && button(t(r.active?'replace':'apply'),()=>change('apply',{snapshot:r.community,replace:r.active?r.reviewSnapshot:null}),{kind:'primary'}));
    const shots=el('div',{class:'gp-play-shots'});
    if(r.shots) controls.append(button(t('shots')+' · '+r.shots,async()=>{
      const result=await action('shots',{round:r.round,snapshot:r.reviewSnapshot});
      shots.replaceChildren(...result.images.map(img=>el('img',{src:img.data,alt:t('shots')+' '+img.n})));
      if(result.missing || !result.images.length) shots.append(hint(t('missing')));
    }));
    if(r.issues.length || r.checkIssues.length) controls.append(button(t('fix'),()=>askCindy('taptap','playReview')));
    return [box(row(el('strong',{},r.reviewAvailable?t(r.stage):t('offline')),r.round&&hint(t('round')+' '+r.round),
      r.position!=null&&hint(t('queue')+' '+r.position)),r.reasonText&&hint(r.reasonText),controls,shots),
      ...r.checkIssues.map(i=>box(el('strong',{},i.message),i.fix&&hint(i.fix))),...r.issues.map(i=>issue(r,i))];
  }
  function versions(r,history) {
    if(!history?.items?.length) return [box(hint(history?.message||t('empty')))];
    return history.items.map(v=>box(row(el('code',{},v.id),v.id===r.live?el('strong',{},t('live')):
      !r.unknown && !r.unknownPublish && !r.pendingPublish && /^[0-9a-f]{20}$/.test(v.id) && button(t('rollback'),()=>change('rollback',{snapshot:v.id}))),
      (v.liveAt||v.at)&&hint(new Date(v.liveAt||v.at).toLocaleString())));
  }
  async function refresh() {
    const n=++generation;
    const tab=panel.tab;
    for(const item of nav.children) item.setAttribute('aria-pressed',String(item.dataset.page===tab));
    if(tab==='publish') return body.replaceChildren(platformDetail(platform));
    body.replaceChildren(box(hint(t('busy'))));
    try {
      const r=await action('status');
      if(!active(n)) return;
      if(!r.bound) return body.replaceChildren(box(hint(t(r.unknownPublish?'unknown':'unbound')),row(retry(),r.unknownPublish&&button(t('publish'),()=>switchTo('publish')),r.following&&button(t('unfollow'),()=>change('unfollow')))));
      const history=tab==='versions'?await call('history',{gameKey:key},{timeout:90000}):null;
      if(!active(n)) return;
      const unknown=r.unknown||r.unknownPublish;
      const notice=unknown?box(hint(t('unknown')),r.unknown?row(...[true,false].map(succeeded=>button(t(succeeded?'done':'unsent'),()=>change('resolve',{succeeded})))):button(t('publish'),()=>switchTo('publish'))):r.pendingPublish?box(hint(t('pending'))):null;
      const children=tab==='review'?review(r):versions(r,history);
      body.replaceChildren(...[overview(r),notice,!unknown&&conflicts(r),...children].filter(Boolean));
    } catch(e) {
      if(active(n)) body.replaceChildren(box(hint(e.message),row(retry())));
    }
  }
  function switchTo(tab) {panel.tab=tab;return refresh();}
  for(const tab of ['publish','review','versions']) {
    const item=button(t(tab),()=>switchTo(tab));
    item.dataset.page=tab;
    nav.append(item);
  }
  refresh();
  return root;
}
