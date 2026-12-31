'use strict';
(async () => {
  const copy = {
    'zh-CN': ['itch.io 统计（可选）','仅查询你有管理权限的作品。密钥由 Cindy 保管，直接发给 api.itch.io。上传、试玩和其他平台无需此密钥。','管理 itch.io API 密钥','保存','移除','已保存','未配置','无法更新密钥，请重试。','移除统计密钥？'],
    en: ['itch.io statistics (optional)','Only for projects you manage. Cindy stores the key and sends it directly to api.itch.io. Uploads, previews and other platforms do not need this key.','Manage itch.io API keys','Save','Remove','Saved','Not configured','Could not update the key. Try again.','Remove the statistics key?'],
    ja: ['itch.io 統計（任意）','管理権限のある作品の統計を取得します。キーは Cindy が保管し、api.itch.io に直接送信します。アップロード、プレビュー、他のサービスには不要です。','itch.io API キーを管理','保存','削除','保存済み','未設定','キーを更新できませんでした。もう一度お試しください。','統計用キーを削除しますか？'],
    ko: ['itch.io 통계 (선택 사항)','관리 권한이 있는 프로젝트만 조회합니다. Cindy가 키를 보관하고 api.itch.io로 직접 전송합니다. 업로드, 미리보기, 다른 플랫폼에는 필요하지 않습니다.','itch.io API 키 관리','저장','삭제','저장됨','미설정','키를 업데이트할 수 없습니다. 다시 시도해 주세요.','통계 키를 삭제할까요?'],
  };
  const get = id => document.getElementById(id);
  const ctx = await fetch('/app-context').then(r => r.json()).catch(() => null);
  const lang = ctx?.context?.locale;
  const words = Object.hasOwn(copy, lang) ? copy[lang] : copy.en;
  document.documentElement.lang = words === copy.en ? 'en' : lang;
  ['title','help','link','save','remove'].forEach((id,i) => { get(id).textContent = words[i]; });
  const status = get('status'), input = get('secret');
  let saved = false;
  function busy(on) {
    input.disabled = get('save').disabled = on;
    get('remove').disabled = on || !saved;
  }
  async function update(method) {
    busy(true);
    try {
      if (method) {
        const params = { method };
        if (method === 'PUT') {
          if (!input.value.trim()) return;
          params.body = JSON.stringify({ value: input.value.trim() });
        }
        input.value = '';
        const response = await fetch('/secrets/itch_stats', params);
        if (!response.ok) throw new Error();
      }
      const list = await fetch('/secrets').then(r => r.json());
      saved = list.some(s => s.key === 'itch_stats' && s.saved === true);
      status.textContent = words[saved ? 5 : 6];
    } catch { status.textContent = words[7]; }
    finally { busy(false); }
  }
  get('form').onsubmit = e => { e.preventDefault(); update('PUT'); };
  get('remove').onclick = () => {
    if (get('remove').textContent === words[8]) {
      get('remove').textContent = words[4];
      update('DELETE');
    } else {
      get('remove').textContent = words[8];
      setTimeout(() => { get('remove').textContent = words[4]; }, 4000);
    }
  };
  await update();
})();
