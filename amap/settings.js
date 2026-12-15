'use strict';

(function () {
  var hasOwn = Object.prototype.hasOwnProperty;
  var MAX_PLACES = 20;

  var MESSAGES = {
    'zh-CN': {
      keyLabel: '高德 Web 服务密钥',
      keyHint: '请在高德开放平台创建「Web 服务」类型 Key，由 Cindy 本机保险库加密保管。',
      badgeSaved: '✓ 已保存',
      toggleVisibility: '显示或隐藏密钥',
      emptyKeyPh: '粘贴高德 Web 服务 Key',
      savedWithTail: '已保存（尾号 {tail}）；粘贴新值可覆盖',
      savedNoTail: '已保存；粘贴新值可覆盖',
      saveKey: '保存密钥',
      removeKey: '移除密钥',
      confirmRemove: '确认移除？',
      consoleLink: '前往高德控制台获取 ↗',
      pasteFirst: '请先粘贴密钥再保存',
      keySaved: '密钥已保存',
      keyRemoved: '密钥已移除',
      keyMissing: '尚未配置密钥',
      placesTitle: '常用地点（可选）',
      placesHint: '可自由添加家、公司、健身房等常用地点（最多 20 个），填含城市的地址或高德经纬度；对话里直接说名称即可调用。',
      defaultHome: '家',
      defaultWork: '公司',
      namePh: '名称（如：家、公司、健身房）',
      addressPh: '含城市的详细地址或高德经纬度',
      removePlace: '删除此地点',
      addPlace: '+ 添加地点',
      savePlaces: '保存地点',
      placesSaved: '常用地点已保存',
      emptyPlaces: '暂未添加常用地点，点下方按钮随时新增。',
      errMissingName: '有地点填了地址但未填名称',
      errMissingAddress: '有地点填了名称但未填地址',
      errDupName: '存在重复的地点名称：{name}',
      countFmt: '{count} / {max}',
      opFailed: '操作失败，请重新打开设置页后重试。',
    },
    en: {
      keyLabel: 'Amap Web Service key',
      keyHint: 'Create a Web Service key in the Amap console. Stored encrypted in Cindy’s local vault.',
      badgeSaved: '✓ Saved',
      toggleVisibility: 'Show or hide key',
      emptyKeyPh: 'Paste Amap Web Service key',
      savedWithTail: 'Saved (ending in {tail}); paste a new value to replace',
      savedNoTail: 'Saved; paste a new value to replace',
      saveKey: 'Save key',
      removeKey: 'Remove',
      confirmRemove: 'Confirm remove?',
      consoleLink: 'Get it from the Amap console ↗',
      pasteFirst: 'Paste a key before saving',
      keySaved: 'Key saved',
      keyRemoved: 'Key removed',
      keyMissing: 'No key configured',
      placesTitle: 'Saved places (optional)',
      placesHint: 'Add any places you visit often (up to 20)—Home, Work, Gym, etc.—as a full address with city or GCJ-02 coordinates.',
      defaultHome: 'Home',
      defaultWork: 'Work',
      namePh: 'Name (e.g. Home, Work, Gym)',
      addressPh: 'Full address with city or Amap longitude,latitude',
      removePlace: 'Remove place',
      addPlace: '+ Add place',
      savePlaces: 'Save places',
      placesSaved: 'Saved places updated',
      emptyPlaces: 'No saved places yet. Click Add place below to create one.',
      errMissingName: 'Please enter a name for every filled address',
      errMissingAddress: 'Please enter an address or coordinate for every named place',
      errDupName: 'Duplicate place name: {name}',
      countFmt: '{count} / {max}',
      opFailed: 'Operation failed. Reopen settings and retry.',
    },
    ja: {
      keyLabel: '高徳 Web サービスキー',
      keyHint: '高徳オープンプラットフォームで「Web サービス」キーを作成してください。Cindy のローカル保管庫で暗号化保存されます。',
      badgeSaved: '✓ 保存済み',
      toggleVisibility: 'キーの表示・非表示',
      emptyKeyPh: '高徳 Web サービスキーを貼り付け',
      savedWithTail: '保存済み（末尾 {tail}）。新しい値で上書きできます',
      savedNoTail: '保存済み。新しい値で上書きできます',
      saveKey: '保存',
      removeKey: '削除',
      confirmRemove: '削除を確定？',
      consoleLink: '高徳コンソールで発行 ↗',
      pasteFirst: '保存前にキーを貼り付けてください',
      keySaved: 'キーを保存しました',
      keyRemoved: 'キーを削除しました',
      keyMissing: 'キー未設定',
      placesTitle: 'よく使う場所（任意）',
      placesHint: '自宅・勤務先・ジムなど自由に登録できます（最大 20 件）。都市を含む住所または高徳経緯度を入力してください。',
      defaultHome: '自宅',
      defaultWork: '勤務先',
      namePh: '名前（例：自宅、勤務先、ジム）',
      addressPh: '都市を含む住所または高徳の経緯度',
      removePlace: 'この場所を削除',
      addPlace: '+ 場所を追加',
      savePlaces: '場所を保存',
      placesSaved: '場所を保存しました',
      emptyPlaces: '登録された場所はありません。下のボタンから追加できます。',
      errMissingName: '住所を入力した場所には名前も入力してください',
      errMissingAddress: '名前を入力した場所には住所または経緯度も入力してください',
      errDupName: '場所名が重複しています：{name}',
      countFmt: '{count} / {max}',
      opFailed: '失敗しました。設定を開き直して再試行してください。',
    },
    ko: {
      keyLabel: '가오더 웹 서비스 키',
      keyHint: '가오더 콘솔에서 웹 서비스 키를 발급하세요. Cindy 로컬 금고에 암호화되어 저장됩니다.',
      badgeSaved: '✓ 저장됨',
      toggleVisibility: '키 표시 또는 숨기기',
      emptyKeyPh: '가오더 웹 서비스 키 붙여넣기',
      savedWithTail: '저장됨(끝자리 {tail}); 새 값으로 덮어쓰기',
      savedNoTail: '저장됨; 새 값으로 덮어쓰기',
      saveKey: '저장',
      removeKey: '삭제',
      confirmRemove: '삭제할까요?',
      consoleLink: '가오더 콘솔에서 발급 ↗',
      pasteFirst: '저장하기 전에 키를 붙여넣으세요',
      keySaved: '키가 저장되었습니다',
      keyRemoved: '키가 삭제되었습니다',
      keyMissing: '키가 설정되지 않았습니다',
      placesTitle: '자주 가는 곳 (선택)',
      placesHint: '집, 직장, 헬스장 등 자주 가는 곳을 자유롭게 추가할 수 있습니다(최대 20개). 도시가 포함된 주소 또는 좌표를 입력하세요.',
      defaultHome: '집',
      defaultWork: '직장',
      namePh: '이름 (예: 집, 직장, 헬스장)',
      addressPh: '도시를 포함한 주소 또는 가오더 좌표',
      removePlace: '장소 삭제',
      addPlace: '+ 장소 추가',
      savePlaces: '장소 저장',
      placesSaved: '자주 가는 곳이 저장되었습니다',
      emptyPlaces: '저장된 장소가 없습니다. 아래 버튼으로 추가하세요.',
      errMissingName: '주소를 입력한 항목은 이름도 입력하세요',
      errMissingAddress: '이름을 입력한 항목은 주소나 좌표도 입력하세요',
      errDupName: '중복된 장소 이름: {name}',
      countFmt: '{count} / {max}',
      opFailed: '작업에 실패했습니다. 설정을 다시 열고 시도하세요.',
    },
  };

  var locale = 'en';

  function resolveLocale(raw) {
    if (typeof raw !== 'string') return 'en';
    var trimmed = raw.trim();
    if (hasOwn.call(MESSAGES, trimmed)) return trimmed;
    var lower = trimmed.toLowerCase();
    if (lower.startsWith('zh')) return 'zh-CN';
    if (lower.startsWith('ja')) return 'ja';
    if (lower.startsWith('ko')) return 'ko';
    return 'en';
  }

  function t(key, vars) {
    var table = MESSAGES[locale] || MESSAGES.en;
    var template = hasOwn.call(table, key) ? table[key] : MESSAGES.en[key];
    if (!vars) return template;
    return template.replace(/\{(\w+)\}/g, function (match, name) {
      return hasOwn.call(vars, name) ? String(vars[name]) : match;
    });
  }

  function el(id) {
    return document.getElementById(id);
  }

  async function readJson(path, timeoutMs) {
    var controller = timeoutMs ? new AbortController() : null;
    var timer = controller ? setTimeout(function () { controller.abort(); }, timeoutMs) : null;
    try {
      var res = await fetch(path, controller ? { signal: controller.signal } : undefined);
      if (!res.ok) throw new Error('HTTP ' + res.status);
      return await res.json();
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  function applyStaticCopy() {
    document.documentElement.lang = locale;
    var mappings = [
      ['data-i18n', function (node, text) { node.textContent = text; }],
      ['data-i18n-title', function (node, text) { node.setAttribute('title', text); }],
      ['data-i18n-aria-label', function (node, text) { node.setAttribute('aria-label', text); }],
    ];
    for (var i = 0; i < mappings.length; i++) {
      var nodes = document.querySelectorAll('[' + mappings[i][0] + ']');
      for (var j = 0; j < nodes.length; j++) {
        mappings[i][1](nodes[j], t(nodes[j].getAttribute(mappings[i][0])));
      }
    }
  }

  function renderKeyState(entry, statusMessage) {
    var saved = Boolean(entry && entry.saved);
    var tail = entry && typeof entry.tail === 'string' && entry.tail ? entry.tail : '';
    el('keyBadge').classList.toggle('on', saved);
    el('forget').hidden = !saved;
    el('forget').textContent = t('removeKey');
    el('key').placeholder = saved
      ? (tail ? t('savedWithTail', { tail: tail }) : t('savedNoTail'))
      : t('emptyKeyPh');
    if (statusMessage !== undefined) {
      el('keyStatus').textContent = statusMessage;
    } else {
      el('keyStatus').textContent = saved ? '' : t('keyMissing');
    }
  }

  async function refreshKey(statusMessage) {
    var list = await readJson('/secrets');
    var entry = Array.isArray(list)
      ? list.find(function (item) { return item && item.key === 'amap_key'; })
      : null;
    renderKeyState(entry, statusMessage);
  }

  function loadPlacesFromKv(kv) {
    var rows = [];
    if (kv && typeof kv === 'object' && !Array.isArray(kv)) {
      if (Array.isArray(kv.places)) {
        for (var i = 0; i < kv.places.length && rows.length < MAX_PLACES; i++) {
          var item = kv.places[i];
          if (!item || typeof item !== 'object') continue;
          var name = typeof item.name === 'string' ? item.name.trim() : '';
          var address = typeof item.address === 'string' ? item.address.trim() : '';
          if (name || address) rows.push({ name: name, address: address });
        }
      } else {
        if (typeof kv.home === 'string' && kv.home.trim()) {
          rows.push({ name: t('defaultHome'), address: kv.home.trim() });
        }
        if (typeof kv.work === 'string' && kv.work.trim()) {
          rows.push({ name: t('defaultWork'), address: kv.work.trim() });
        }
      }
    }
    return rows;
  }

  async function init() {
    try {
      var appCtx = await readJson('/app-context', 2000);
      locale = resolveLocale(appCtx && appCtx.context && appCtx.context.locale);
    } catch {
      locale = 'en';
    }
    applyStaticCopy();

    var keyInput = el('key');
    var eyeBtn = el('toggleEye');
    var saveKeyBtn = el('saveKey');
    var forgetBtn = el('forget');

    function syncEye() {
      var hasValue = keyInput.value.length > 0;
      eyeBtn.classList.toggle('hidden', !hasValue);
      if (!hasValue) {
        keyInput.type = 'password';
        eyeBtn.classList.remove('shown');
      }
    }
    keyInput.addEventListener('input', syncEye);
    eyeBtn.addEventListener('click', function () {
      var nextShown = keyInput.type === 'password';
      keyInput.type = nextShown ? 'text' : 'password';
      eyeBtn.classList.toggle('shown', nextShown);
    });

    try {
      await refreshKey();
    } catch {
      el('keyStatus').textContent = t('opFailed');
    }

    async function mutateKey(remove) {
      var value = keyInput.value.trim();
      if (!remove && !value) {
        el('keyStatus').textContent = t('pasteFirst');
        return;
      }
      keyInput.value = '';
      syncEye();
      saveKeyBtn.disabled = true;
      forgetBtn.disabled = true;
      try {
        var initReq = remove
          ? { method: 'DELETE' }
          : {
              method: 'PUT',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ value: value }),
            };
        var res = await fetch('/secrets/amap_key', initReq);
        if (!res.ok) throw new Error('HTTP ' + res.status);
        await refreshKey(remove ? t('keyRemoved') : t('keySaved'));
      } catch {
        el('keyStatus').textContent = t('opFailed');
      } finally {
        saveKeyBtn.disabled = false;
        forgetBtn.disabled = false;
      }
    }

    saveKeyBtn.disabled = false;
    saveKeyBtn.addEventListener('click', function () { mutateKey(false); });
    forgetBtn.addEventListener('click', function () {
      if (forgetBtn.textContent === t('confirmRemove')) {
        mutateKey(true);
        return;
      }
      forgetBtn.textContent = t('confirmRemove');
    });
    forgetBtn.addEventListener('blur', function () {
      forgetBtn.textContent = t('removeKey');
    });

    var placesListEl = el('placesList');
    var placesCountEl = el('placesCount');
    var addPlaceBtn = el('addPlace');
    var savePlacesBtn = el('savePlaces');
    var placesStatus = el('placesStatus');
    var draftPlaces = [];
    var isSavingPlaces = false;
    var draftRevision = 0;

    function syncPlacesMeta() {
      placesCountEl.textContent = t('countFmt', { count: draftPlaces.length, max: MAX_PLACES });
      addPlaceBtn.disabled = isSavingPlaces || draftPlaces.length >= MAX_PLACES;
    }

    function setPlacesInputsDisabled(disabled) {
      var controls = placesListEl.querySelectorAll('input, button');
      for (var i = 0; i < controls.length; i++) {
        controls[i].disabled = disabled;
      }
    }

    function renderPlaces(focusIndex) {
      placesListEl.textContent = '';
      if (draftPlaces.length === 0) {
        var empty = document.createElement('p');
        empty.className = 'empty-places';
        empty.textContent = t('emptyPlaces');
        placesListEl.appendChild(empty);
      } else {
        draftPlaces.forEach(function (item, index) {
          var card = document.createElement('div');
          card.className = 'place-card';

          var head = document.createElement('div');
          head.className = 'place-head';

          var nameInput = document.createElement('input');
          nameInput.type = 'text';
          nameInput.className = 'text-input place-name';
          nameInput.maxLength = 32;
          nameInput.autocomplete = 'off';
          nameInput.placeholder = t('namePh');
          nameInput.value = item.name;
          nameInput.disabled = isSavingPlaces;
          nameInput.addEventListener('input', function () {
            if (isSavingPlaces) return;
            draftPlaces[index].name = nameInput.value;
            draftRevision += 1;
          });

          var removeBtn = document.createElement('button');
          removeBtn.type = 'button';
          removeBtn.className = 'remove-place';
          removeBtn.textContent = '×';
          removeBtn.title = t('removePlace');
          removeBtn.setAttribute('aria-label', t('removePlace'));
          removeBtn.disabled = isSavingPlaces;
          removeBtn.addEventListener('click', function () {
            if (isSavingPlaces) return;
            draftPlaces.splice(index, 1);
            draftRevision += 1;
            placesStatus.textContent = '';
            renderPlaces();
          });

          head.appendChild(nameInput);
          head.appendChild(removeBtn);

          var addrInput = document.createElement('input');
          addrInput.type = 'text';
          addrInput.className = 'text-input place-address';
          addrInput.maxLength = 120;
          addrInput.autocomplete = 'off';
          addrInput.placeholder = t('addressPh');
          addrInput.value = item.address;
          addrInput.disabled = isSavingPlaces;
          addrInput.addEventListener('input', function () {
            if (isSavingPlaces) return;
            draftPlaces[index].address = addrInput.value;
            draftRevision += 1;
          });

          card.appendChild(head);
          card.appendChild(addrInput);
          placesListEl.appendChild(card);

          if (focusIndex === index) {
            nameInput.focus();
          }
        });
      }
      syncPlacesMeta();
    }

    try {
      var kv = await readJson('/kv');
      draftPlaces = loadPlacesFromKv(kv);
      renderPlaces();
      savePlacesBtn.disabled = false;

      addPlaceBtn.addEventListener('click', function () {
        if (isSavingPlaces || draftPlaces.length >= MAX_PLACES) return;
        draftPlaces.push({ name: '', address: '' });
        draftRevision += 1;
        placesStatus.textContent = '';
        renderPlaces(draftPlaces.length - 1);
      });

      savePlacesBtn.addEventListener('click', async function () {
        if (isSavingPlaces) return;
        placesStatus.textContent = '';
        var cleaned = [];
        var seen = new Set();
        for (var i = 0; i < draftPlaces.length; i++) {
          var n = draftPlaces[i].name.trim();
          var a = draftPlaces[i].address.trim();
          if (!n && !a) continue;
          if (!n) {
            placesStatus.textContent = t('errMissingName');
            return;
          }
          if (!a) {
            placesStatus.textContent = t('errMissingAddress');
            return;
          }
          var lower = n.toLowerCase();
          if (seen.has(lower)) {
            placesStatus.textContent = t('errDupName', { name: n });
            return;
          }
          seen.add(lower);
          cleaned.push({ name: n, address: a });
        }

        var savedRevision = draftRevision;
        isSavingPlaces = true;
        savePlacesBtn.disabled = true;
        addPlaceBtn.disabled = true;
        setPlacesInputsDisabled(true);
        try {
          var res = await fetch('/kv', {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ places: cleaned }),
          });
          if (!res.ok) throw new Error('HTTP ' + res.status);
          var shouldSyncRendered = draftRevision === savedRevision;
          if (shouldSyncRendered) {
            draftPlaces = cleaned.length > 0 ? cleaned.slice() : [];
          }
          isSavingPlaces = false;
          if (shouldSyncRendered) {
            renderPlaces();
          }
          placesStatus.textContent = t('placesSaved');
        } catch {
          placesStatus.textContent = t('opFailed');
        } finally {
          isSavingPlaces = false;
          savePlacesBtn.disabled = false;
          setPlacesInputsDisabled(false);
          syncPlacesMeta();
        }
      });
    } catch {
      placesStatus.textContent = t('opFailed');
    }
  }

  init();
})();
