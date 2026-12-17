(() => {
  const el = (id) => document.getElementById(id);
  const bc = new BroadcastChannel('wecom');
  const PROBE_MODULES = ['contact', 'message', 'todo', 'calendar', 'doc', 'meeting', 'disk', 'mail'];
  const PROBE_STATES = new Set(['ok', 'approval', 'restricted', 'expired', 'unopened', 'unavailable', 'auth_failed']);
  let locale = 'en';
  let busyMcp = false;
  let modules = [];
  let personal = false;
  let personalBinding = '';
  let officeState = '';
  let officeBusy = false;
  let probing = false;
  let officeRevision = 0;
  let officeLoaded = false;
  let probeData = null;
  let selectedCap = null;
  let setupOpen = false;
  let activeTab = 'bot';
  let scan;
  // Organization WeCom bots discovered for the signed-in Cindy account. Their shared
  // bot is for chat and task dispatch only, so members connect their own bot here.
  let orgs = [];
  let savedOrgBot = false;
  // Whether this computer is linked to the organization bot, from newer hosts; null otherwise.
  let orgIm = null;
  let orgOpenFailed = false;
  let orgOpening = false;
  let orgRevision = 0;
  let orgDiscovery = Promise.resolve([]);
  let tabTouched = false;
  let othersOpen = false;
  const t = (key, values) => wecomText(locale, key, values);

  function setAttr(node, name, value) {
    node?.setAttribute?.(name, value);
  }

  async function hostLanguage() {
    try {
      const { context } = await readLocal('/app-context');
      locale = wecomLocale(context?.uiLocale ?? context?.locale);
    } catch { locale = 'en'; }
    document.documentElement.lang = locale;
    for (const node of document.querySelectorAll('[data-i18n]')) node.textContent = t(node.dataset.i18n);
    setAttr(el('capability-detail-close'), 'aria-label', t('close'));
    const selected = el('mcp-module').value;
    el('mcp-module').replaceChildren(...MCP_MODULES.map((key) => {
      const option = document.createElement('option');
      option.value = key;
      option.textContent = t(key);
      return option;
    }));
    if (MCP_MODULES.includes(selected)) el('mcp-module').value = selected;
  }

  async function write(path, method, data, acceptsMissing = false) {
    const response = await fetch(path, { method, ...(data === undefined ? {} : { body: JSON.stringify(data) }) });
    if (!response.ok && !(acceptsMissing && response.status === 404)) throw problem('HOST_UNAVAILABLE', 'Host write failed');
    return response;
  }

  async function request(type, fields = {}, timeoutMs = 35000) {
    const wake = await fetch('/wake');
    if (!wake.ok) throw problem('HOST_UNAVAILABLE', 'Plugin unavailable');
    const reqId = crypto.randomUUID();
    return new Promise((resolve, reject) => {
      function cleanup() {
        bc.removeEventListener('message', listener);
        clearInterval(interval);
        clearTimeout(timer);
      }
      function listener({ data }) {
        if (data?.type !== type + '-result' || data.reqId !== reqId) return;
        cleanup();
        if (data.result?.ok === false) reject(problem(data.result.errorCode, 'Settings request failed'));
        else resolve(data.result);
      }
      const send = () => bc.postMessage({ type, reqId, ...fields });
      const interval = setInterval(send, 350);
      const timer = setTimeout(() => {
        cleanup();
        reject(problem('HOST_UNAVAILABLE', 'Settings request timed out'));
      }, timeoutMs);
      bc.addEventListener('message', listener);
      send();
    });
  }

  function textStatus(id, code, values) {
    el(id).textContent = t(code, values) ?? t('genericFailure');
  }

  function cleanLabel(value) {
    if (typeof value !== 'string') return '';
    const cleaned = value.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim();
    return cleaned.length <= 64 ? cleaned : '';
  }

  function sanitizeIdentity(raw) {
    if (!object(raw)) return null;
    const botName = cleanLabel(raw.botName);
    const userName = cleanLabel(raw.userName);
    if (!botName && !userName) return null;
    return { ...(botName ? { botName } : {}), ...(userName ? { userName } : {}) };
  }

  function sanitizeOrgs(raw) {
    if (!Array.isArray(raw)) return [];
    const list = [];
    for (const item of raw.slice(0, 8)) {
      if (!object(item) || typeof item.botIdSha256 !== 'string' || !/^[a-f0-9]{64}$/.test(item.botIdSha256)) continue;
      list.push({ name: cleanLabel(item.name), botName: cleanLabel(item.botName), botIdSha256: item.botIdSha256 });
    }
    return list;
  }

  function sanitizeOrgIm(raw) {
    if (!object(raw)) return null;
    return { enabled: raw.enabled === true, linked: raw.linked === true, botName: cleanLabel(raw.botName) };
  }

  // Ask the plugin runtime whether the Cindy organization has a WeCom bot. Any
  // failure means no organization bot, leaving the personal setup unchanged.
  function discoverOrgs() {
    const revision = ++orgRevision;
    orgDiscovery = request('org-discover', {}, 15000).then((result) => {
      const list = sanitizeOrgs(result?.orgs);
      if (revision === orgRevision) {
        orgs = list;
        savedOrgBot = list.length > 0 && result?.savedOrgBot === true;
        orgIm = sanitizeOrgIm(result?.im);
        renderOffice();
      }
      return list;
    }, () => {
      if (revision === orgRevision) {
        orgs = [];
        savedOrgBot = false;
        orgIm = null;
        renderOffice();
      }
      return [];
    });
    return orgDiscovery;
  }

  // Linking happens in Cindy's own settings, so re-read the link when the page is shown again.
  async function refreshOrgIm() {
    if (!orgs.length || !orgIm) return;
    const revision = orgRevision;
    try {
      const result = await request('org-im', {}, 15000);
      if (revision === orgRevision && object(result?.im)) {
        const next = sanitizeOrgIm(result.im);
        if (next?.linked !== orgIm.linked || next?.enabled !== orgIm.enabled) orgOpenFailed = false;
        orgIm = next;
        renderOffice();
      }
    } catch { /* Keep the last known link state. */ }
  }

  async function sha256Hex(text) {
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
    return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
  }

  // Waits for discovery so a fast click cannot store the organization's shared bot.
  async function isOrgBotId(botid) {
    const known = await orgDiscovery;
    if (!known.length) return false;
    const fingerprint = await sha256Hex(botid);
    return known.some((org) => org.botIdSha256 === fingerprint);
  }

  function sanitizeProbe(raw, binding) {
    if (!binding || raw?.binding !== binding || !Array.isArray(raw.capabilities)) return null;
    const byModule = new Map();
    for (const item of raw.capabilities) {
      if (!object(item) || !PROBE_MODULES.includes(item.module) || !PROBE_STATES.has(item.state)) continue;
      byModule.set(item.module, {
        module: item.module,
        state: item.state,
        ...(typeof item.grant === 'string' && item.grant.length <= 64 ? { grant: item.grant } : {}),
        ...(Number.isSafeInteger(item.code) ? { code: item.code } : {}),
      });
    }
    if (!byModule.size) return null;
    const identity = sanitizeIdentity(raw.identity);
    return {
      binding,
      version: raw.version === 2 ? 2 : 1,
      checkedAt: Number.isSafeInteger(raw.checkedAt) ? raw.checkedAt : Date.now(),
      ...(identity ? { identity } : {}),
      capabilities: PROBE_MODULES.map((name) => byModule.get(name)).filter(Boolean),
    };
  }

  function formatIdentity(identity) {
    if (!identity) return '';
    if (identity.botName && identity.userName) {
      return t('identityBoth', { bot: identity.botName, user: identity.userName });
    }
    if (identity.botName) return t('identityBot', { bot: identity.botName });
    if (identity.userName) return t('identityUser', { user: identity.userName });
    return '';
  }

  function chipTone(state) {
    if (state === 'ok') return 'ok';
    if (state === 'approval' || state === 'restricted' || state === 'unopened') return 'warn';
    if (state === 'expired' || state === 'auth_failed') return 'err';
    return '';
  }

  function chipStateLabel(state) {
    if (state === 'ok') return '';
    if (state === 'approval') return t('capApproval');
    if (state === 'restricted') return t('capRestricted');
    if (state === 'expired' || state === 'auth_failed') return t('capExpired');
    if (state === 'unopened') return t('capUnopened');
    return t('capUnavailable');
  }

  function chipIconSvg(state) {
    const svg = document.createElementNS?.('http://www.w3.org/2000/svg', 'svg');
    if (!svg) return null;
    svg.setAttribute('viewBox', '0 0 16 16');
    svg.setAttribute('fill', 'none');
    svg.setAttribute('stroke', 'currentColor');
    svg.setAttribute('stroke-width', '1.8');
    svg.setAttribute('aria-hidden', 'true');
    const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    path.setAttribute('stroke-linecap', 'round');
    path.setAttribute('stroke-linejoin', 'round');
    if (state === 'ok') path.setAttribute('d', 'M3.5 8.5L6.5 11.5L12.5 4.8');
    else if (state === 'approval' || state === 'restricted' || state === 'unopened') path.setAttribute('d', 'M8 4.2v4.3M8 11.3h.01');
    else if (state === 'expired' || state === 'auth_failed') path.setAttribute('d', 'M4.5 4.5l7 7M11.5 4.5l-7 7');
    else path.setAttribute('d', 'M4 8h8');
    svg.append(path);
    return svg;
  }

  function detailCopy(item) {
    const mod = t(item.module) ?? item.module;
    if (item.state === 'ok') {
      return {
        title: t('capDetailOkTitle', { module: mod }),
        body: t(item.module === 'message' ? 'capDetailMessageOkBody' : 'capDetailOkBody'),
      };
    }
    if (item.state === 'approval') {
      return {
        title: t('capDetailApprovalTitle', { module: mod }),
        body: item.grant ? t('capDetailApprovalBodyGrant', { grant: item.grant }) : t('capDetailApprovalBody'),
      };
    }
    if (item.state === 'restricted') {
      return {
        title: item.code !== undefined
          ? t('capDetailRestrictedTitleCode', { module: mod, code: item.code })
          : t('capDetailRestrictedTitle', { module: mod }),
        body: item.grant ? t('capDetailRestrictedBodyGrant', { grant: item.grant }) : t('capDetailRestrictedBody'),
      };
    }
    if (item.state === 'expired' || item.state === 'auth_failed') {
      return { title: t('capDetailExpiredTitle', { module: mod }), body: t('capDetailExpiredBody') };
    }
    if (item.state === 'unopened') {
      return { title: t('capDetailUnopenedTitle', { module: mod }), body: t('capDetailUnopenedBody') };
    }
    return { title: t('capDetailUnavailableTitle', { module: mod }), body: t('capDetailUnavailableBody') };
  }

  function renderCapabilities() {
    const zone = el('capability-zone');
    const chips = el('capability-chips');
    const detail = el('capability-detail');
    const footnote = el('capability-footnote');
    const items = personal && probeData?.binding === personalBinding ? probeData.capabilities : [];
    zone.hidden = !items.length;
    footnote.hidden = !items.length;
    if (!items.length) {
      chips.replaceChildren();
      detail.hidden = true;
      selectedCap = null;
      return;
    }
    if (selectedCap && !items.some((item) => item.module === selectedCap)) selectedCap = null;
    chips.replaceChildren(...items.map((item) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      const tone = chipTone(item.state);
      btn.className = tone ? 'chip ' + tone : 'chip';
      setAttr(btn, 'role', 'listitem');
      setAttr(btn, 'aria-expanded', String(selectedCap === item.module));
      const icon = chipIconSvg(item.state);
      if (icon) btn.append(icon);
      const name = document.createElement('span');
      name.textContent = t(item.module) ?? item.module;
      btn.append(name);
      const extra = chipStateLabel(item.state);
      if (extra) {
        const stateNode = document.createElement('span');
        stateNode.className = 'chip-state';
        stateNode.textContent = '· ' + extra;
        btn.append(stateNode);
      }
      btn.addEventListener('click', () => {
        selectedCap = selectedCap === item.module ? null : item.module;
        renderCapabilities();
      });
      return btn;
    }));
    const active = items.find((item) => item.module === selectedCap);
    detail.hidden = !active;
    if (active) {
      const tone = chipTone(active.state);
      detail.className = tone ? 'callout ' + tone : 'callout';
      const copy = detailCopy(active);
      el('capability-detail-title').textContent = copy.title;
      el('capability-detail-body').textContent = copy.body;
    }
  }

  function clearBotFields() {
    el('bot-id').value = el('bot-secret').value = '';
  }

  function clearLinkFields() {
    el('mcp-config').value = el('mcp-token').value = '';
  }

  function selectTab(tab) {
    if (tab === 'qr' && (!officeLoaded || personal || modules.length > 0)) return;
    if (activeTab !== tab) {
      clearBotFields();
      clearLinkFields();
      el('bot-feedback').textContent = '';
      el('mcp-feedback').textContent = '';
      if (activeTab === 'qr' && scan && !scan.saving) endScan(scan, '', true);
      else if (tab === 'qr' && !scan) el('office-feedback').textContent = '';
      activeTab = tab;
    }
    renderOffice();
  }

  function renderOrg(canCreate) {
    const org = orgs[0];
    el('org-zone').hidden = !org;
    if (!org) return;
    el('org-heading').textContent = org.name ? t('orgHeading', { name: org.name }) : t('orgHeadingNoName');
    const bot = org.botName || orgIm?.botName;
    const chatTitle = bot ? t('orgChatTitleBot', { bot }) : t('orgChatTitle');
    // Linking first: until linked it is the page's main action; once linked it folds into one line.
    // Older hosts cannot report the link or open Cindy's settings: say where to link instead.
    // A link with Cindy's switch off cannot take tasks, so it still leads with linking (which turns it back on).
    const linked = orgIm?.linked === true && orgIm.enabled === true;
    const needsLink = !!orgIm && !linked;
    el('org-chat-title').hidden = linked;
    el('org-chat-title').textContent = chatTitle;
    el('org-chat-state').hidden = !linked;
    el('org-chat-body').textContent = linked
      ? orgOpenFailed ? t('orgSettingsWhere') : chatTitle
      : !orgIm || orgOpenFailed ? t('orgChatWhere') : t('orgLinkBody');
    el('org-chat-open').hidden = !linked;
    el('org-link-actions').hidden = !needsLink;
    el('org-link').disabled = orgOpening;
    const sharedSaved = personal && savedOrgBot;
    el('org-data-body').textContent = t(personal && !sharedSaved ? 'orgDataConnected' : 'orgDataBody');
    el('org-warning').hidden = !sharedSaved;
    el('org-actions').hidden = !canCreate || !!scan;
    el('org-scan').className = needsLink ? 'secondary' : 'primary';
  }

  function renderOffice() {
    const busy = busyMcp || officeBusy || probing;
    const connectedAny = personal || modules.length > 0;
    const canCreate = officeLoaded && !connectedAny;
    const orgMode = orgs.length > 0;
    if (!canCreate && activeTab === 'qr' && !scan) activeTab = 'bot';
    // In an organization, scanning to create the member's own bot is the default.
    if (orgMode && canCreate && !tabTouched && !scan && activeTab === 'bot' &&
        !el('bot-id').value && !el('bot-secret').value) activeTab = 'qr';
    const qrFirst = orgMode && activeTab === 'qr' && !othersOpen;

    const badge = el('office-badge');
    const badgeText = el('office-badge-text');
    const identityNode = el('office-identity');
    const subtitle = el('office-subtitle');
    if (personal) {
      badge.hidden = false;
      const orgBot = officeState === 'organization_bot';
      const err = orgBot || officeState === 'connection_failed' || officeState === 'OFFICE_REQUIRED';
      badge.className = err ? 'badge err' : 'badge ok';
      badgeText.textContent = orgBot ? t('orgBotBadge')
        : err ? t('connection_failed').split(/[。.]|$/)[0] : t('officeConnected');
      const idText = !err && probeData?.binding === personalBinding ? formatIdentity(probeData.identity) : '';
      identityNode.textContent = idText;
      identityNode.hidden = !idText;
      if (probing) subtitle.textContent = t('officeSubProbing');
      else if (orgBot) subtitle.textContent = t('officeSubOrgBot');
      else if (err) subtitle.textContent = t('officeSubError');
      else if (probeData?.binding === personalBinding && probeData.capabilities.length) {
        const hasIssues = probeData.capabilities.some((item) => item.state !== 'ok');
        subtitle.textContent = t(hasIssues ? 'officeSubPartial' : 'officeSubAllOk');
      } else {
        subtitle.textContent = t('officeSubNeedCheck');
      }
    } else if (modules.length > 0) {
      badge.hidden = false;
      badge.className = 'badge ok';
      badgeText.textContent = t('officeConnected');
      identityNode.textContent = '';
      identityNode.hidden = true;
      subtitle.textContent = t('officeSubLinksOnly');
    } else {
      badge.hidden = true;
      identityNode.textContent = '';
      identityNode.hidden = true;
      subtitle.textContent = t('officeSubIdle');
    }

    el('office-head-actions').hidden = !personal;
    el('office-probe').textContent = t(probing ? 'checkingPermissions' : 'checkPermissions');
    el('office-probe').hidden = el('office-disconnect').hidden = !personal;

    const showToggle = connectedAny && !scan;
    el('setup-toggle-row').hidden = !showToggle;
    setAttr(el('setup-toggle'), 'aria-expanded', String(setupOpen));
    el('setup-body').hidden = showToggle && !setupOpen;

    el('tab-qr').hidden = !canCreate && !scan;
    for (const key of ['bot', 'link', 'qr']) {
      const selected = activeTab === key;
      setAttr(el('tab-' + key), 'aria-selected', String(selected));
      el('panel-' + key).hidden = !selected;
    }
    // The organization panel carries the scan action; other methods stay one click away.
    el('setup-tabs').hidden = qrFirst;
    el('other-methods-row').hidden = !qrFirst || !!scan;
    setAttr(el('other-methods'), 'aria-expanded', String(othersOpen));
    el('office-create-info').hidden = qrFirst;

    el('office-qr').hidden = !scan?.visible;
    el('office-cancel').hidden = !scan || scan.saving;
    el('office-connect').hidden = !!scan || !canCreate || qrFirst;

    for (const id of ['office-connect', 'org-scan', 'office-probe', 'office-disconnect', 'bot-save', 'bot-id', 'bot-secret', 'mcp-save', 'mcp-clear']) {
      el(id).disabled = busy;
    }

    textStatus('bot-save', personal ? 'botUpdate' : 'botSave');
    renderOrg(canCreate);
    renderCapabilities();
  }

  async function runOfficeProbe(revision, binding) {
    if (!binding || probing) return;
    probing = true;
    renderOffice();
    try {
      const result = await request('office-probe');
      if (revision !== officeRevision || binding !== personalBinding) return;
      if (result.status === 'connected' && Array.isArray(result.capabilities)) {
        officeState = 'officeConnected';
        const clean = sanitizeProbe({
          binding, version: 2, checkedAt: result.checkedAt,
          identity: result.identity, capabilities: result.capabilities,
        }, binding);
        probeData = clean;
        if (clean) {
          try {
            const latest = await readLocal('/kv');
            if (savedPersonal(latest)?.binding === binding) {
              await write('/kv', 'PUT', { ...latest, officeProbe: clean });
            }
          } catch { /* Best-effort cache; UI already has fresh probe results. */ }
        }
      } else if (result.status === 'organization_bot') {
        officeState = 'organization_bot';
        savedOrgBot = true;
      } else {
        officeState = result.status === 'connection_failed' ? 'connection_failed' : 'OFFICE_REQUIRED';
      }
    } catch {
      if (revision === officeRevision && binding === personalBinding) {
        textStatus('office-feedback', 'OFFICE_UNAVAILABLE');
      }
    } finally {
      probing = false;
      renderOffice();
    }
  }

  async function refreshOffice() {
    const revision = ++officeRevision;
    const kv = await readLocal('/kv');
    const saved = savedPersonal(kv);
    if (revision !== officeRevision || officeBusy) return;
    const { endpoints } = storedMcpConfig(kv);
    officeLoaded = true;
    personal = !!saved;
    personalBinding = saved?.binding ?? '';
    const cached = saved ? sanitizeProbe(kv.officeProbe, saved.binding) : null;
    probeData = cached && cached.version === 2 && cached.capabilities.length === PROBE_MODULES.length ? cached : null;
    officeState = saved ? 'configured' : '';
    if (endpoints.length && !modules.length) renderSavedLinks(endpoints);
    else renderOffice();
    if (!saved) return;
    if (!probeData) {
      await runOfficeProbe(revision, saved.binding);
      return;
    }
    const result = await request('office-test');
    if (revision !== officeRevision || officeBusy) return;
    if (result.status === 'organization_bot') savedOrgBot = true;
    officeState = result.status === 'connected' ? 'officeConnected'
      : result.status === 'organization_bot' ? 'organization_bot'
        : result.status === 'connection_failed' ? 'connection_failed' : 'OFFICE_REQUIRED';
    renderOffice();
  }

  function drawCode(rows) {
    if (!Array.isArray(rows) || ![41, 57, 77, 97].includes(rows.length) ||
        !rows.every((row) => typeof row === 'string' && row.length === rows.length && /^[01]+$/.test(row))) {
      throw problem('OFFICE_UNAVAILABLE', '');
    }
    const canvas = el('office-code');
    const scale = Math.max(3, Math.floor(240 / (rows.length + 8)));
    canvas.width = canvas.height = (rows.length + 8) * scale;
    const context = canvas.getContext('2d');
    context.fillStyle = '#fff';
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.fillStyle = '#000';
    rows.forEach((row, y) => {
      for (let x = 0; x < row.length; x++) {
        if (row[x] === '1') context.fillRect((x + 4) * scale, (y + 4) * scale, scale, scale);
      }
    });
  }

  function endScan(current, message, cancel = false) {
    if (!current || current !== scan) return;
    clearTimeout(current.timer);
    scan = undefined;
    officeBusy = false;
    el('office-code').width = 0;
    el('office-feedback').textContent = message ? t(message) ?? t('genericFailure') : '';
    renderOffice();
    if (cancel) void request('office-cancel', { binding: current.binding }).catch(() => {});
  }

  function personalSlot(kv) {
    const existing = savedPersonal(kv);
    const occupied = storedMcpConfig(kv).endpoints.map((item) => item.slot);
    const slot = MCP_SLOTS.find((id) => id !== existing?.slot && !occupied.includes(id));
    if (!slot) throw problem('MCP_GROUP_LIMIT', '');
    return slot;
  }

  // Keep the previous slot live until WeCom accepts the new credentials.
  // Only the opaque slot reference is shared with the plugin runtime.
  async function saveOffice(kv, binding, contents, revision) {
    const previous = savedPersonal(kv);
    const slot = personalSlot(kv);
    const value = JSON.stringify({ ...contents, binding });
    if (value.length > 4096) throw problem('OFFICE_UNAVAILABLE', '');
    const path = '/secrets/' + slotKey(slot);
    await write(path, 'PUT', { value });
    try {
      if (contents.existing) {
        const result = await request('office-verify', { slot, binding });
        if (result?.status !== 'connected') throw problem('OFFICE_UNAVAILABLE', '');
      }
      if (revision !== officeRevision) throw problem('CANCELLED', '');
      const nextKv = { ...kv, personal: { slot, binding } };
      delete nextKv.officeProbe;
      await write('/kv', 'PUT', nextKv);
    } catch (error) {
      await write(path, 'DELETE', undefined, true);
      throw error;
    }
    personal = true;
    personalBinding = binding;
    // Only the member's own bot gets here: shared organization bots are refused first.
    savedOrgBot = false;
    probeData = null;
    selectedCap = null;
    officeState = 'officeConnected';
    setupOpen = false;
    if (previous) {
      await request('ws-stop').catch(() => {});
      await write('/secrets/' + slotKey(previous.slot), 'DELETE', undefined, true);
    }
  }

  for (const tab of ['bot', 'link', 'qr']) {
    el('tab-' + tab).addEventListener('click', () => {
      tabTouched = true;
      selectTab(tab);
    });
  }

  el('other-methods').addEventListener('click', () => {
    othersOpen = true;
    renderOffice();
  });

  el('setup-toggle').addEventListener('click', () => {
    setupOpen = !setupOpen;
    if (!setupOpen) {
      clearBotFields();
      clearLinkFields();
      el('bot-feedback').textContent = '';
      el('mcp-feedback').textContent = '';
      if (scan && !scan.saving) endScan(scan, '', true);
    }
    renderOffice();
  });

  el('capability-detail-close').addEventListener('click', () => {
    selectedCap = null;
    renderCapabilities();
  });

  el('bot-save').addEventListener('click', async () => {
    if (busyMcp || officeBusy || probing) return;
    const botid = el('bot-id').value.trim();
    const secret = el('bot-secret').value.trim();
    clearBotFields();
    if (![botid, secret].every((v) => /^[!-~]{1,512}$/.test(v))) {
      textStatus('bot-feedback', 'botInvalid');
      return;
    }
    const revision = ++officeRevision;
    const binding = crypto.randomUUID();
    officeBusy = true;
    renderOffice();
    el('office-feedback').textContent = '';
    textStatus('bot-feedback', 'working');
    let savedOk = false;
    try {
      // Refuse the organization's shared bot before anything is stored or sent to WeCom.
      if (await isOrgBotId(botid)) throw problem('OFFICE_ORG_BOT', '');
      const kv = await readLocal('/kv');
      if (revision !== officeRevision) return;
      await saveOffice(kv, binding, { existing: { botid, secret } }, revision);
      el('bot-feedback').textContent = '';
      savedOk = true;
    } catch (error) {
      textStatus('bot-feedback', error.code === 'OFFICE_REQUIRED' ? 'botRejected' : error.code);
    } finally {
      officeBusy = false;
      renderOffice();
    }
    if (savedOk && revision === officeRevision) {
      await runOfficeProbe(revision, binding);
    }
  });

  async function saveScan(current, sealed) {
    const kv = await readLocal('/kv');
    const { d: privateKey } = await crypto.subtle.exportKey('jwk', current.key);
    if (current !== scan) return;
    if (!privateKey || !sealed) throw problem('OFFICE_UNAVAILABLE', '');
    if (savedPersonal(kv) || storedMcpConfig(kv).endpoints.length) throw problem('CANCELLED', '');
    await saveOffice(kv, current.binding, { privateKey, sealed }, current.revision);
  }

  function nextPoll(current) {
    current.timer = setTimeout(async () => {
      if (current !== scan) return;
      try {
        const result = await request('office-poll', { binding: current.binding });
        if (current !== scan) return;
        if (result.status === 'waiting') { nextPoll(current); return; }
        if (result.status === 'scanned') { textStatus('office-feedback', 'qrScanned'); nextPoll(current); return; }
        if (result.status === 'denied') { endScan(current, 'qrDenied'); return; }
        if (result.status === 'expired') { endScan(current, 'qrExpired'); return; }
        if (result.status !== 'connected') { endScan(current, 'OFFICE_UNAVAILABLE'); return; }
        current.saving = true;
        renderOffice();
        textStatus('office-feedback', 'working');
        await saveScan(current, result.sealed);
        endScan(current);
        await runOfficeProbe(current.revision, current.binding);
      } catch (error) { endScan(current, error.code || 'OFFICE_UNAVAILABLE', !current.saving); }
    }, 3000);
  }

  async function startScan() {
    if (busyMcp || officeBusy || probing || !officeLoaded || personal || modules.length > 0 || activeTab !== 'qr') return;
    const current = { binding: crypto.randomUUID(), revision: ++officeRevision, visible: false, saving: false };
    scan = current;
    officeBusy = true;
    renderOffice();
    textStatus('office-feedback', 'qrLoading');
    try {
      const kv = await readLocal('/kv');
      if (current !== scan) return;
      if (savedPersonal(kv) || storedMcpConfig(kv).endpoints.length) {
        endScan(current);
        renderMcp((await request('mcp-status')).modules);
        await refreshOffice();
        return;
      }
      personalSlot(kv);
      const keys = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
      current.key = keys.privateKey;
      const bytes = await crypto.subtle.exportKey('raw', keys.publicKey);
      const publicKey = Array.from(new Uint8Array(bytes), (b) => b.toString(16).padStart(2, '0')).join('');
      if (current !== scan) return;
      const result = await request('office-begin', { binding: current.binding, publicKey });
      if (current !== scan) return;
      drawCode(result.matrix);
      current.visible = true;
      renderOffice();
      textStatus('office-feedback', 'qrWait');
      nextPoll(current);
    } catch (error) { endScan(current, error.code || 'OFFICE_UNAVAILABLE', true); }
  }

  el('office-connect').addEventListener('click', startScan);

  // The organization panel's call to action is the same QR creation flow.
  el('org-scan').addEventListener('click', () => {
    if (busyMcp || officeBusy || probing) return;
    selectTab('qr');
    return startScan();
  });

  // Cindy opens its settings only right after a click on this page; on failure say where to go.
  // 「关联企业微信」 also asks the settings card to generate and copy the link code right away.
  async function openOrgIm(connect) {
    if (orgOpening) return;
    orgOpening = true;
    renderOffice();
    try {
      await request('org-open-im', connect ? { connect: true } : {}, 15000);
      orgOpenFailed = false;
    } catch {
      orgOpenFailed = true;
    }
    orgOpening = false;
    renderOffice();
  }
  el('org-link').addEventListener('click', () => openOrgIm(true));
  el('org-chat-open').addEventListener('click', () => openOrgIm(false));

  globalThis.addEventListener?.('focus', () => { void refreshOrgIm(); });

  el('office-cancel').addEventListener('click', () => endScan(scan, '', true));

  globalThis.addEventListener?.('pagehide', () => {
    clearBotFields();
    clearLinkFields();
    if (scan && !scan.saving) endScan(scan, '', true);
  });

  el('office-probe').addEventListener('click', async () => {
    if (officeBusy || busyMcp || probing || !personal) return;
    el('office-feedback').textContent = '';
    const revision = ++officeRevision;
    await runOfficeProbe(revision, personalBinding);
  });

  el('office-disconnect').addEventListener('click', async () => {
    if (officeBusy || busyMcp || probing) return;
    officeRevision++;
    officeBusy = true;
    renderOffice();
    try {
      await request('ws-stop').catch(() => {});
      const kv = await readLocal('/kv');
      const previous = savedPersonal(kv);
      if (previous) await write('/secrets/' + slotKey(previous.slot), 'DELETE', undefined, true);
      personal = false;
      personalBinding = '';
      savedOrgBot = false;
      tabTouched = false;
      othersOpen = false;
      probeData = null;
      selectedCap = null;
      setupOpen = false;
      delete kv.personal;
      delete kv.officeProbe;
      await write('/kv', 'PUT', kv);
      textStatus('office-feedback', 'botRemoved');
    } catch { textStatus('office-feedback', 'genericFailure'); }
    finally { officeBusy = false; renderOffice(); }
  });

  function renderSavedLinks(endpoints) {
    renderMcp(endpoints.map(({ module, expiresAt }) => {
      const expiry = mcpExpiry({ expiresAt });
      return { module, ...expiry, status: expiry.expiry === 'expired' ? 'expired' : 'configured' };
    }));
  }

  function renderMcp(status) {
    modules = status;
    const zone = el('mcp-saved-zone');
    const list = el('mcp-modules');
    zone.hidden = status.length === 0;
    list.replaceChildren(...status.map((item) => {
      const li = document.createElement('li');
      const state = document.createElement('span');
      const name = document.createElement('strong');
      name.textContent = t(item.module) ?? item.module;
      const details = document.createElement('small');
      const date = item.expiresAt && new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' }).format(item.expiresAt);
      details.textContent = [t(item.status), item.expiry === 'expiring' && t('expiring'),
        date ? t('expiresOn', { date }) : t('expiryUnknown'),
        item.toolCount !== undefined && t('mcpCount', { count: item.toolCount })].filter(Boolean).join(' · ');
      state.append(name, details);
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'mini';
      button.textContent = t('test');
      button.disabled = ['expired', 'token_required', 'link_required'].includes(item.status);
      button.addEventListener('click', () => withMcp(async () => {
        await testModule(item);
        el('mcp-feedback').textContent = '';
      }));
      li.append(state, button);
      return li;
    }));
    el('mcp-clear').hidden = status.length === 0;
    renderOffice();
  }

  async function testModule(item) {
    const { modules: results } = await request('mcp-test', { module: item.module });
    const result = results.find((entry) => entry.module === item.module);
    if (!result) throw problem('MCP_NOT_CONFIGURED', '');
    renderMcp(modules.map((entry) => entry.module === item.module ? result : entry));
  }

  async function withMcp(action) {
    if (busyMcp || officeBusy || probing) return;
    busyMcp = true;
    renderOffice();
    textStatus('mcp-feedback', 'working');
    try { await action(); }
    catch (error) { textStatus('mcp-feedback', error.code); }
    finally {
      busyMcp = false;
      renderOffice();
    }
  }

  el('mcp-save').addEventListener('click', () => withMcp(async () => {
    const raw = el('mcp-config').value;
    const supplied = el('mcp-token').value.trim();
    clearLinkFields();
    const expires = el('mcp-expiry').value;
    const expiry = expires ? new Date(expires).getTime() : null;
    const { endpoints, token } = parseMcpImport(raw, el('mcp-module').value, expiry, supplied);
    const kv = await readLocal('/kv');
    const { writes, config, obsolete } = prepareMcpSave(storedMcpConfig(kv).endpoints, endpoints, savedPersonal(kv));
    const fresh = [];
    try {
      for (const { key, value, fresh: unused } of writes) {
        await write('/secrets/' + key, 'PUT', { value });
        if (unused) fresh.push(key);
      }
      if (token) await write('/secrets/' + MCP_SECRET, 'PUT', { value: token });
      await write('/kv', 'PUT', { ...kv, mcp: config });
    } catch (error) {
      await Promise.allSettled(fresh.map((key) => write('/secrets/' + key, 'DELETE', undefined, true)));
      throw error;
    }
    setupOpen = false;
    renderSavedLinks(config.endpoints);
    for (const key of obsolete) await write('/secrets/' + key, 'DELETE', undefined, true);
    el('mcp-expiry').value = '';
    renderMcp((await request('mcp-status')).modules);
    const checks = endpoints.filter((entry) => mcpExpiry(entry).expiry !== 'expired');
    while (checks.length) {
      const results = await Promise.allSettled(checks.splice(0, 3).map(testModule));
      if (results.some((item) => item.status === 'rejected')) {
        textStatus('mcp-feedback', 'connection_failed');
        return;
      }
    }
    el('mcp-feedback').textContent = '';
  }));

  el('mcp-clear').addEventListener('click', () => withMcp(async () => {
    const kv = await readLocal('/kv');
    for (const key of [MCP_SECRET, ...MCP_SLOTS.filter((slot) => slot !== savedPersonal(kv)?.slot).map(slotKey)]) {
      await write('/secrets/' + key, 'DELETE', undefined, true);
    }
    await write('/kv', 'PUT', { ...kv, mcp: { revision: crypto.randomUUID(), endpoints: [] } });
    renderMcp([]);
    textStatus('mcp-feedback', 'removed');
  }));

  bc.addEventListener('message', ({ data }) => {
    if (data?.type !== 'host-context-changed') return;
    officeRevision++;
    clearBotFields();
    clearLinkFields();
    el('bot-feedback').textContent = el('mcp-feedback').textContent = el('office-feedback').textContent = '';
    if (scan && !scan.saving) endScan(scan, '', true);
    probeData = null;
    selectedCap = null;
    orgOpenFailed = false;
    void discoverOrgs();
    void hostLanguage().then(() => {
      renderMcp(modules);
      return refreshOffice();
    }).catch(() => textStatus('office-feedback', 'OFFICE_UNAVAILABLE'));
  });

  void discoverOrgs();
  void hostLanguage().then(() => {
    renderOffice();
    void refreshOffice().catch(() => textStatus('office-feedback', 'OFFICE_UNAVAILABLE'));
    void request('mcp-status').then((result) => renderMcp(result.modules))
      .catch(() => textStatus('mcp-feedback', 'genericFailure'));
  });
})();
