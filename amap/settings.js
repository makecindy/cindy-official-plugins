'use strict';
const el = id => document.getElementById(id);
const translations = {
  'zh-CN':['高德 Web 服务密钥','在高德开放平台创建密钥 ↗','保存密钥','移除密钥','常用地点（可选）','填写含城市的详细地址或高德经纬度。保存在本机，使用时发送给高德。留空保存即可清除。','家','公司','保存地点','已保存','未配置密钥','操作失败，请重新打开设置后再试。','确认移除密钥？'],
  en:['Amap Web Service key','Create a key on Amap ↗','Save key','Remove key','Saved places (optional)','Enter a full address with city or Amap coordinates. Stored locally and sent to Amap when used. Save blank to clear.','Home','Work','Save places','Saved','No key configured','Operation failed. Reopen settings and retry.','Confirm removal'],
  ja:['高徳 Web サービスキー','高徳でキーを作成 ↗','キーを保存','キーを削除','よく使う場所（任意）','都市を含む住所または高徳の経緯度を入力。端末に保存し、使用時に高徳へ送信します。空欄で保存すると消去します。','自宅','勤務先','場所を保存','保存済み','キー未設定','失敗しました。設定を開き直してください。','削除を確定'],
  ko:['가오더 웹 서비스 키','가오더에서 키 발급 ↗','키 저장','키 삭제','자주 가는 곳 (선택)','도시를 포함한 주소 또는 가오더 좌표를 입력하세요. 로컬에 저장하고 사용 시 가오더로 보냅니다. 비워 두고 저장하면 지워집니다.','집','직장','장소 저장','저장됨','키 없음','설정을 다시 열고 시도하세요.','삭제 확인']
};
async function read(path) {
  const res = await fetch(path);
  if (!res.ok) throw new Error();
  return res.json();
}
async function init() {
  const locale = (await read('/app-context').catch(()=>null))?.context?.locale;
  document.documentElement.lang = Object.hasOwn(translations,locale) ? locale : 'en';
  const t = translations[document.documentElement.lang];
  ['keyLabel','console','saveKey','forget','places','hint','homeLabel','workLabel','savePlaces']
    .forEach((name,i)=>el(name).textContent=t[i]);
  function state(saved) {
    el('forget').hidden = !saved;
    el('forget').textContent = t[3];
    el('state').textContent = saved ? t[9] : t[10];
  }
  try {
    state((await read('/secrets')).some(x=>x.key==='amap_key' && x.saved));
  } catch { el('state').textContent = t[11]; }

  async function changeKey(remove) {
    const value = el('key').value.trim();
    el('key').value = '';
    if (!remove && !value) return;
    el('saveKey').disabled = el('forget').disabled = true;
    try {
      const res = await fetch('/secrets/amap_key',remove ? {method:'DELETE'} : {method:'PUT',body:JSON.stringify({value})});
      if (!res.ok) throw new Error();
      state(!remove);
    } catch { el('state').textContent = t[11]; }
    finally { el('saveKey').disabled = el('forget').disabled = false; }
  }
  el('saveKey').disabled = false;
  el('saveKey').onclick = ()=>changeKey(false);
  el('forget').onclick = ()=>{
    if (el('forget').textContent === t[12]) return changeKey(true);
    el('forget').textContent = t[12];
  };
  el('forget').onblur = ()=>el('forget').textContent=t[3];
  try {
    const settings = await read('/kv');
    for (const k of ['home','work']) el(k).value = settings[k] || '';
    el('savePlaces').disabled = false;
    el('savePlaces').onclick = async ()=>{
      el('savePlaces').disabled = true;
      try {
        const body = JSON.stringify({home:el('home').value.trim(),work:el('work').value.trim()});
        const res = await fetch('/kv',{method:'PUT',body});
        el('feedback').textContent = res.ok ? t[9] : t[11];
      } catch { el('feedback').textContent = t[11]; }
      finally { el('savePlaces').disabled = false; }
    };
  } catch { el('feedback').textContent = t[11]; }
}
init();
