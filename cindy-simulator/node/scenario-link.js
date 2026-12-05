'use strict';
(() => {
  const button=document.getElementById('open-scenarios'),frame=document.getElementById('scenario-frame');
  let zh=false;
  const label=()=>{button.textContent=zh?(frame.hidden?'打开场景管理':'收起场景管理'):(frame.hidden?'Open scenarios':'Hide scenarios');};
  fetch('/app-context').then(r=>r.json()).then(r=>{
    zh=r.context?.locale==='zh-CN';
    document.getElementById('scenario-title').textContent=zh?'手游网络场景':'Mobile game scenarios';
    document.getElementById('scenario-description').textContent=zh?'保存本机草稿、分享场景 JSON，并在执行前查看 Android 网络测试预览。报告只留在本机。':'Save local drafts, share scenario JSON and review Android network tests. Reports stay on this computer.';
    frame.title=zh?'手游网络场景':'Mobile game scenarios';label();
  }).catch(()=>{});
  button.addEventListener('click',()=>{
    if(!frame.getAttribute('src'))frame.setAttribute('src','/scenarios.html');
    frame.hidden=!frame.hidden;button.setAttribute('aria-expanded',String(!frame.hidden));label();
  });
})();
