var FeishuHelp = (() => {
  var __defProp = Object.defineProperty;
  var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
  var __getOwnPropNames = Object.getOwnPropertyNames;
  var __hasOwnProp = Object.prototype.hasOwnProperty;
  var __export = (target, all) => {
    for (var name in all)
      __defProp(target, name, { get: all[name], enumerable: true });
  };
  var __copyProps = (to, from, except, desc) => {
    if (from && typeof from === "object" || typeof from === "function") {
      for (let key of __getOwnPropNames(from))
        if (!__hasOwnProp.call(to, key) && key !== except)
          __defProp(to, key, { get: () => from[key], enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable });
    }
    return to;
  };
  var __toCommonJS = (mod) => __copyProps(__defProp({}, "__esModule", { value: true }), mod);

  // tooling/help/entry.mjs
  var entry_exports = {};
  __export(entry_exports, {
    catalog: () => catalog,
    handle: () => handle,
    handles: () => handles
  });

  // tooling/help/core.mjs
  var INVITATION_VERSION = "2.5.1";
  var REVIEW_FORMAT = "current-session-invitation-context-v3";
  var DEFAULT_SUMMARY = "\u9080\u8BF7\u4F60\u52A0\u5165\u5F53\u524D\u4F1A\u8BDD\uFF0C\u4E00\u8D77\u67E5\u770B\u4E0A\u4E0B\u6587\u5E76\u534F\u52A9\u5904\u7406\u3002";
  var SHARE_NOTICE = "\u5BF9\u65B9\u5C06\u67E5\u770B\u539F\u4EFB\u52A1\u7684\u5B8C\u6574\u5386\u53F2\u3001\u5DE5\u5177\u7ED3\u679C\u548C\u9644\u4EF6\uFF0C\u5E76\u53EF\u4F7F\u7528\u540C\u4E00\u4E2A Agent \u53CA\u4EFB\u52A1\u73B0\u6709\u6743\u9650\u3002\u9080\u8BF7\u53EF\u8F6C\u53D1\uFF1B\u5173\u95ED\u6C42\u52A9\u4E0D\u4F1A\u505C\u6B62\u4EFB\u52A1\u5171\u4EAB\u3002";
  var HelpError = class extends Error {
    constructor(code, message) {
      super(message);
      this.code = code;
    }
  };
  function fail(code, message) {
    throw new HelpError(code, message);
  }
  function text(value, label, max = 2e3, optional = false) {
    if (optional && (value === void 0 || typeof value === "string" && !value.trim())) return "";
    if (typeof value !== "string" || !value.trim() || value.length > max || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(value))
      fail("INVALID_INPUT", `${label}\u4E0D\u80FD\u4E3A\u7A7A\u4E14\u4E0D\u80FD\u8D85\u8FC7 ${max} \u5B57\u7B26\u3002`);
    return value.trim();
  }
  function requestId(value) {
    if (typeof value !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value))
      fail("INVALID_INPUT", "\u6C42\u52A9\u7F16\u53F7\u65E0\u6548\u3002");
    return value;
  }
  function openId(value) {
    if (typeof value !== "string" || !/^ou_[A-Za-z0-9_-]{4,128}$/.test(value)) fail("INVALID_IDENTITY", "\u98DE\u4E66\u8EAB\u4EFD\u65E0\u6548\uFF0C\u8BF7\u91CD\u65B0\u9009\u62E9\u8054\u7CFB\u4EBA\u3002");
    return value;
  }
  function contactChoices(cache) {
    const users = Array.isArray(cache?.users) ? cache.users : [];
    const normalize = function(value) {
      return typeof value === "string" ? value.trim().replace(/\s+/g, " ").toLowerCase() : "";
    };
    const complete = cache?.firstPage === true && cache.hasMore === false;
    return users.map(function(person) {
      const name = normalize(person.name), email = normalize(person.email);
      const sameName = users.filter(function(other) {
        return other.openId !== person.openId && normalize(other.name) === name;
      });
      const duplicate = sameName.some(function(other) {
        return normalize(other.email) === email;
      });
      return { ...person, selectable: Boolean(name && !duplicate && (email || complete && !sameName.length)) };
    });
  }
  function invitation(value) {
    const input = text(value, "\u5171\u4EAB\u9080\u8BF7", 4096);
    let url;
    try {
      url = new URL(input);
    } catch {
      fail("INVALID_INVITATION", "\u8BF7\u4F7F\u7528 Cindy \u539F\u751F\u201C\u5171\u4EAB\u4EFB\u52A1\u201D\u751F\u6210\u7684\u5B8C\u6574\u9080\u8BF7\u94FE\u63A5\u3002");
    }
    if (url.protocol !== "https:" || url.username || url.password || url.port || url.search || !url.pathname.endsWith("/shared-task/join") || !/^#[A-Za-z0-9_-]{43}(\?app=(cindy|cindycn|cindydev))?$/.test(url.hash))
      fail("INVALID_INVITATION", "\u8FD9\u4E0D\u662F\u539F\u751F\u5171\u4EAB\u4EFB\u52A1\u9080\u8BF7\uFF1B\u666E\u901A session \u94FE\u63A5\u4E0D\u80FD\u7528\u4E8E\u8DE8\u8D26\u53F7\u52A0\u5165\u3002");
    return input;
  }
  function hasContextSummary(value) {
    return typeof value === "string" && value.trim() !== "" && value.trim() !== DEFAULT_SUMMARY;
  }
  function requireContextSummary(value) {
    const summary = text(value, "Agent \u6574\u7406\u7684\u534F\u52A9\u6458\u8981", 1600, true);
    if (!hasContextSummary(summary)) fail("SUMMARY_REQUIRED", "\u8BF7\u7531 Agent \u6839\u636E\u5F53\u524D\u4F1A\u8BDD\u8865\u5145\u534F\u52A9\u6458\u8981\uFF1A\u6B63\u5728\u89E3\u51B3\u7684\u95EE\u9898\u3001\u9700\u8981\u534F\u52A9\u7684\u539F\u56E0\u548C\u5E0C\u671B\u5BF9\u65B9\u5E2E\u52A9\u5B8C\u6210\u4EC0\u4E48\u3002\u4E0D\u8981\u8981\u6C42\u7528\u6237\u624B\u52A8\u586B\u5199\uFF1B\u672A\u77E5\u4FE1\u606F\u5982\u5B9E\u8BF4\u660E\u3002");
    return summary;
  }
  function fields(input) {
    const summary = requireContextSummary(input.summary);
    return {
      title: text(input.title, "\u5F53\u524D\u4F1A\u8BDD\u6807\u9898", 100, true) || "\u5F53\u524D\u4F1A\u8BDD",
      summary
    };
  }
  function invitationFields(record) {
    if (typeof record.fields.summary === "string") return record.fields;
    const old = record.fields;
    const usable = function(value) {
      return typeof value === "string" && value.trim() && !/待补充|待完善|本轮尚未提供/.test(value);
    };
    return {
      title: usable(old.title) ? old.title : "\u5F53\u524D\u4F1A\u8BDD",
      summary: [old.goal, old.blocker, old.question].filter(usable).join("\n") || DEFAULT_SUMMARY
    };
  }
  function needsContextSummary(record) {
    return record.state === "draft" && !hasContextSummary(invitationFields(record).summary);
  }
  function messageContent(record, preview = false) {
    if (!record.sharing && !preview) fail("INVITATION_REQUIRED", "\u5171\u4EAB\u94FE\u63A5\u5C1A\u672A\u5C31\u7EEA\uFF0C\u6682\u4E0D\u80FD\u53D1\u9001\uFF1B\u9700\u5148\u53D6\u5F97\u5F53\u524D\u4F1A\u8BDD\u7684\u539F\u751F\u5171\u4EAB\u9080\u8BF7\u3002");
    const body = invitationFields(record);
    const content = [
      [{ tag: "text", text: `${record.recipient.name}\uFF0C${record.sender.name} \u9080\u8BF7\u4F60\u52A0\u5165\u5F53\u524D Cindy \u4F1A\u8BDD\uFF0C\u4E00\u8D77\u534F\u52A9\u5904\u7406\u3002` }],
      [record.sharing ? { tag: "a", text: "\u52A0\u5165\u4F1A\u8BDD\uFF0C\u4E00\u8D77\u534F\u52A9", href: record.sharing.invitationLink } : { tag: "text", text: "\u3010\u5171\u4EAB\u5165\u53E3\u5C1A\u672A\u751F\u6210\uFF0C\u6B64\u8349\u7A3F\u6682\u4E0D\u80FD\u53D1\u9001\u3011" }],
      [{ tag: "text", text: body.summary }]
    ];
    if (record.note) content.push([{ tag: "text", text: `\u9644\u52A0\u8865\u5145
${record.note}` }]);
    if (record.sharing) content.push([{ tag: "text", text: "\u70B9\u51FB\u4E0A\u65B9\u9080\u8BF7\u8FDB\u5165\u4F1A\u8BDD\uFF0C\u67E5\u770B\u5B8C\u6574\u4E0A\u4E0B\u6587\u5E76\u4E00\u8D77\u8BA8\u8BBA\uFF1B\u4E5F\u53EF\u5728\u98DE\u4E66\u56DE\u590D\u9080\u8BF7\u4EBA\u3002" }]);
    return { zh_cn: { title: "\u9080\u8BF7\u534F\u52A9", content } };
  }
  function publicReceipt(record) {
    return {
      requestId: record.id,
      title: record.fields.title,
      state: record.state,
      revision: record.revision,
      summaryRequired: needsContextSummary(record),
      sender: record.sender ? { name: record.sender.name, openId: record.sender.openId } : null,
      recipient: record.recipient ? { name: record.recipient.name, openId: record.recipient.openId, email: record.recipient.email || "" } : null,
      messageId: record.receipt?.messageId || null,
      chatId: record.receipt?.chatId || null,
      acceptedAt: record.receipt?.acceptedAt || null,
      resolution: record.resolution || null,
      error: record.error || null,
      sharing: record.sharing ? "invitation-attached" : "invitation-required"
    };
  }

  // tooling/help/store.mjs
  var Store = class {
    constructor(fs) {
      this.fs = fs;
      this.queues = /* @__PURE__ */ new Map();
    }
    async get(id) {
      const response = await this.fs({ op: "read", root: "data", path: `helping/requests/${requestId(id)}.json` });
      if (!response.ok) {
        if (response.errorCode === "NOT_FOUND") return null;
        fail("STORAGE_UNAVAILABLE", "\u6C42\u52A9\u8BB0\u5F55\u65E0\u6CD5\u8BFB\u53D6\uFF0C\u5DF2\u505C\u6B62\u64CD\u4F5C\uFF0C\u8BF7\u6062\u590D\u5B58\u50A8\u540E\u91CD\u8BD5\u3002");
      }
      let record;
      try {
        record = JSON.parse(response.content);
      } catch {
        fail("STORAGE_INVALID", "\u6C42\u52A9\u8BB0\u5F55\u635F\u574F\uFF0C\u8BF7\u4FDD\u7559\u6587\u4EF6\u5E76\u8054\u7CFB\u7EF4\u62A4\u8005\u3002");
      }
      if (record?.schema !== 1 || record.id !== id || !record.sessionId || !record.fields || !Number.isInteger(record.revision) || !["draft", "unknown", "sent", "resolved"].includes(record.state) || record.state === "unknown" && (!Number.isFinite(record.firstAttempt) || !record.payload || record.payload.uuid !== record.id) || ["sent", "resolved"].includes(record.state) && (!record.receipt?.messageId || !record.receipt?.chatId))
        fail("STORAGE_INVALID", "\u6C42\u52A9\u8BB0\u5F55\u683C\u5F0F\u4E0D\u517C\u5BB9\uFF0C\u8BF7\u4FDD\u7559\u6587\u4EF6\u5E76\u8054\u7CFB\u7EF4\u62A4\u8005\u3002");
      return record;
    }
    async put(record) {
      const response = await this.fs({ op: "write", root: "data", path: `helping/requests/${requestId(record.id)}.json`, content: JSON.stringify(record) });
      if (!response.ok) fail("STORAGE_UNAVAILABLE", "\u6C42\u52A9\u8BB0\u5F55\u672A\u80FD\u4FDD\u5B58\uFF0C\u8BF7\u6062\u590D\u5B58\u50A8\u540E\u6838\u5BF9\u539F\u8BF7\u6C42\u3002");
    }
    serial(id, operation) {
      requestId(id);
      const previous = this.queues.get(id) || Promise.resolve();
      const next = previous.catch(function() {
      }).then(operation);
      this.queues.set(id, next);
      const queues = this.queues;
      function release() {
        if (queues.get(id) === next) queues.delete(id);
      }
      next.then(release, release);
      return next;
    }
  };

  // tooling/help/feishu.mjs
  function contactEmail(person) {
    for (const value of [person?.enterprise_email, person?.email]) {
      if (typeof value === "string" && value.trim().length <= 320 && /^[^\s@<>\u0000-\u001f\u007f]+@[^\s@<>\u0000-\u001f\u007f]+$/.test(value.trim())) return value.trim();
    }
    return "";
  }
  function normalizedEmail(value) {
    return typeof value === "string" && value.trim().length <= 320 && /^[^\s@<>()（）\[\]{},;，；"'\\\u0000-\u001f\u007f]+@[^\s@<>()（）\[\]{},;，；"'\\\u0000-\u001f\u007f]+$/.test(value.trim()) ? value.trim().toLowerCase() : "";
  }
  function queryEmail(query) {
    if (!query.includes("@")) return "";
    const wrapped = query.match(/^[^@<>()（）]*\(\s*([^()]+?)\s*\)$/) || query.match(/^[^@<>()（）]*（\s*([^（）]+?)\s*）$/) || query.match(/^[^@<>()（）]*<\s*([^<>]+?)\s*>$/);
    const email = normalizedEmail(wrapped ? wrapped[1] : query);
    if (!email) fail("INVALID_INPUT", "\u8BF7\u53EA\u8F93\u5165\u4E00\u4E2A\u5B8C\u6574\u90AE\u7BB1\uFF0C\u6216\u4F7F\u7528\u201C\u59D3\u540D\uFF08\u90AE\u7BB1\uFF09\u201D\u683C\u5F0F\u3002");
    return email;
  }
  function searchData(data, key) {
    if (!data || !Array.isArray(data[key]) || data[key].length > 20 || typeof data.has_more !== "boolean" || data.has_more && (typeof data.page_token !== "string" || !data.page_token || data.page_token.length > 4096))
      fail("INVALID_RESPONSE", "\u8054\u7CFB\u4EBA\u641C\u7D22\u8FD4\u56DE\u4E0D\u5B8C\u6574\uFF0C\u8BF7\u91CD\u8BD5\u3002");
    return data;
  }
  var Feishu = class {
    constructor(operations) {
      this.operations = operations;
    }
    options(account) {
      return { authAccount: text(account, "\u6388\u6743\u8D26\u53F7", 160), noRetry: true, requireEnvelope: true };
    }
    checked(result) {
      if (!result || result.err) {
        const status = result?.status, code = result?.bizCode;
        if (!Number.isInteger(status)) fail("RESULT_UNKNOWN", "\u98DE\u4E66\u54CD\u5E94\u672A\u5B8C\u6574\u53D6\u5F97\uFF0C\u8BF7\u6838\u5BF9\u539F\u8BF7\u6C42\uFF1B\u4E0D\u8981\u65B0\u5EFA\u8BF7\u6C42\u91CD\u590D\u53D1\u9001\u3002");
        const hint = status === 401 || [99991663, 99991668, 20006].includes(code) ? "\u8BF7\u5728 \u98DE\u4E66\u63D2\u4EF6\u8BBE\u7F6E\u4E2D\u91CD\u65B0\u8FDE\u63A5\u672C\u4EBA\u8D26\u53F7\u3002" : status === 403 || [230027, 99991672].includes(code) ? "\u8BF7\u68C0\u67E5\u98DE\u4E66\u5E94\u7528\u6388\u6743\u6743\u9650\u53CA\u8054\u7CFB\u4EBA\u53EF\u89C1\u8303\u56F4\u3002" : status === 429 ? "\u8BF7\u7A0D\u540E\u624B\u52A8\u91CD\u8BD5\u539F\u8BF7\u6C42\u3002" : "\u8BF7\u6838\u5BF9\u98DE\u4E66\u6388\u6743\u4E0E\u8BF7\u6C42\u7ED3\u679C\u3002";
        throw new HelpError("FEISHU_ERROR", `\u98DE\u4E66\u8FD4\u56DE HTTP ${status} / ${Number.isInteger(code) ? code : "UNKNOWN"}\u3002${hint}`);
      }
      return result;
    }
    async identity(account, callId) {
      const result = this.checked(await this.operations.identity(callId, this.options(account)));
      return { openId: openId(result.account?.open_id), name: text(result.account?.name, "\u672C\u4EBA\u59D3\u540D", 200), tenantKey: text(result.tenantKey, "\u98DE\u4E66\u79DF\u6237", 200) };
    }
    async search(account, query, pageToken, callId) {
      const keyword = text(query, "\u59D3\u540D\u6216\u90AE\u7BB1", 100), email = queryEmail(keyword);
      const token = pageToken ? text(pageToken, "\u4E0B\u4E00\u9875\u6807\u8BC6", 4096) : void 0;
      if (email) return this.searchEmail(account, email, token, callId);
      const result = this.checked(await this.operations.search(keyword, 20, token, callId, this.options(account)));
      const data = searchData(result.data, "users");
      const users = data.users.map(function(user) {
        return {
          openId: openId(user.open_id),
          name: text(user.name, "\u8054\u7CFB\u4EBA\u59D3\u540D", 200),
          email: contactEmail(user),
          departmentIds: Array.isArray(user.department_ids) ? user.department_ids.filter(function(part) {
            return typeof part === "string";
          }).slice(0, 6) : []
        };
      });
      const missing = users.filter(function(user) {
        return !user.email;
      });
      if (missing.length) {
        try {
          const profiles = this.checked(await this.operations.batchUsers(missing.map(function(user) {
            return user.openId;
          }), callId, this.options(account)));
          if (Array.isArray(profiles.data?.items)) {
            for (const user of missing) {
              const profile = profiles.data.items.find(function(item) {
                return item?.open_id === user.openId;
              });
              user.email = contactEmail(profile);
            }
          }
        } catch {
        }
      }
      return { users, hasMore: data.has_more, pageToken: data.has_more ? data.page_token : "" };
    }
    async searchEmail(account, email, token, callId) {
      const result = this.checked(await this.operations.searchEmail(email, 20, token, callId, this.options(account)));
      const data = searchData(result.data, "items"), users = [], seen = /* @__PURE__ */ new Set();
      for (const item of data.items) {
        const matched = [item?.meta_data?.enterprise_mail_address, item?.meta_data?.mail_address].find(function(value) {
          return normalizedEmail(value) === email;
        });
        if (!matched) continue;
        const id = openId(item.id);
        if (seen.has(id)) continue;
        seen.add(id);
        users.push({ openId: id, name: "\u90AE\u7BB1\u5339\u914D\u8054\u7CFB\u4EBA", email: matched.trim(), departmentIds: [] });
      }
      if (users.length) {
        try {
          const profiles = this.checked(await this.operations.batchUsers(users.map(function(user) {
            return user.openId;
          }), callId, this.options(account)));
          if (Array.isArray(profiles.data?.items)) {
            for (const user of users) {
              const profile = profiles.data.items.find(function(item) {
                return item?.open_id === user.openId;
              });
              if (typeof profile?.name === "string" && profile.name.trim() && profile.name.length <= 200)
                user.name = profile.name.trim();
              if (Array.isArray(profile?.department_ids)) user.departmentIds = profile.department_ids.filter(function(id) {
                return typeof id === "string";
              }).slice(0, 6);
            }
          }
        } catch {
        }
      }
      const labels = /* @__PURE__ */ new Set();
      for (const user of users) {
        const label = user.name.replace(/\s+/g, " ").toLowerCase();
        if (labels.has(label))
          fail("AMBIGUOUS_RECIPIENT", "\u8FD9\u4E2A\u90AE\u7BB1\u5339\u914D\u5230\u591A\u4E2A\u65E0\u6CD5\u533A\u5206\u7684\u8054\u7CFB\u4EBA\uFF0C\u6682\u4E0D\u80FD\u9009\u62E9\u3002\u8BF7\u5148\u5728\u98DE\u4E66\u6838\u5BF9\u51C6\u786E\u8054\u7CFB\u4EBA\u540E\u91CD\u65B0\u641C\u7D22\u3002");
        labels.add(label);
      }
      return { users, hasMore: data.has_more, pageToken: data.has_more ? data.page_token : "" };
    }
    async send(account, payload, callId, sender) {
      const result = this.checked(await this.operations.send({
        receive_id: openId(payload.receive_id),
        receive_id_type: "open_id",
        msg_type: "post",
        content: payload.content,
        uuid: payload.uuid
      }, callId, this.options(account)));
      const data = result.data;
      if (!data || !/^om_[A-Za-z0-9_-]+$/.test(data.message_id) || !/^oc_[A-Za-z0-9_-]+$/.test(data.chat_id))
        fail("RESULT_UNKNOWN", "\u98DE\u4E66\u672A\u8FD4\u56DE\u5B8C\u6574\u6D88\u606F\u56DE\u6267\uFF0C\u8BF7\u5148\u6838\u5BF9\u539F\u8BF7\u6C42\u3002");
      if (data.sender?.id_type !== "open_id" || data.sender?.sender_type !== "user" || data.sender?.id !== sender.openId || data.msg_type !== "post")
        fail("RECEIPT_IDENTITY_UNKNOWN", `\u6D88\u606F ${data.message_id} \u7684\u53D1\u9001\u8EAB\u4EFD\u56DE\u6267\u4E0E\u9884\u89C8\u4E0D\u4E00\u81F4\uFF0C\u8BF7\u5728\u98DE\u4E66\u6838\u5BF9\uFF0C\u4E0D\u8981\u65B0\u5EFA\u8BF7\u6C42\u91CD\u590D\u53D1\u9001\u3002`);
      return { messageId: data.message_id, chatId: data.chat_id };
    }
  };

  // tooling/help/service.mjs
  var RETRY_WINDOW_MS = 55 * 60 * 1e3;
  var CONTACT_CACHE_MS = 30 * 60 * 1e3;
  var HelpService = class {
    constructor({ store: store2, api: api2, accounts: accounts2, uuid = function() {
      return crypto.randomUUID();
    }, now = Date.now }) {
      this.store = store2;
      this.api = api2;
      this.accounts = accounts2;
      this.uuid = uuid;
      this.now = now;
    }
    async account(id) {
      const list = await this.accounts();
      const account = list.find(function(item) {
        return item.id === id;
      });
      if (!account || account.status !== "connected" || account.scopeStale)
        fail("AUTH_REQUIRED", "\u8BF7\u5728 \u98DE\u4E66\u63D2\u4EF6\u8BBE\u7F6E\u4E2D\u8FDE\u63A5\u672C\u4EBA\u98DE\u4E66\u8D26\u53F7\u5E76\u8865\u9F50\u53D1\u9001\u6743\u9650\u3002");
      return account;
    }
    async read(id, sessionId) {
      const record = await this.store.get(requestId(id));
      if (!record || record.sessionId !== sessionId) fail("NOT_FOUND", "\u5F53\u524D\u4EFB\u52A1\u6CA1\u6709\u8FD9\u6761\u6C42\u52A9\u8BB0\u5F55\u3002");
      return record;
    }
    async prepare(input, sessionId) {
      const id = requestId(input.requestId), summary = fields(input);
      const recipientQuery = text(input.recipientQuery, "\u9080\u8BF7\u5BF9\u8C61\u59D3\u540D\u6216\u90AE\u7BB1", 100, true);
      return this.store.serial(id, async () => {
        const existing = await this.store.get(id);
        if (existing) {
          if (existing.sessionId !== sessionId) fail("REQUEST_CONFLICT", "\u8BE5\u6C42\u52A9\u7F16\u53F7\u5DF2\u7528\u4E8E\u5176\u4ED6\u4EFB\u52A1\uFF0C\u8BF7\u6253\u5F00\u5F53\u524D\u4EFB\u52A1\u7684\u9080\u8BF7\u3002");
          const targetChanged = recipientQuery && recipientQuery !== existing.recipientQuery;
          if (JSON.stringify(existing.fields) !== JSON.stringify(summary) || targetChanged) {
            if (existing.state !== "draft") fail("ALREADY_ATTEMPTED", "\u53D1\u9001\u5F00\u59CB\u540E\u4E0D\u80FD\u66F4\u65B0\u4F1A\u8BDD\u8BF4\u660E\uFF0C\u8BF7\u5148\u6838\u5BF9\u539F\u9080\u8BF7\u3002");
            existing.fields = summary;
            existing.reviewToken = null;
            existing.revision++;
            if (targetChanged) {
              existing.recipientQuery = recipientQuery;
              existing.recipient = null;
              delete existing.contactSearch;
            }
            await this.store.put(existing);
          }
          return existing;
        }
        const record = {
          schema: 1,
          id,
          sessionId,
          fields: summary,
          state: "draft",
          revision: 1,
          createdAt: this.now(),
          reviewToken: null,
          recipientQuery,
          note: ""
        };
        await this.store.put(record);
        return record;
      });
    }
    async bindSharing(id, sessionId, input) {
      if (input.sourceSessionId !== sessionId) fail("SESSION_MISMATCH", "\u5171\u4EAB\u9080\u8BF7\u5FC5\u987B\u5C5E\u4E8E\u5F53\u524D\u539F\u4EFB\u52A1\u3002");
      const sharing = {
        invitationLink: invitation(input.invitationLink),
        sharedTaskId: text(input.sharedTaskId, "\u5171\u4EAB\u4EFB\u52A1\u7F16\u53F7", 128),
        sourceSessionId: sessionId
      };
      return this.store.serial(id, async () => {
        const record = await this.read(id, sessionId);
        if (JSON.stringify(record.sharing) === JSON.stringify(sharing)) return record;
        if (record.state !== "draft") fail("ALREADY_ATTEMPTED", "\u53D1\u9001\u5F00\u59CB\u540E\u4E0D\u80FD\u66FF\u6362\u5171\u4EAB\u9080\u8BF7\u3002");
        if (JSON.stringify(record.sharing) !== JSON.stringify(sharing)) {
          record.sharing = sharing;
          record.reviewToken = null;
          record.revision++;
          await this.store.put(record);
        }
        return record;
      });
    }
    async search(id, sessionId, input, callId) {
      return this.store.serial(id, async () => {
        const record = await this.read(id, sessionId);
        if (record.state !== "draft") fail("ALREADY_ATTEMPTED", "\u53D1\u9001\u5DF2\u5F00\u59CB\uFF0C\u8BF7\u5148\u6838\u5BF9\u8FD9\u6761\u6C42\u52A9\u7684\u7ED3\u679C\u3002");
        await this.account(input.accountId);
        const query = text(input.query, "\u59D3\u540D\u6216\u90AE\u7BB1", 100);
        const result = await this.api.search(input.accountId, query, input.pageToken, callId);
        for (const person of result.users) person.selectionToken = this.uuid();
        record.contactSearch = { ...result, accountId: input.accountId, query, firstPage: !input.pageToken, createdAt: this.now() };
        result.users = record.contactSearch.users = contactChoices(record.contactSearch);
        await this.store.put(record);
        return result;
      });
    }
    contactCache(record) {
      const cache = record.contactSearch;
      if (!cache || record.state !== "draft") return null;
      const expired = !Number.isFinite(cache.createdAt) || this.now() < cache.createdAt || this.now() - cache.createdAt >= CONTACT_CACHE_MS;
      return { ...cache, expired, users: expired ? [] : contactChoices(cache) };
    }
    recipientSelectable(record) {
      const recipient = record.recipient, cache = record.contactSearch;
      if (!recipient || !cache || cache.accountId !== record.accountId) return false;
      return contactChoices(cache).some(function(person) {
        return person.selectable && person.openId === recipient.openId && person.name === recipient.name && (person.email || "") === (recipient.email || "");
      });
    }
    requireRecipient(record) {
      if (!this.recipientSelectable(record)) fail("AMBIGUOUS_RECIPIENT", record.state === "draft" ? "\u73B0\u6709\u8D44\u6599\u65E0\u6CD5\u533A\u5206\u9080\u8BF7\u5BF9\u8C61\uFF0C\u8BF7\u6838\u5BF9\u5B8C\u6574\u90AE\u7BB1\u540E\u91CD\u65B0\u641C\u7D22\u5E76\u9009\u62E9\u3002\u539F\u8349\u7A3F\u548C\u8865\u5145\u5DF2\u4FDD\u7559\u3002" : "\u539F\u6536\u4EF6\u4EBA\u8D44\u6599\u4E0D\u8DB3\u4EE5\u786E\u8BA4\u8EAB\u4EFD\uFF0C\u5DF2\u505C\u6B62\u91CD\u8BD5\u3002\u8BF7\u5148\u5728\u98DE\u4E66\u6838\u5BF9\u539F\u6D88\u606F\uFF0C\u4E0D\u8981\u65B0\u5EFA\u8BF7\u6C42\u91CD\u590D\u53D1\u9001\u3002");
    }
    requireRetryWindow(record, input) {
      const now = this.now();
      if (input.retrySameRequest !== true || now < record.firstAttempt || now - record.firstAttempt >= RETRY_WINDOW_MS)
        fail("RESULT_UNKNOWN", "\u539F\u8BF7\u6C42\u7ED3\u679C\u5F85\u6838\u5BF9\uFF1B\u4EC5\u5728\u9996\u6B21\u53D1\u9001\u540E 55 \u5206\u949F\u5185\u53EF\u624B\u52A8\u91CD\u8BD5\u540C\u4E00\u7F16\u53F7\uFF0C\u8D85\u65F6\u540E\u8BF7\u5148\u5728\u98DE\u4E66\u6838\u5BF9\u3002");
    }
    async review(id, sessionId, input, callId) {
      const note = text(input.note, "\u9644\u52A0\u8865\u5145", 1600, true);
      return this.store.serial(id, async () => {
        const record = await this.read(id, sessionId);
        if (record.state !== "draft") fail("ALREADY_ATTEMPTED", "\u53D1\u9001\u5DF2\u5F00\u59CB\uFF0C\u8BF7\u5148\u6838\u5BF9\u8FD9\u6761\u6C42\u52A9\u7684\u7ED3\u679C\u3002");
        requireContextSummary(invitationFields(record).summary);
        await this.account(input.accountId);
        let recipient;
        if (input.selectionToken) {
          const cache = this.contactCache(record);
          const person = cache?.users.find(function(item) {
            return item.selectionToken === input.selectionToken;
          });
          if (!person || cache.expired || cache.accountId !== input.accountId)
            fail("SELECTION_EXPIRED", "\u8054\u7CFB\u4EBA\u9009\u62E9\u5DF2\u8FC7\u671F\uFF0C\u8BF7\u91CD\u65B0\u641C\u7D22\u5E76\u9009\u62E9\u3002");
          if (!person.selectable) fail("AMBIGUOUS_RECIPIENT", "\u73B0\u6709\u8D44\u6599\u65E0\u6CD5\u533A\u5206\u8FD9\u4F4D\u8054\u7CFB\u4EBA\uFF0C\u8BF7\u6838\u5BF9\u5B8C\u6574\u90AE\u7BB1\u540E\u91CD\u65B0\u641C\u7D22\u3002");
          recipient = { openId: openId(person.openId), name: person.name, email: person.email || "", departmentIds: person.departmentIds };
        } else if (record.accountId === input.accountId && record.recipient) {
          this.requireRecipient(record);
          recipient = record.recipient;
        } else fail("RECIPIENT_REQUIRED", "\u8BF7\u641C\u7D22\u5E76\u9009\u62E9\u51C6\u786E\u8054\u7CFB\u4EBA\u3002");
        const sender = await this.api.identity(input.accountId, callId);
        if (recipient.openId === sender.openId) fail("SELF_REQUEST", "\u9080\u8BF7\u5BF9\u8C61\u4E0E\u53D1\u9001\u8D26\u53F7\u76F8\u540C\uFF0C\u8BF7\u9009\u62E9\u5176\u4ED6\u540C\u4E8B\u534F\u52A9\u3002");
        const changed = record.reviewFormat !== REVIEW_FORMAT || JSON.stringify([record.note, record.accountId, record.recipient, record.sender]) !== JSON.stringify([note, input.accountId, recipient, sender]);
        Object.assign(record, { note, accountId: input.accountId, recipient, sender, reviewFormat: REVIEW_FORMAT });
        if (changed || !record.reviewToken) {
          record.revision++;
          record.reviewToken = record.sharing ? this.uuid() : null;
        }
        await this.store.put(record);
        return record;
      });
    }
    async send(id, sessionId, input, callId) {
      return this.store.serial(id, async () => {
        const record = await this.read(id, sessionId);
        if (record.state === "sent" || record.state === "resolved") return record;
        if (record.state === "draft") requireContextSummary(invitationFields(record).summary);
        if (record.state === "draft" && !record.sharing)
          fail("INVITATION_REQUIRED", "\u5171\u4EAB\u94FE\u63A5\u5C1A\u672A\u5C31\u7EEA\uFF0C\u6682\u4E0D\u80FD\u53D1\u9001\uFF1B\u9700\u5148\u53D6\u5F97\u5F53\u524D\u4F1A\u8BDD\u7684\u539F\u751F\u5171\u4EAB\u9080\u8BF7\u3002");
        if (record.state === "draft" && record.reviewFormat !== REVIEW_FORMAT)
          fail("REVIEW_REQUIRED", "\u9080\u8BF7\u9875\u9762\u5DF2\u66F4\u65B0\uFF0C\u8BF7\u91CD\u65B0\u9884\u89C8\u5F53\u524D\u4F1A\u8BDD\u9080\u8BF7\u540E\u53D1\u9001\u3002");
        if (input.shareAcknowledged !== true || !record.reviewToken || input.reviewToken !== record.reviewToken)
          fail("REVIEW_REQUIRED", "\u8BF7\u91CD\u65B0\u9884\u89C8\u6536\u4EF6\u4EBA\u3001\u5B8C\u6574\u6B63\u6587\u548C\u4EFB\u52A1\u5171\u4EAB\u8303\u56F4\u540E\u53D1\u9001\u3002");
        this.requireRecipient(record);
        const retry = record.state === "unknown";
        if (retry) this.requireRetryWindow(record, input);
        await this.account(record.accountId);
        const sender = await this.api.identity(record.accountId, callId);
        if (sender.openId !== record.sender.openId || sender.tenantKey !== record.sender.tenantKey)
          fail("IDENTITY_CHANGED", "\u5F53\u524D\u98DE\u4E66\u8EAB\u4EFD\u4E0E\u9884\u89C8\u4E0D\u4E00\u81F4\uFF0C\u8BF7\u6062\u590D\u539F\u8D26\u53F7\u540E\u6838\u5BF9\u3002");
        if (record.recipient.openId === sender.openId) fail("SELF_REQUEST", "\u9080\u8BF7\u5BF9\u8C61\u4E0E\u53D1\u9001\u8D26\u53F7\u76F8\u540C\uFF0C\u8BF7\u9009\u62E9\u5176\u4ED6\u540C\u4E8B\u534F\u52A9\u3002");
        if (!retry) {
          record.payload = { receive_id: record.recipient.openId, msg_type: "post", content: JSON.stringify(messageContent(record)), uuid: record.id };
          if (new TextEncoder().encode(record.payload.content).length > 28e3)
            fail("MESSAGE_TOO_LARGE", "\u98DE\u4E66\u6D88\u606F\u8FC7\u957F\uFF0C\u8BF7\u7F29\u77ED\u6458\u8981\u540E\u91CD\u65B0\u9884\u89C8\u3002");
          record.firstAttempt = this.now();
        }
        if (!record.payload || record.payload.uuid !== record.id) fail("STORAGE_INVALID", "\u539F\u8BF7\u6C42\u5185\u5BB9\u4E0D\u5B8C\u6574\uFF0C\u5DF2\u505C\u6B62\u53D1\u9001\u3002");
        record.state = "unknown";
        record.error = null;
        await this.store.put(record);
        if (retry) this.requireRetryWindow(record, input);
        try {
          const receipt = await this.api.send(record.accountId, record.payload, callId, record.sender);
          record.receipt = { ...receipt, acceptedAt: this.now() };
          record.state = "sent";
          await this.store.put(record);
        } catch (error) {
          if (record.receipt) fail("RECEIPT_NOT_SAVED", `\u98DE\u4E66\u5DF2\u8FD4\u56DE\u6D88\u606F ${record.receipt.messageId}\uFF0C\u4F46\u672C\u673A\u56DE\u6267\u4FDD\u5B58\u5931\u8D25\u3002\u8BF7\u5728\u98DE\u4E66\u6838\u5BF9\uFF0C\u4E0D\u8981\u65B0\u5EFA\u8BF7\u6C42\u91CD\u590D\u53D1\u9001\u3002`);
          record.error = {
            code: error instanceof HelpError ? error.code : "RESULT_UNKNOWN",
            message: error instanceof HelpError ? error.message : "\u8BF7\u6C42\u7ED3\u679C\u672A\u53D6\u5F97\uFF0C\u8BF7\u6838\u5BF9\u98DE\u4E66\u540E\u518D\u51B3\u5B9A\u662F\u5426\u91CD\u8BD5\u539F\u8BF7\u6C42\u3002"
          };
          await this.store.put(record);
        }
        return record;
      });
    }
    async resolve(id, sessionId, summary) {
      return this.store.serial(id, async () => {
        const record = await this.read(id, sessionId);
        if (!["sent", "resolved"].includes(record.state)) fail("SEND_NOT_CONFIRMED", "\u53EA\u6709\u5DF2\u786E\u8BA4\u53D1\u9001\u7684\u6C42\u52A9\u624D\u80FD\u8BB0\u5F55\u7B54\u590D\u3002");
        record.resolution = { summary: text(summary, "\u4EBA\u5DE5\u5E26\u56DE\u7684\u7B54\u590D", 4e3), recordedAt: this.now(), source: "user-provided" };
        record.state = "resolved";
        await this.store.put(record);
        return record;
      });
    }
    view(record) {
      let message = null;
      const summaryRequired = needsContextSummary(record);
      const recipientSelectionRequired = Boolean(record.recipient && !this.recipientSelectable(record));
      if (record.payload) {
        try {
          message = JSON.parse(record.payload.content);
        } catch {
          fail("STORAGE_INVALID", "\u539F\u9080\u8BF7\u6B63\u6587\u65E0\u6CD5\u8BFB\u53D6\uFF0C\u8BF7\u4FDD\u7559\u539F\u8BB0\u5F55\u5E76\u6838\u5BF9\u3002");
        }
      } else if (!summaryRequired && !recipientSelectionRequired && record.recipient && record.sender && record.reviewFormat === REVIEW_FORMAT) message = messageContent(record, true);
      return {
        ...publicReceipt(record),
        fields: invitationFields(record),
        note: record.note || "",
        recipientQuery: record.recipientQuery || "",
        accountId: record.accountId || "",
        recipientSelectionRequired,
        sharing: record.sharing || null,
        reviewToken: !summaryRequired && !recipientSelectionRequired && (record.state !== "draft" || record.reviewFormat === REVIEW_FORMAT) ? record.reviewToken : null,
        shareNotice: SHARE_NOTICE,
        message,
        contactSearch: this.contactCache(record),
        canRetry: record.state === "unknown" && !recipientSelectionRequired && record.recipient?.openId !== record.sender?.openId && this.now() >= record.firstAttempt && this.now() - record.firstAttempt < RETRY_WINDOW_MS
      };
    }
  };

  // tooling/help/entry.mjs
  async function accounts() {
    const response = await fetch("/oauth");
    if (!response.ok) throw new HelpError("HOST_ACCESS_FAILED", `Cindy \u8D26\u53F7\u914D\u7F6E\u6682\u4E0D\u53EF\u7528\uFF08HTTP ${response.status}\uFF09\uFF0C\u8BF7\u5728 \u98DE\u4E66\u63D2\u4EF6\u8BBE\u7F6E\u4E2D\u91CD\u8BD5\u3002`);
    const providers = await response.json();
    if (!Array.isArray(providers)) throw new HelpError("HOST_RESPONSE_INVALID", "Cindy \u8D26\u53F7\u5217\u8868\u683C\u5F0F\u65E0\u6548\uFF0C\u8BF7\u5237\u65B0\u63D2\u4EF6\u3002");
    const source = providers.find(function(item) {
      return item.key === "feishu_account";
    });
    if (!source || !Array.isArray(source.accounts)) return [];
    return source.accounts.map(function(account) {
      return { id: account.id, label: account.label, status: account.status, scopeStale: account.scopeStale === true };
    });
  }
  var store = new Store(function(request) {
    return cindy.fs(request);
  });
  var feishu = new Feishu({
    identity: function(callId, options) {
      return fetchConnectedAccount(callId, options);
    },
    search: function(query, size, token, callId, options) {
      return searchFeishuUsers(query, size, token, callId, options);
    },
    // Reuse the Feishu plugin's existing contact email-search API contract with the explicitly selected account.
    searchEmail: function(query, size, token, callId, options) {
      return api(Object.assign({}, options, {
        url: API + "/open-apis/contact/v3/users/search" + qs({ page_size: size, page_token: token }),
        method: "POST",
        body: { query },
        callId
      }));
    },
    batchUsers: function(ids, callId, options) {
      return OPS.contact_batch_get_users.run({ open_ids: ids }, callId, options);
    },
    send: function(payload, callId, options) {
      return OPS.im_send_message.run(payload, callId, options);
    }
  });
  var service = new HelpService({ store, api: feishu, accounts });
  var modelTools = ["help_prepare", "help_attach_invitation", "help_get", "help_record_answer"];
  var appTools = ["help_read_form", "help_list_accounts", "help_search_people", "help_review", "help_send"];
  function handles(name) {
    return modelTools.includes(name) || appTools.includes(name);
  }
  function catalog() {
    return {
      category: "help",
      version: INVITATION_VERSION,
      tools: modelTools,
      manual: "helping",
      instructions: "\u9ED8\u8BA4\u9080\u8BF7\u540C\u4E8B\u52A0\u5165\u5F53\u524D\u4F1A\u8BDD\u3002\u5148\u8BFB helping \u624B\u518C\u3002Agent \u5FC5\u987B\u6839\u636E\u5F53\u524D\u4EFB\u52A1\u4E0A\u4E0B\u6587\u81EA\u52A8\u586B\u5199 summary\uFF0C\u7528\u4E24\u5230\u56DB\u53E5\u8BF4\u660E\u5177\u4F53\u95EE\u9898\u3001\u8FDB\u5C55\u6216\u5361\u70B9\u3001\u9080\u8BF7\u539F\u56E0\u3001\u534F\u52A9\u76EE\u6807\u548C\u5E0C\u671B\u5BF9\u65B9\u505A\u4EC0\u4E48\uFF0C\u6536\u4EF6\u4EBA\u65E0\u9700\u5148\u6253\u5F00\u4F1A\u8BDD\u5C31\u80FD\u7406\u89E3\u8BF7\u6C42\u3002\u53EA\u5199\u5DF2\u77E5\u4E8B\u5B9E\uFF0C\u672A\u77E5\u539F\u56E0\u5982\u5B9E\u8BF4\u660E\uFF0C\u4E0D\u590D\u5236\u5B8C\u6574\u5386\u53F2\u6216\u65E0\u5173\u79C1\u5BC6\u4FE1\u606F\u3002\u4E0D\u8981\u7D22\u8981\u624B\u52A8\u8868\u5355\uFF0C\u4E0D\u586B\u5360\u4F4D\uFF0C\u4E0D\u7701\u7565\u6458\u8981\u6216\u53EA\u5199\u8BF7\u6765\u5E2E\u5FD9\u3002\u6807\u9898\u56FA\u5B9A\u4E3A\u9080\u8BF7\u534F\u52A9\uFF0C\u6B63\u6587\u79F0\u4F1A\u8BDD\u3002\u5DF2\u6307\u5B9A\u7684\u9080\u8BF7\u5BF9\u8C61\u653E\u5165 recipientQuery\uFF1B\u901A\u8FC7 cindy_helper \u53D6\u5F97\u5F53\u524D\u4EFB\u52A1\u771F\u5B9E\u9080\u8BF7\u540E\uFF0C\u7528\u9876\u5C42 help_prepare \u5C06\u56DE\u6267\u653E\u5165 sharing\u3002\u7528\u6237\u6838\u5BF9\u6458\u8981\u3001\u5BF9\u8C61\u4E0E\u5171\u4EAB\u8303\u56F4\u540E\u81EA\u884C\u53D1\u9001\u3002\u6062\u590D\u7528 help_get\uFF0C\u66F4\u65B0\u672A\u53D1\u9001\u8349\u7A3F\u6CBF\u7528\u539F\u7F16\u53F7 help_prepare \u5E76\u4FDD\u7559\u7528\u6237\u8865\u5145\u3002"
    };
  }
  function formResult(record, message) {
    const receipt = publicReceipt(record);
    if (receipt.summaryRequired) message = "\u539F\u8349\u7A3F\u5DF2\u4FDD\u7559\uFF0C\u4F46\u534F\u52A9\u6458\u8981\u5C1A\u672A\u8865\u9F50\u3002\u8BF7\u7531 Agent \u6839\u636E\u5F53\u524D\u4EFB\u52A1\u4E0A\u4E0B\u6587\u603B\u7ED3\u5177\u4F53\u95EE\u9898\u3001\u534F\u52A9\u539F\u56E0\u548C\u76EE\u6807\uFF0C\u6CBF\u7528\u6B64 requestId \u8C03\u7528 help_prepare \u8865\u5199 summary\uFF1B\u539F\u8054\u7CFB\u4EBA\u3001\u8865\u5145\u548C\u9080\u8BF7\u4F1A\u4FDD\u7559\u3002\u4E0D\u8981\u8981\u6C42\u7528\u6237\u624B\u52A8\u586B\u5199\uFF0C\u4E5F\u4E0D\u8981\u76F4\u63A5\u63D0\u793A\u53D1\u9001\u3002";
    if (record.state === "draft" && !record.sharing) message += " \u82E5\u6267\u884C\u6B64\u4EFB\u52A1\u7684 Cindy \u7ECF\u516C\u5F00\u5DE5\u5177\u53D1\u73B0\u786E\u8BA4\u7F3A\u5C11 create_shared_task_invitation\uFF0C\u8BF7\u544A\u77E5\u7528\u6237\uFF1A\u5F53\u524D Cindy \u4E0D\u652F\u6301\u81EA\u52A8\u751F\u6210\u5171\u4EAB\u9080\u8BF7\uFF0C\u8BF7\u66F4\u65B0\u6267\u884C\u6B64\u4EFB\u52A1\u7684\u7535\u8111\u4E0A\u7684 Cindy \u540E\u7EE7\u7EED\uFF1B\u8349\u7A3F\u5DF2\u4FDD\u7559\uFF0C\u98DE\u4E66\u6587\u6863\u3001\u6D88\u606F\u7B49\u5176\u4ED6\u529F\u80FD\u53EF\u7EE7\u7EED\u4F7F\u7528\u3002\u63A5\u53E3\u5B58\u5728\u4F46\u8FD4\u56DE\u4E0D\u652F\u6301\u65F6\u4FDD\u7559\u5BBF\u4E3B\u539F\u9519\u8BEF\uFF0C\u53EF\u80FD\u662F\u7535\u8111\u6216\u670D\u52A1\u5668\u5C1A\u4E0D\u652F\u6301\uFF0C\u4E0D\u627F\u8BFA\u4EC5\u66F4\u65B0\u5BA2\u6237\u7AEF\u5373\u53EF\u89E3\u51B3\u3002\u6743\u9650\u62D2\u7EDD\u3001\u8D26\u53F7\u5931\u6548\u3001\u7F51\u7EDC\u9519\u8BEF\u6216\u6682\u672A\u9644\u5165\u9080\u8BF7\u4E0D\u80FD\u5F53\u4F5C\u7248\u672C\u4E0D\u652F\u6301\uFF0C\u987B\u62A5\u544A\u539F\u9519\u8BEF\uFF1B\u4E0D\u53CD\u590D\u8C03\u7528\u7F3A\u5931\u63A5\u53E3\uFF0C\u4E0D\u81EA\u52A8\u5347\u7EA7\u3002";
    return { content: [{ type: "text", text: message }], structuredContent: receipt, _meta: { form: service.view(record) } };
  }
  async function dispatch(msg) {
    const input = msg.args || {};
    const sessionId = text(input.session_context?.session_id, "\u5F53\u524D Cindy \u4EFB\u52A1\u8EAB\u4EFD", 160);
    if (msg.tool === "help_prepare") {
      let record = await service.prepare(input, sessionId);
      if (input.sharing) record = await service.bindSharing(input.requestId, sessionId, input.sharing);
      return formResult(record, record.sharing ? "\u5F53\u524D\u4F1A\u8BDD\u9080\u8BF7\u5DF2\u51C6\u5907\u597D\u3002\u7528\u6237\u53EA\u9700\u786E\u8BA4\u9080\u8BF7\u5BF9\u8C61\uFF0C\u53EF\u9009\u8865\u5145\u540E\u53D1\u9001\u3002" : "\u5F53\u524D\u4F1A\u8BDD\u8BF4\u660E\u5DF2\u81EA\u52A8\u4FDD\u5B58\u3002\u5148\u53D1\u73B0 cindy_helper \u7684 control \u7C7B\u76EE\uFF0C\u786E\u8BA4\u5B58\u5728 create_shared_task_invitation \u540E\u624D\u8C03\u7528\uFF08\u9ED8\u8BA4\u5F53\u524D\u4EFB\u52A1\uFF09\uFF0C\u5C06\u771F\u5B9E\u56DE\u6267 sessionId \u6620\u5C04\u5230 sourceSessionId\uFF0C\u8FDE\u540C sharedTaskId\u3001invitationLink \u4EA4\u7ED9 help_attach_invitation\u3002\u5B8C\u6210\u9080\u8BF7\u51C6\u5907\u518D\u63D0\u793A\u7528\u6237\u53D1\u9001\uFF1B\u4E0D\u8981\u8BA9\u7528\u6237\u586B\u5199\u6807\u9898\u3001\u6B63\u6587\u6216\u95EE\u9898\u6765\u4EE3\u66FF\u5171\u4EAB\u51C6\u5907\uFF0C\u4E0D\u8C03\u7528\u5176\u4ED6\u63D2\u4EF6\u6216\u81EA\u9020\u94FE\u63A5\u3002");
    }
    if (msg.tool === "help_attach_invitation") return formResult(await service.bindSharing(input.requestId, sessionId, input), "\u539F\u751F\u5171\u4EAB\u9080\u8BF7\u5DF2\u9644\u5165\u8349\u7A3F\uFF1B\u5C1A\u672A\u53D1\u9001\u98DE\u4E66\u901A\u77E5\u3002");
    if (msg.tool === "help_get" || msg.tool === "help_read_form") {
      const result = formResult(await service.read(input.requestId, sessionId), "\u5DF2\u8BFB\u53D6\u5F53\u524D\u6C42\u52A9\u8BB0\u5F55\u3002");
      if (msg.tool === "help_read_form") result._meta.accounts = await accounts();
      return result;
    }
    if (msg.tool === "help_list_accounts") return { structuredContent: { accounts: await accounts() }, content: [] };
    if (msg.tool === "help_search_people") return { structuredContent: await service.search(input.requestId, sessionId, input, msg.callId), content: [] };
    if (msg.tool === "help_review") {
      const record = await service.review(input.requestId, sessionId, input, msg.callId);
      return formResult(record, record.sharing ? "\u9080\u8BF7\u9884\u89C8\u5DF2\u751F\u6210\uFF0C\u8BF7\u6838\u5BF9\u5185\u5BB9\u548C\u5171\u4EAB\u8303\u56F4\u3002" : "\u8349\u7A3F\u9884\u89C8\u5DF2\u751F\u6210\uFF0C\u8054\u7CFB\u4EBA\u548C\u8865\u5145\u5DF2\u4FDD\u5B58\uFF1B\u5171\u4EAB\u94FE\u63A5\u5C1A\u672A\u5C31\u7EEA\uFF0C\u6682\u4E0D\u80FD\u53D1\u9001\u3002");
    }
    if (msg.tool === "help_send") {
      const record = await service.send(input.requestId, sessionId, input, msg.callId);
      return formResult(record, record.state === "sent" ? `\u98DE\u4E66\u5DF2\u63A5\u53D7\u6D88\u606F\uFF0C\u6D88\u606F\u7F16\u53F7 ${record.receipt.messageId}\u3002\u8FD9\u4E0D\u4EE3\u8868\u5BF9\u65B9\u5DF2\u8BFB\u6216\u5DF2\u56DE\u590D\u3002` : record.state === "resolved" ? "\u8BE5\u6C42\u52A9\u5DF2\u8BB0\u5F55\u7B54\u590D\uFF0C\u6CA1\u6709\u518D\u6B21\u53D1\u9001\u3002" : "\u53D1\u9001\u7ED3\u679C\u5F85\u6838\u5BF9\uFF1B\u8BB0\u5F55\u5DF2\u4FDD\u7559\uFF0C\u6CA1\u6709\u81EA\u52A8\u91CD\u53D1\u3002");
    }
    if (msg.tool === "help_record_answer") return formResult(await service.resolve(input.requestId, sessionId, input.summary), "\u5DF2\u4FDD\u5B58\u4EBA\u5DE5\u5E26\u56DE\u7684\u7B54\u590D\uFF1B\u539F\u751F\u4EFB\u52A1\u5171\u4EAB\u4FDD\u6301\u539F\u72B6\u6001\u3002");
    throw new HelpError("UNKNOWN_TOOL", "\u672A\u8BC6\u522B\u7684\u98DE\u4E66\u6C42\u52A9\u64CD\u4F5C\u3002");
  }
  async function handle(msg) {
    try {
      return await dispatch(msg);
    } catch (error) {
      return {
        isError: true,
        content: [{ type: "text", text: error instanceof HelpError ? error.message : "\u98DE\u4E66\u6C42\u52A9\u64CD\u4F5C\u672A\u5B8C\u6210\u3002\u8BF7\u91CD\u65B0\u8BFB\u53D6\u539F\u6C42\u52A9\u8BB0\u5F55\u6838\u5BF9\u72B6\u6001\uFF1B\u4E0D\u8981\u65B0\u5EFA\u8BF7\u6C42\u91CD\u590D\u53D1\u9001\u3002" }],
        structuredContent: { errorCode: error instanceof HelpError ? error.code : "HELP_OPERATION_FAILED" }
      };
    }
  }
  return __toCommonJS(entry_exports);
})();
