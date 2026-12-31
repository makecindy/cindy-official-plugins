/**
 * GitLab · 电子脑 —— 内置的 GitLab 服务意识(PAT 模式,自建 / 多实例)。
 *
 * id/指令保留 cindy- 官方命名空间；显示名直接使用 GitLab。
 *
 * 工作方式:
 * - 多连接动态白名单:ghost.json 声明 network.connections(key: gitlab_conn),
 *   没有静态 hosts——用户在设置页逐条添加「实例地址 + PAT」,每条连接由主机
 *   弹窗确认后放行该域名并把 token 存入保险库;cindy.fetch 打到某实例时主机按
 *   URL 命中的连接自动注入 PRIVATE-TOKEN,本文件没有也不可能有任何 token 字节;
 * - 实例选择:每个操作都可带 instance(连接 id 或实例地址),省略走默认连接,
 *   只配了一条时用它;连接列表每次 tool-call 现查 GET /connections(列表极小);
 * - 工具面 = 两段式目录(FORGE_GUIDE §3.5):只声明 list_tools / call_tool 两个
 *   元工具,107 个操作按 20 个类目放在本文件的 OPS 表里——与老 lizi_gitlab MCP
 *   的渐进式外形一致,主 agent 零学习成本;改工具只更新意识、不发应用版本;
 * - project 级操作必须显式传 project_path:沙箱无文件系统,不能像老 MCP 那样从
 *   会话 workdir 的 git remote 推导,由主 agent 自己推导后传入;
 * - 交卷护栏:默认递归剥掉响应里的 avatar_url 与 _links(GitLab 的 web_url 是
 *   人看的页面地址,保留);仅在调用方显式传 out_file 时经 fs 槽把完整 JSON 写进
 *   会话工作目录并返回路径,未传 out_file 且超 50KB 时直接截断并提示分页/缩小范围
 *   或显式传 out_file,避免在只读查询时静默污染用户的 Git 工作区;
 *   call_tool 传 raw=true 拿原样 JSON(写盘内容与内联同口径,raw 决定剥不剥;
 *   list_project_variables 的 value 剥除是防泄密行为,raw 与落盘都不豁免);
 * - 仓库归档:老 MCP 只返 URL 让调用方自己带 token 下载,这里升级为真下载落盘
 *   (as:'file' + save_dir 票据);项目附件上传走用户附件过户的指纹通道。
 */

/* global cindy */

/** 交卷体量护栏(与 cindy-github 同款)。 */
var RESULT_MAX_CHARS = 50 * 1000;
/** ghost.json network.connections 里声明的连接槽 key。 */
var CONNECTION_KEY = 'gitlab_conn';

/* ── 基础工具 ───────────────────────────────────────────────────────── */

function fail(message) {
  return { ok: false, message: message };
}

/**
 * 查询串拼装。GitLab 的数组参数(如 assignee_username[])要求 `k[]=a&k[]=b`
 * 形式,不能像 GitHub 那样重复裸 k= —— 与老 GitlabClient.qs 对齐:key 已带
 * `[]` 就照原样多次 append,否则自动补 `[]`。
 */
function qs(params) {
  var parts = [];
  for (var k in params) {
    if (!Object.prototype.hasOwnProperty.call(params, k)) continue;
    var v = params[k];
    if (v === undefined || v === null || v === '') continue;
    if (Array.isArray(v)) {
      if (!v.length) continue;
      var ak = k.slice(-2) === '[]' ? k : k + '[]';
      for (var i = 0; i < v.length; i++) {
        var item = v[i];
        if (item === undefined || item === null || item === '') continue;
        parts.push(encodeURIComponent(ak) + '=' + encodeURIComponent(String(item)));
      }
      continue;
    }
    parts.push(encodeURIComponent(k) + '=' + encodeURIComponent(String(v)));
  }
  return parts.length ? '?' + parts.join('&') : '';
}

/** 分页参数透传(GitLab 通用 per_page / page)。 */
function pg(a) {
  return { per_page: a.per_page, page: a.page };
}

/** 从附件地址 / 指纹串里抽 64 位媒体总仓指纹(与 cindy-art 同款)。 */
function extractHash(s) {
  if (typeof s !== 'string') return null;
  var m = s.match(/[0-9a-f]{64}/);
  return m ? m[0] : null;
}

/** HTTP 状态 → 人话(401 到这里 = 该实例的 token 没填或已失效)。 */
function classifyStatus(status, bodySnippet) {
  if (status === 401) return 'GitLab token 未配置或已失效,请到主界面侧边栏「插件」→「GitLab」详情页重新填写该实例的 token,或在本机运行 glab auth login 重新登录';
  if (status === 403) return '没有权限(HTTP 403,token scope 不够或无该项目权限):' + bodySnippet;
  if (status === 404) return '对象不存在或无访问权(HTTP 404;project_path 是否拼对?)';
  if (status === 409) return 'GitLab 资源冲突(HTTP 409):' + bodySnippet;
  if (status === 422) return 'GitLab 拒绝了请求参数(HTTP 422):' + bodySnippet;
  if (status === 429) return 'GitLab 接口限流(HTTP 429),请稍后重试';
  return 'GitLab API 返回 HTTP ' + status + ':' + bodySnippet;
}

/* ── 连接解析(多实例) ─────────────────────────────────────────────── */

/**
 * 解析本次操作要打的 GitLab 连接。优先级:args.instance(匹配连接 id 或
 * 实例地址)> 默认连接 > 只有一条时用它;都没有 → 结构化错误引导去设置页。
 * 连接列表每次现查(数据面 GET /connections,列表极小,不做跨调用缓存)。
 */
async function resolveInstance(a) {
  var list;
  try {
    list = await (await fetch('/connections')).json();
  } catch (e) {
    return { err: '读取 GitLab 连接配置失败:' + (e && e.message ? e.message : String(e)) };
  }
  var slot = null;
  if (Array.isArray(list)) {
    for (var i = 0; i < list.length; i++) {
      if (list[i] && list[i].key === CONNECTION_KEY) { slot = list[i]; break; }
    }
  }
  var conns = (slot && Array.isArray(slot.connections)) ? slot.connections : [];
  if (!conns.length) {
    return { err: '尚未连接任何 GitLab 实例——请用户到主界面侧边栏「插件」→「GitLab」详情页添加实例地址与 Personal Access Token,或在本机用 glab auth login 登录' };
  }
  var hosts = conns.map(function (cn) { return cn.host; });
  if (a && a.instance) {
    // instance 既可传连接 id 也可传实例地址;地址侧容忍带协议/尾斜杠/大小写
    // 的写法(主机存储的 host 恒为小写)。
    var want = String(a.instance).replace(/^https?:\/\//i, '').replace(/\/+$/, '').toLowerCase();
    for (var j = 0; j < conns.length; j++) {
      if (conns[j].id === a.instance || conns[j].host === want) return conns[j];
    }
    return { err: '找不到 instance 对应的 GitLab 连接:' + a.instance + '(已配置:' + hosts.join(' / ') + ')' };
  }
  for (var d = 0; d < conns.length; d++) {
    if (conns[d].isDefault) return conns[d];
  }
  if (conns.length === 1) return conns[0];
  return { err: '配置了多个 GitLab 实例且没有默认连接——在 args 里传 instance 指定(已配置:' + hosts.join(' / ') + '),或到主界面侧边栏「插件」→「GitLab」详情页设默认' };
}

/** 实例级操作的 API base 解析(不需要 project_path)。 */
async function apiBase(a) {
  var inst = await resolveInstance(a);
  if (inst.err) return inst;
  return { base: 'https://' + inst.host + '/api/v4', inst: inst };
}

/**
 * project 级操作的校验与 base 拼装。GitLab 用整体 URL-encode 的 project path
 * 当路径段(group/sub/proj → group%2Fsub%2Fproj),与老 GitlabClient 同口径。
 */
async function projBase(a) {
  if (!a.project_path) {
    return { err: 'project 级操作必须显式传 project_path(如 "group/subgroup/project";在 git 仓库里工作时,主 agent 可用 `git remote get-url origin` 推导后传入)' };
  }
  var r = await apiBase(a);
  if (r.err) return r;
  return { base: r.base, proj: r.base + '/projects/' + encodeURIComponent(String(a.project_path)), inst: r.inst };
}

/* ── HTTP ───────────────────────────────────────────────────────────── */

/**
 * 统一的 GitLab REST 调用。PRIVATE-TOKEN 由主机按 URL 命中的连接自动注入,
 * 这里只管 URL / 方法 / 体。成功 { data, status, headers },失败 { err }。
 * - 304:幂等写端点(star 已 star / unstar 未 star)的"状态已一致"成功语义,
 *   GitLab 不返 body,视为成功 no-op(与老 GitlabClient 特判对齐);
 * - 空体成功(204 / Content-Length: 0)短路,避免 JSON.parse 抛错误报;
 * - opts.text = true:raw 文本端点(files/:path/raw、jobs/:id/trace)直接
 *   透传 body 字符串,不做 JSON 解析。
 */
async function api(opts) {
  var req = {
    url: opts.url,
    method: opts.method || 'GET',
    headers: { Accept: 'application/json' },
    callId: opts.callId,
  };
  if (opts.body !== undefined) {
    req.headers['Content-Type'] = 'application/json';
    req.body = JSON.stringify(opts.body);
  }
  var r = await cindy.fetch(req);
  if (!r.ok) return { err: r.message };
  if (r.status === 304) {
    return {
      data: { no_op: true, status: 304, note: 'GitLab 返回 304:状态已与目标一致(如已 star / 未 star),视为成功' },
      status: 304,
      headers: r.headers || {},
    };
  }
  if (r.status < 200 || r.status >= 300) {
    var snippet = typeof r.body === 'string' ? r.body.slice(0, 300) : '';
    return { err: classifyStatus(r.status, snippet), status: r.status };
  }
  if (opts.text) return { data: typeof r.body === 'string' ? r.body : '', status: r.status, headers: r.headers || {} };
  var data = null;
  if (r.body) {
    try {
      data = JSON.parse(r.body);
    } catch (e) {
      data = r.body;
    }
  }
  return { data: data, status: r.status, headers: r.headers || {} };
}

/**
 * 瘦身:GitLab 响应比 GitHub 干净得多(没有满屏 API 链接字段),web_url 是
 * 人看的页面地址(等价 GitHub html_url)要保留——只递归剥掉 avatar_url 与
 * _links 对象(user / author / assignee 等嵌套里的头像同样被这条规则覆盖)。
 * raw=true 时跳过。
 */
function slim(value) {
  if (Array.isArray(value)) return value.map(slim);
  if (value && typeof value === 'object') {
    var out = {};
    for (var k in value) {
      if (!Object.prototype.hasOwnProperty.call(value, k)) continue;
      if (k === 'avatar_url' || k === '_links') continue;
      out[k] = slim(value[k]);
    }
    return out;
  }
  return value;
}

/**
 * 交卷:默认瘦身;仅在调用方显式传 out_file 时经 fs 槽把完整 JSON 写进会话
 * 工作目录并返回文件路径(写盘跟随会话权限模式,被拒/失败/远程工作区时回落)。
 * 未传 out_file 且超长时不自动写工作目录(避免在只读查询时静默污染 Git 工作区),
 * 直接返回截断预览与分页/显式 out_file 提示。
 */
async function deliver(data, raw, outFile, callId) {
  var payload = raw ? data : slim(data === undefined ? null : data);
  var text = JSON.stringify(payload === undefined ? null : payload);
  var targetFile = typeof outFile === 'string' && outFile.trim() ? outFile.trim() : null;
  if (!targetFile && text.length <= RESULT_MAX_CHARS) return { ok: true, result: { data: payload } };
  var spillNote = null;
  if (targetFile) {
    if (callId) {
      var w = await cindy.send({
        type: 'fs-request', op: 'write', root: 'workdir',
        path: targetFile, content: text, callId: callId,
      });
      if (w && w.ok) {
        return {
          ok: true,
          result: {
            saved_to: w.path,
            bytes: w.bytes,
            hint: '完整结果已写入会话工作目录的该相对路径,用文件工具读取或交给脚本处理',
          },
        };
      }
      spillNote = w && w.message ? '落盘未成功(' + w.message + ')' : '落盘未成功';
    } else {
      spillNote = '落盘未成功';
    }
  }
  if (text.length <= RESULT_MAX_CHARS) {
    // 点名 out_file 但写盘被拒/失败,体量本身不超:内联交卷并如实附注。
    return { ok: true, result: { data: payload, note: spillNote } };
  }
  return {
    ok: true,
    result: {
      truncated: true,
      total_chars: text.length,
      hint:
        (spillNote ? spillNote + ';' : '') +
        (spillNote
          ? '响应过大已截断——用 per_page / page 分页,或换更窄的操作(如 get 单条)'
          : '响应过大已截断——用 per_page / page 分页、换更窄的操作(如 get 单条),或在需要落盘时显式传 out_file'),
      preview: text.slice(0, RESULT_MAX_CHARS),
    },
  };
}

/** 下载文件(仓库归档)到用户目录:须 save_dir 票据。 */
async function downloadFile(url, a, callId, suggestedName) {
  if (!a.save_deposit || !a.save_deposit.token) {
    return { err: '下载需要落盘目录——请主 agent 调 ghost_call 时把目标目录绝对路径放在顶层 save_dir 参数' };
  }
  var r = await cindy.fetch({
    url: url,
    as: 'file',
    saveTo: { token: a.save_deposit.token, filename: a.filename || suggestedName },
    timeoutMs: 300000,
    callId: callId,
  });
  if (!r.ok) return { err: r.message };
  if (!r.file) {
    var snippet = typeof r.body === 'string' ? r.body.slice(0, 300) : '';
    return { err: classifyStatus(r.status, snippet) };
  }
  return {
    result: {
      downloaded: true,
      dir_name: a.save_deposit.dir_name,
      file_name: r.file.file_name,
      bytes: r.file.bytes,
      note: '已存到 ' + a.save_deposit.dir_name + '/' + r.file.file_name,
    },
  };
}

/* ── 操作目录 ───────────────────────────────────────────────────────────
 * 每个操作:{ cat, desc, params(参数说明,给 list_tools 与纠错回显), run }。
 * run(a, callId) 返回 { err } | { data } | { result }(result = 已定型交卷体)。
 * 参数记法:* = 必填;[proj] = project_path 必填;pp = per_page?/page?;
 * 所有操作都可带 instance?(连接 id 或实例地址,省略走默认连接)。
 * ──────────────────────────────────────────────────────────────────── */

var PROJ_DOC = 'project_path*:string(如 "group/subgroup/project",主 agent 可从 `git remote get-url origin` 推导后传入)';
var PP_DOC = 'per_page?:1-100, page?:int';

var CATEGORIES = {
  issues: 'issue 与评论 / label 增删 / 关联 MR / issue 链接',
  merge_requests: 'MR 全生命周期:创建 / diff 与 commit / 更新 / 合并 / rebase / 全实例列表',
  repo: '分支 / tag / label / 文件树 / 文件读写 / 多文件提交 / 保护分支 / 仓库归档下载',
  commits: 'commit 列表 / 详情 / diff / 两 ref 比较',
  events: '认证用户 / 指定用户 / 项目事件流',
  search: '全实例与项目内搜索(issue / MR / 代码 / commit / 用户等;未开启高级搜索的实例搜代码应先找项目再 search_in_project)',
  projects: '项目列表与元数据 / 成员 / 里程碑 / fork / star / 建项目 / 附件上传',
  users: '用户搜索与精确查询',
  pipelines: 'CI pipeline 列表 / 详情 / job 列表 / 定时计划',
  jobs: 'CI job 日志 / 重试 / 取消',
  discussions: 'MR discussion 线程(含行评定位 / resolve)',
  approvals: 'MR 审批状态 / approve / unapprove',
  draft_notes: 'MR 草稿评论(pending review):攒批 / 发布 / 删除',
  reactions: 'issue / MR / 评论(note)的 award emoji',
  groups: 'group 级里程碑 / 成员 / issue / MR',
  environments: '部署环境与 deployment',
  wiki: '项目 wiki 页',
  snippets: '项目 snippet',
  releases: 'release 列表与详情',
  meta: '当前 token 对应的用户',
};

var OPS = {};

function op(name, cat, desc, params, run) {
  OPS[name] = { cat: cat, desc: desc, params: params, run: run };
}

/* ── issues(11) ────────────────────────────────────────────────────── */

op('list_issues', 'issues', '列项目 issue(可按状态 / label / 作者 / 时间过滤)',
  PROJ_DOC + ', state?:opened|closed|all, labels?:string(逗号分隔), order_by?:created_at|updated_at, sort?:asc|desc, scope?:created_by_me|assigned_to_me|all, author_username?, assignee_username?, search?, created_after?:ISO, created_before?:ISO, updated_after?:ISO, updated_before?:ISO, ' + PP_DOC,
  async function (a, c) {
    var r = await projBase(a); if (r.err) return r;
    return api({
      url: r.proj + '/issues' + qs({
        state: a.state, labels: a.labels, order_by: a.order_by, sort: a.sort, scope: a.scope,
        author_username: a.author_username, assignee_username: a.assignee_username, search: a.search,
        created_after: a.created_after, created_before: a.created_before,
        updated_after: a.updated_after, updated_before: a.updated_before,
        per_page: a.per_page, page: a.page,
      }),
      callId: c,
    });
  });

op('get_issue', 'issues', '读单条 issue(iid 是项目内编号,不是全局 id)', PROJ_DOC + ', iid*:int',
  async function (a, c) {
    var r = await projBase(a); if (r.err) return r;
    if (!a.iid) return { err: '需要 iid' };
    return api({ url: r.proj + '/issues/' + a.iid, callId: c });
  });

op('list_issue_comments', 'issues', '列 issue 的评论(已滤掉 system note)', PROJ_DOC + ', iid*:int',
  async function (a, c) {
    var r = await projBase(a); if (r.err) return r;
    if (!a.iid) return { err: '需要 iid' };
    var out = await api({ url: r.proj + '/issues/' + a.iid + '/notes?sort=asc&per_page=100', callId: c });
    if (out.err) return out;
    return { data: (Array.isArray(out.data) ? out.data : []).filter(function (n) { return !n.system; }) };
  });

op('add_issue_comment', 'issues', '给 issue 加评论(写操作)', PROJ_DOC + ', iid*:int, body*:string',
  async function (a, c) {
    var r = await projBase(a); if (r.err) return r;
    if (!a.iid || !a.body) return { err: '需要 iid / body' };
    return api({ url: r.proj + '/issues/' + a.iid + '/notes', method: 'POST', body: { body: a.body }, callId: c });
  });

op('create_issue', 'issues', '建 issue(写操作,内容先给用户确认)',
  PROJ_DOC + ', title*:string, description?:string, labels?:string(逗号分隔), assignee_ids?:int[]',
  async function (a, c) {
    var r = await projBase(a); if (r.err) return r;
    if (!a.title) return { err: '需要 title' };
    return api({
      url: r.proj + '/issues', method: 'POST',
      body: { title: a.title, description: a.description, labels: a.labels, assignee_ids: a.assignee_ids },
      callId: c,
    });
  });

op('update_issue', 'issues', '改 issue(state_event 开关状态;labels 整表覆盖,增量用 add_labels / remove_labels;写操作)',
  PROJ_DOC + ', iid*:int, title?, description?, labels?:string(逗号分隔,整表覆盖), add_labels?:string, remove_labels?:string, assignee_ids?:int[], state_event?:close|reopen',
  async function (a, c) {
    var r = await projBase(a); if (r.err) return r;
    if (!a.iid) return { err: '需要 iid' };
    return api({
      url: r.proj + '/issues/' + a.iid, method: 'PUT',
      body: {
        title: a.title, description: a.description, labels: a.labels,
        add_labels: a.add_labels, remove_labels: a.remove_labels,
        assignee_ids: a.assignee_ids, state_event: a.state_event,
      },
      callId: c,
    });
  });

op('update_issue_labels', 'issues', '增量增删 issue label(GitLab 单次 PUT 原生支持 add_labels / remove_labels,无需读改写)',
  PROJ_DOC + ', iid*:int, add_labels?:string[], remove_labels?:string[]',
  async function (a, c) {
    var r = await projBase(a); if (r.err) return r;
    if (!a.iid) return { err: '需要 iid' };
    var add = Array.isArray(a.add_labels) ? a.add_labels : [];
    var rm = Array.isArray(a.remove_labels) ? a.remove_labels : [];
    if (!add.length && !rm.length) return { err: 'add_labels / remove_labels 至少传一个非空数组' };
    var body = {};
    if (add.length) body.add_labels = add.join(',');
    if (rm.length) body.remove_labels = rm.join(',');
    return api({ url: r.proj + '/issues/' + a.iid, method: 'PUT', body: body, callId: c });
  });

op('list_issue_related_merge_requests', 'issues', '列引用了该 issue 的 MR("Closes #N" 等)', PROJ_DOC + ', iid*:int',
  async function (a, c) {
    var r = await projBase(a); if (r.err) return r;
    if (!a.iid) return { err: '需要 iid' };
    return api({ url: r.proj + '/issues/' + a.iid + '/related_merge_requests', callId: c });
  });

op('list_issue_links', 'issues', '列 issue 链接(relates_to / blocks / is_blocked_by)', PROJ_DOC + ', iid*:int',
  async function (a, c) {
    var r = await projBase(a); if (r.err) return r;
    if (!a.iid) return { err: '需要 iid' };
    return api({ url: r.proj + '/issues/' + a.iid + '/links', callId: c });
  });

op('create_issue_link', 'issues', '建两条 issue 之间的链接(可跨项目;写操作)',
  PROJ_DOC + ', iid*:int(源 issue), target_project_id*:int|string(目标项目 id 或 path), target_issue_iid*:int, link_type?:relates_to|blocks|is_blocked_by',
  async function (a, c) {
    var r = await projBase(a); if (r.err) return r;
    if (!a.iid || !a.target_project_id || !a.target_issue_iid) return { err: '需要 iid / target_project_id / target_issue_iid' };
    return api({
      url: r.proj + '/issues/' + a.iid + '/links', method: 'POST',
      body: { target_project_id: a.target_project_id, target_issue_iid: a.target_issue_iid, link_type: a.link_type },
      callId: c,
    });
  });

op('delete_issue_link', 'issues', '删 issue 链接(link_id 来自 list_issue_links)', PROJ_DOC + ', iid*:int, link_id*:int',
  async function (a, c) {
    var r = await projBase(a); if (r.err) return r;
    if (!a.iid || !a.link_id) return { err: '需要 iid / link_id' };
    return api({ url: r.proj + '/issues/' + a.iid + '/links/' + a.link_id, method: 'DELETE', callId: c });
  });

/* ── merge_requests(12) ────────────────────────────────────────────── */

var MR_LIST_QS_DOC = 'state?:opened|closed|merged|all, labels?:string(逗号分隔), order_by?:created_at|updated_at, sort?:asc|desc, scope?:created_by_me|assigned_to_me|all, author_username?, reviewer_username?, assignee_username?:string[](GitLab 声明为数组,单人也传单元素数组), approved_by_usernames?:string[](Premium), search?, created_after?, created_before?, updated_after?, updated_before?, ' + PP_DOC;

function mrListQs(a) {
  return qs({
    state: a.state, labels: a.labels, order_by: a.order_by, sort: a.sort, scope: a.scope,
    source_branch: a.source_branch, target_branch: a.target_branch,
    author_username: a.author_username, reviewer_username: a.reviewer_username,
    assignee_username: a.assignee_username, approved_by_usernames: a.approved_by_usernames,
    search: a.search,
    created_after: a.created_after, created_before: a.created_before,
    updated_after: a.updated_after, updated_before: a.updated_before,
    per_page: a.per_page, page: a.page,
  });
}

op('list_merge_requests', 'merge_requests', '列项目 MR',
  PROJ_DOC + ', source_branch?, target_branch?, ' + MR_LIST_QS_DOC,
  async function (a, c) {
    var r = await projBase(a); if (r.err) return r;
    return api({ url: r.proj + '/merge_requests' + mrListQs(a), callId: c });
  });

op('list_merge_requests_globally', 'merge_requests', '跨项目列认证用户可见的 MR(scope=all + author_username 可拉某人的全实例时间线,不用逐项目遍历)',
  MR_LIST_QS_DOC,
  async function (a, c) {
    var r = await apiBase(a); if (r.err) return r;
    return api({ url: r.base + '/merge_requests' + mrListQs(a), callId: c });
  });

op('get_merge_request', 'merge_requests', '读单条 MR(含 merge_status / draft / 分支信息)', PROJ_DOC + ', iid*:int',
  async function (a, c) {
    var r = await projBase(a); if (r.err) return r;
    if (!a.iid) return { err: '需要 iid' };
    return api({ url: r.proj + '/merge_requests/' + a.iid, callId: c });
  });

op('list_merge_request_comments', 'merge_requests', '列 MR 的评论(已滤掉 system note)', PROJ_DOC + ', iid*:int',
  async function (a, c) {
    var r = await projBase(a); if (r.err) return r;
    if (!a.iid) return { err: '需要 iid' };
    var out = await api({ url: r.proj + '/merge_requests/' + a.iid + '/notes?sort=asc&per_page=100', callId: c });
    if (out.err) return out;
    return { data: (Array.isArray(out.data) ? out.data : []).filter(function (n) { return !n.system; }) };
  });

op('add_merge_request_comment', 'merge_requests', '给 MR 加评论(写操作)', PROJ_DOC + ', iid*:int, body*:string',
  async function (a, c) {
    var r = await projBase(a); if (r.err) return r;
    if (!a.iid || !a.body) return { err: '需要 iid / body' };
    return api({ url: r.proj + '/merge_requests/' + a.iid + '/notes', method: 'POST', body: { body: a.body }, callId: c });
  });

op('create_merge_request', 'merge_requests', '建 MR(写操作;GitLab 创建端点没有 draft 参数,draft=true 时给 title 补 "Draft: " 前缀,已带 Draft:/WIP: 不重复补)',
  PROJ_DOC + ', title*:string, source_branch*:string, target_branch*:string, description?:string, draft?:bool',
  async function (a, c) {
    var r = await projBase(a); if (r.err) return r;
    if (!a.title || !a.source_branch || !a.target_branch) return { err: '需要 title / source_branch / target_branch' };
    var title = a.title;
    if (a.draft && !/^(draft|wip):/i.test(title)) title = 'Draft: ' + title;
    return api({
      url: r.proj + '/merge_requests', method: 'POST',
      body: { source_branch: a.source_branch, target_branch: a.target_branch, title: title, description: a.description },
      callId: c,
    });
  });

op('list_merge_request_commits', 'merge_requests', '列 MR 包含的 commit(按顺序)', PROJ_DOC + ', iid*:int, ' + PP_DOC,
  async function (a, c) {
    var r = await projBase(a); if (r.err) return r;
    if (!a.iid) return { err: '需要 iid' };
    return api({ url: r.proj + '/merge_requests/' + a.iid + '/commits' + qs(pg(a)), callId: c });
  });

op('list_merge_request_changes', 'merge_requests', '取 MR 的 per-file diff(MR 元信息 + changes[] 数组,old_path / new_path / diff)', PROJ_DOC + ', iid*:int',
  async function (a, c) {
    var r = await projBase(a); if (r.err) return r;
    if (!a.iid) return { err: '需要 iid' };
    return api({ url: r.proj + '/merge_requests/' + a.iid + '/changes', callId: c });
  });

op('merge_merge_request', 'merge_requests', '合并 MR(写操作,先给用户确认;sha 传了会校验 head 防并发误合)',
  PROJ_DOC + ', iid*:int, merge_commit_message?, squash?:bool, should_remove_source_branch?:bool, sha?:string',
  async function (a, c) {
    var r = await projBase(a); if (r.err) return r;
    if (!a.iid) return { err: '需要 iid' };
    return api({
      url: r.proj + '/merge_requests/' + a.iid + '/merge', method: 'PUT',
      body: {
        merge_commit_message: a.merge_commit_message, squash: a.squash,
        should_remove_source_branch: a.should_remove_source_branch, sha: a.sha,
      },
      callId: c,
    });
  });

op('update_merge_request', 'merge_requests', '改 MR(标题/正文/开关/label/assignee/reviewer/目标分支等;写操作)',
  PROJ_DOC + ', iid*:int, title?, description?, state_event?:close|reopen, labels?:string(整表覆盖), add_labels?:string, remove_labels?:string, assignee_ids?:int[], reviewer_ids?:int[], target_branch?, milestone_id?:int, remove_source_branch?:bool, squash?:bool, discussion_locked?:bool',
  async function (a, c) {
    var r = await projBase(a); if (r.err) return r;
    if (!a.iid) return { err: '需要 iid' };
    return api({
      url: r.proj + '/merge_requests/' + a.iid, method: 'PUT',
      body: {
        title: a.title, description: a.description, state_event: a.state_event,
        labels: a.labels, add_labels: a.add_labels, remove_labels: a.remove_labels,
        assignee_ids: a.assignee_ids, reviewer_ids: a.reviewer_ids,
        target_branch: a.target_branch, milestone_id: a.milestone_id,
        remove_source_branch: a.remove_source_branch, squash: a.squash,
        discussion_locked: a.discussion_locked,
      },
      callId: c,
    });
  });

op('list_merge_request_pipelines', 'merge_requests', '列 MR 触发过的 pipeline', PROJ_DOC + ', iid*:int',
  async function (a, c) {
    var r = await projBase(a); if (r.err) return r;
    if (!a.iid) return { err: '需要 iid' };
    return api({ url: r.proj + '/merge_requests/' + a.iid + '/pipelines', callId: c });
  });

op('rebase_merge_request', 'merge_requests', '异步 rebase MR 源分支到目标分支(返 rebase_in_progress;写操作)',
  PROJ_DOC + ', iid*:int, skip_ci?:bool',
  async function (a, c) {
    var r = await projBase(a); if (r.err) return r;
    if (!a.iid) return { err: '需要 iid' };
    return api({
      url: r.proj + '/merge_requests/' + a.iid + '/rebase', method: 'PUT',
      body: a.skip_ci !== undefined ? { skip_ci: a.skip_ci } : {},
      callId: c,
    });
  });

/* ── repo(19) ──────────────────────────────────────────────────────── */

op('list_branches', 'repo', '列分支(单页 100)', PROJ_DOC,
  async function (a, c) {
    var r = await projBase(a); if (r.err) return r;
    return api({ url: r.proj + '/repository/branches?per_page=100', callId: c });
  });

op('list_labels', 'repo', '列项目 label(单页 100)', PROJ_DOC,
  async function (a, c) {
    var r = await projBase(a); if (r.err) return r;
    return api({ url: r.proj + '/labels?per_page=100', callId: c });
  });

op('ensure_labels', 'repo', '确保 label 存在(缺的按默认色创建,已有的跳过)', PROJ_DOC + ', names*:string[]',
  async function (a, c) {
    var r = await projBase(a); if (r.err) return r;
    if (!Array.isArray(a.names) || !a.names.length) return { err: '需要 names(至少一个)' };
    var cur = await api({ url: r.proj + '/labels?per_page=100', callId: c });
    if (cur.err) return cur;
    var have = {};
    (Array.isArray(cur.data) ? cur.data : []).forEach(function (l) { have[l.name] = 1; });
    var created = [];
    for (var i = 0; i < a.names.length; i++) {
      var n = a.names[i];
      if (have[n]) continue;
      var made = await api({ url: r.proj + '/labels', method: 'POST', body: { name: n, color: '#428BCA' }, callId: c });
      // 409 = 并发下已存在,视同成功跳过;其它错误如实反馈。
      if (made.err && made.err.indexOf('409') < 0) return made;
      if (!made.err) created.push(n);
    }
    return { data: { ensured: a.names, created: created } };
  });

op('list_repository_tree', 'repo', '列仓库某路径下的文件树(recursive=true 递归全子树,默认只列直接子项)',
  PROJ_DOC + ', path?:string(默认仓库根), ref?:string(分支/tag/sha,默认默认分支), recursive?:bool, ' + PP_DOC,
  async function (a, c) {
    var r = await projBase(a); if (r.err) return r;
    return api({
      url: r.proj + '/repository/tree' + qs({ path: a.path, ref: a.ref, recursive: a.recursive, per_page: a.per_page, page: a.page }),
      callId: c,
    });
  });

op('get_file_raw', 'repo', '读文件 raw 文本内容(二进制文件可能解不成 UTF-8)',
  PROJ_DOC + ', path*:string, ref?:string(分支/tag/sha,默认默认分支)',
  async function (a, c) {
    var r = await projBase(a); if (r.err) return r;
    if (!a.path) return { err: '需要 path' };
    return api({
      url: r.proj + '/repository/files/' + encodeURIComponent(String(a.path)) + '/raw' + qs({ ref: a.ref }),
      text: true,
      callId: c,
    });
  });

op('list_tags', 'repo', '列仓库 tag(search 子串过滤)',
  PROJ_DOC + ', search?, order_by?:name|updated|version, sort?:asc|desc, ' + PP_DOC,
  async function (a, c) {
    var r = await projBase(a); if (r.err) return r;
    return api({
      url: r.proj + '/repository/tags' + qs({ search: a.search, order_by: a.order_by, sort: a.sort, per_page: a.per_page, page: a.page }),
      callId: c,
    });
  });

var FILE_COMMIT_DOC = ', encoding?:text|base64, author_email?, author_name?, start_branch?, last_commit_id?';

op('create_file', 'repo', '在仓库建新文件(写操作)',
  PROJ_DOC + ', path*, branch*, content*, commit_message*' + FILE_COMMIT_DOC,
  async function (a, c) {
    var r = await projBase(a); if (r.err) return r;
    if (!a.path || !a.branch || typeof a.content !== 'string' || !a.commit_message) return { err: '需要 path / branch / content / commit_message' };
    return api({
      url: r.proj + '/repository/files/' + encodeURIComponent(String(a.path)), method: 'POST',
      body: {
        branch: a.branch, content: a.content, commit_message: a.commit_message, encoding: a.encoding,
        author_email: a.author_email, author_name: a.author_name,
        start_branch: a.start_branch, last_commit_id: a.last_commit_id,
      },
      callId: c,
    });
  });

op('update_file', 'repo', '改仓库已有文件(写操作)',
  PROJ_DOC + ', path*, branch*, content*, commit_message*' + FILE_COMMIT_DOC,
  async function (a, c) {
    var r = await projBase(a); if (r.err) return r;
    if (!a.path || !a.branch || typeof a.content !== 'string' || !a.commit_message) return { err: '需要 path / branch / content / commit_message' };
    return api({
      url: r.proj + '/repository/files/' + encodeURIComponent(String(a.path)), method: 'PUT',
      body: {
        branch: a.branch, content: a.content, commit_message: a.commit_message, encoding: a.encoding,
        author_email: a.author_email, author_name: a.author_name,
        start_branch: a.start_branch, last_commit_id: a.last_commit_id,
      },
      callId: c,
    });
  });

op('delete_file', 'repo', '删仓库单文件(写操作;GitLab 该端点是 DELETE 带 JSON body)',
  PROJ_DOC + ', path*, branch*, commit_message*, author_email?, author_name?, start_branch?, last_commit_id?',
  async function (a, c) {
    var r = await projBase(a); if (r.err) return r;
    if (!a.path || !a.branch || !a.commit_message) return { err: '需要 path / branch / commit_message' };
    return api({
      url: r.proj + '/repository/files/' + encodeURIComponent(String(a.path)), method: 'DELETE',
      body: {
        branch: a.branch, commit_message: a.commit_message,
        author_email: a.author_email, author_name: a.author_name,
        start_branch: a.start_branch, last_commit_id: a.last_commit_id,
      },
      callId: c,
    });
  });

op('list_project_protected_branches', 'repo', '列分支保护规则(单页 100)', PROJ_DOC,
  async function (a, c) {
    var r = await projBase(a); if (r.err) return r;
    return api({ url: r.proj + '/protected_branches?per_page=100', callId: c });
  });

var ARCHIVE_FORMATS = { zip: 1, 'tar.gz': 1, 'tar.bz2': 1, tar: 1, tb2: 1, tbz: 1, tbz2: 1, tb: 1 };

op('get_repository_archive', 'repo', '下载仓库归档到用户本地目录(需要主 agent 调 ghost_call 时把目标目录绝对路径放在顶层 save_dir 参数)',
  PROJ_DOC + ', sha?:string(分支/tag/commit,默认默认分支), format?:zip|tar.gz|tar.bz2|tar|tb2|tbz|tbz2|tb(默认 zip), filename?:string',
  async function (a, c) {
    var r = await projBase(a); if (r.err) return r;
    var format = a.format || 'zip';
    if (!ARCHIVE_FORMATS[format]) return { err: 'format 只认 ' + Object.keys(ARCHIVE_FORMATS).join(' / ') + ',收到:' + format };
    var baseName = String(a.project_path).split('/').pop();
    var refPart = (a.sha ? String(a.sha) : 'default').replace(/[^0-9A-Za-z._-]/g, '-');
    var done = await downloadFile(
      r.proj + '/repository/archive.' + format + qs({ sha: a.sha }),
      a, c, baseName + '-' + refPart + '.' + format,
    );
    if (done.err) return done;
    return { result: done.result };
  });

op('commit_multiple_files', 'repo', '单 commit 提交多个文件动作(create/update/delete/move/chmod;GitLab 单端点原生支持,写操作)',
  PROJ_DOC + ', branch*, commit_message*, actions*:[{action*:create|update|delete|move|chmod, file_path*, previous_path?, content?, encoding?:text|base64, last_commit_id?, execute_filemode?:bool}], start_branch?, start_sha?, author_email?, author_name?, stats?:bool',
  async function (a, c) {
    var r = await projBase(a); if (r.err) return r;
    if (!a.branch || !a.commit_message || !Array.isArray(a.actions) || !a.actions.length) return { err: '需要 branch / commit_message / actions(至少一条)' };
    return api({
      url: r.proj + '/repository/commits', method: 'POST',
      body: {
        branch: a.branch, commit_message: a.commit_message, actions: a.actions,
        start_branch: a.start_branch, start_sha: a.start_sha,
        author_email: a.author_email, author_name: a.author_name, stats: a.stats,
      },
      callId: c,
    });
  });

op('create_branch', 'repo', '建分支(ref 是已有分支名或 commit sha;写操作)', PROJ_DOC + ', branch*:string(新分支名), ref*:string(起点)',
  async function (a, c) {
    var r = await projBase(a); if (r.err) return r;
    if (!a.branch || !a.ref) return { err: '需要 branch / ref' };
    return api({ url: r.proj + '/repository/branches', method: 'POST', body: { branch: a.branch, ref: a.ref }, callId: c });
  });

op('delete_branch', 'repo', '删分支(写操作)', PROJ_DOC + ', branch*:string',
  async function (a, c) {
    var r = await projBase(a); if (r.err) return r;
    if (!a.branch) return { err: '需要 branch' };
    var out = await api({ url: r.proj + '/repository/branches/' + encodeURIComponent(String(a.branch)), method: 'DELETE', callId: c });
    if (out.err) return out;
    return { data: { deleted: true, branch: a.branch } };
  });

op('get_branch', 'repo', '读单个分支', PROJ_DOC + ', branch*:string',
  async function (a, c) {
    var r = await projBase(a); if (r.err) return r;
    if (!a.branch) return { err: '需要 branch' };
    return api({ url: r.proj + '/repository/branches/' + encodeURIComponent(String(a.branch)), callId: c });
  });

op('create_tag', 'repo', '在 ref 上建 tag(message = 注解 tag;release_description 顺带建 release;写操作)',
  PROJ_DOC + ', tag_name*, ref*, message?, release_description?',
  async function (a, c) {
    var r = await projBase(a); if (r.err) return r;
    if (!a.tag_name || !a.ref) return { err: '需要 tag_name / ref' };
    return api({
      url: r.proj + '/repository/tags', method: 'POST',
      body: { tag_name: a.tag_name, ref: a.ref, message: a.message, release_description: a.release_description },
      callId: c,
    });
  });

op('delete_tag', 'repo', '删 tag(写操作)', PROJ_DOC + ', tag_name*:string',
  async function (a, c) {
    var r = await projBase(a); if (r.err) return r;
    if (!a.tag_name) return { err: '需要 tag_name' };
    var out = await api({ url: r.proj + '/repository/tags/' + encodeURIComponent(String(a.tag_name)), method: 'DELETE', callId: c });
    if (out.err) return out;
    return { data: { deleted: true, tag_name: a.tag_name } };
  });

op('get_tag', 'repo', '读单个 tag', PROJ_DOC + ', tag_name*:string',
  async function (a, c) {
    var r = await projBase(a); if (r.err) return r;
    if (!a.tag_name) return { err: '需要 tag_name' };
    return api({ url: r.proj + '/repository/tags/' + encodeURIComponent(String(a.tag_name)), callId: c });
  });

op('get_label', 'repo', '读单个 label(数字 id 或名字)', PROJ_DOC + ', label*:int|string',
  async function (a, c) {
    var r = await projBase(a); if (r.err) return r;
    if (a.label === undefined || a.label === null || a.label === '') return { err: '需要 label(数字 id 或名字)' };
    return api({ url: r.proj + '/labels/' + encodeURIComponent(String(a.label)), callId: c });
  });

/* ── commits(4) ────────────────────────────────────────────────────── */

op('list_commits', 'commits', '列 commit(可按分支/路径/作者/时间过滤;all=true 含所有分支)',
  PROJ_DOC + ', ref_name?:string(分支或 tag), since?:ISO, until?:ISO, path?, author?:string(名字或邮箱), all?:bool, with_stats?:bool, ' + PP_DOC,
  async function (a, c) {
    var r = await projBase(a); if (r.err) return r;
    return api({
      url: r.proj + '/repository/commits' + qs({
        ref_name: a.ref_name, since: a.since, until: a.until, path: a.path, author: a.author,
        all: a.all, with_stats: a.with_stats, per_page: a.per_page, page: a.page,
      }),
      callId: c,
    });
  });

op('get_commit', 'commits', '读单个 commit(stats=true 带增删行数)', PROJ_DOC + ', sha*:string, stats?:bool',
  async function (a, c) {
    var r = await projBase(a); if (r.err) return r;
    if (!a.sha) return { err: '需要 sha' };
    return api({ url: r.proj + '/repository/commits/' + encodeURIComponent(String(a.sha)) + qs({ stats: a.stats }), callId: c });
  });

op('get_commit_diff', 'commits', '取单个 commit 的 per-file diff', PROJ_DOC + ', sha*:string',
  async function (a, c) {
    var r = await projBase(a); if (r.err) return r;
    if (!a.sha) return { err: '需要 sha' };
    return api({ url: r.proj + '/repository/commits/' + encodeURIComponent(String(a.sha)) + '/diff', callId: c });
  });

op('compare_refs', 'commits', '比较两个 ref(straight=true 纯 diff,默认 merge-base 语义;返 commits + diffs)',
  PROJ_DOC + ', from*:string(base), to*:string(head), straight?:bool',
  async function (a, c) {
    var r = await projBase(a); if (r.err) return r;
    if (!a.from || !a.to) return { err: '需要 from / to' };
    return api({ url: r.proj + '/repository/compare' + qs({ from: a.from, to: a.to, straight: a.straight }), callId: c });
  });

/* ── events(3) ─────────────────────────────────────────────────────── */

var EVENT_QS_DOC = 'action?, target_type?, before?:ISO日期上界, after?:ISO日期下界, sort?:asc|desc, ' + PP_DOC;

function eventQs(a) {
  return qs({
    action: a.action, target_type: a.target_type, before: a.before, after: a.after,
    sort: a.sort, per_page: a.per_page, page: a.page,
  });
}

op('list_events', 'events', '认证用户自己的事件流', EVENT_QS_DOC,
  async function (a, c) {
    var r = await apiBase(a); if (r.err) return r;
    return api({ url: r.base + '/events' + eventQs(a), callId: c });
  });

op('list_user_events', 'events', '指定用户的事件流(按 after/before 拉工作活动时间线;GitLab 该端点只认数字 user id,传 username 时自动先解析成 id)',
  'user*:int|string(数字 id 或 username), ' + EVENT_QS_DOC,
  async function (a, c) {
    if (a.user === undefined || a.user === null || a.user === '') return { err: '需要 user(数字 id 或 username)' };
    var r = await apiBase(a); if (r.err) return r;
    var user = a.user;
    if (typeof user !== 'number' && !/^\d+$/.test(String(user))) {
      var found = await api({ url: r.base + '/users' + qs({ username: String(user) }), callId: c });
      if (found.err) return found;
      var u0 = (Array.isArray(found.data) && found.data[0]) || null;
      if (!u0) return { err: '找不到用户:' + user + '(当前 token 可见范围内无此 username)' };
      user = u0.id;
    }
    return api({ url: r.base + '/users/' + encodeURIComponent(String(user)) + '/events' + eventQs(a), callId: c });
  });

op('list_project_events', 'events', '单个项目的事件流', PROJ_DOC + ', ' + EVENT_QS_DOC,
  async function (a, c) {
    var r = await projBase(a); if (r.err) return r;
    return api({ url: r.proj + '/events' + eventQs(a), callId: c });
  });

/* ── search(2) ─────────────────────────────────────────────────────── */

var GLOBAL_SCOPES = { projects: 1, issues: 1, merge_requests: 1, milestones: 1, snippet_titles: 1, users: 1, wiki_blobs: 1, commits: 1, blobs: 1, notes: 1 };
var GLOBAL_ADVANCED_SCOPES = { wiki_blobs: 1, commits: 1, blobs: 1, notes: 1 };
var PROJECT_SCOPES = { issues: 1, merge_requests: 1, milestones: 1, users: 1, wiki_blobs: 1, commits: 1, blobs: 1, notes: 1 };

function isGlobalSearchScopeCapabilityError(res, scope) {
  if (!res || !res.err || res.status !== 400) return false;
  if (/\bscope\b[^\n]*(?:advanced\s+search|exact\s+code\s+search|basic\s+search)/i.test(res.err)) return true;
  return Boolean(GLOBAL_ADVANCED_SCOPES[scope]) && /\bscope\b[^\n]*(?:not\s+supported|supported\s+only)/i.test(res.err);
}

op('search_globally', 'search',
  '全实例搜索(不同 scope 返回结构不同,按 scope 消费;blobs / wiki_blobs / commits / notes 仅在开启 Advanced Search 的 GitLab 实例可用,其中 blobs 也支持开启 Exact Code Search 的实例;未开启的自建实例搜代码应先用 search_globally(scope="projects") 或 list_projects 定位仓库,再调 search_in_project)',
  'scope*:projects|issues|merge_requests|milestones|snippet_titles|users|wiki_blobs|commits|blobs|notes(基础搜索仅支持前 6 项;wiki_blobs / commits / blobs / notes 仅开启 Advanced Search 可用,blobs 亦支持 Exact Code Search), search*:string, ' + PP_DOC,
  async function (a, c) {
    if (!a.scope || !a.search) return { err: '需要 scope / search' };
    if (!GLOBAL_SCOPES[a.scope]) return { err: '未知 scope:' + a.scope + '(可用:' + Object.keys(GLOBAL_SCOPES).join(' / ') + ')' };
    var r = await apiBase(a); if (r.err) return r;
    var res = await api({ url: r.base + '/search' + qs({ scope: a.scope, search: a.search, per_page: a.per_page, page: a.page }), callId: c });
    if (isGlobalSearchScopeCapabilityError(res, a.scope)) {
      return {
        err: '当前 GitLab 实例未开启高级搜索(Advanced Search)或精确代码搜索(Exact Code Search),不支持全实例 scope="' + String(a.scope) + '" 搜索(全局 blobs / wiki_blobs / commits / notes 均依赖该能力)。请先用 search_globally(scope="projects") 或 list_projects 定位目标仓库的 project_path,再改调 search_in_project。(' + res.err + ')',
        status: res.status,
        noParamsHint: true,
      };
    }
    return res;
  });

op('search_in_project', 'search', '项目内搜索(projects / snippet_titles 是全局独有 scope,项目内不可用,改走 search_globally;未开启高级搜索的实例搜代码应先定位 project_path 再用本操作)',
  PROJ_DOC + ', scope*:issues|merge_requests|milestones|users|wiki_blobs|commits|blobs|notes, search*:string, ' + PP_DOC,
  async function (a, c) {
    var r = await projBase(a); if (r.err) return r;
    if (!a.scope || !a.search) return { err: '需要 scope / search' };
    if (!PROJECT_SCOPES[a.scope]) return { err: 'scope ' + a.scope + ' 在项目内搜索不可用(可用:' + Object.keys(PROJECT_SCOPES).join(' / ') + ';projects / snippet_titles 用 search_globally)' };
    return api({ url: r.proj + '/search' + qs({ scope: a.scope, search: a.search, per_page: a.per_page, page: a.page }), callId: c });
  });

/* ── projects(13) ──────────────────────────────────────────────────── */

op('list_projects', 'projects', '列认证用户可见的项目(membership / owned / starred / search 过滤)',
  'membership?:bool, owned?:bool, starred?:bool, search?, order_by?:id|name|path|created_at|updated_at|last_activity_at, sort?:asc|desc, visibility?:public|internal|private, simple?:bool, archived?:bool, ' + PP_DOC,
  async function (a, c) {
    var r = await apiBase(a); if (r.err) return r;
    return api({
      url: r.base + '/projects' + qs({
        membership: a.membership, owned: a.owned, starred: a.starred, search: a.search,
        order_by: a.order_by, sort: a.sort, visibility: a.visibility, simple: a.simple,
        archived: a.archived, per_page: a.per_page, page: a.page,
      }),
      callId: c,
    });
  });

op('get_project', 'projects', '项目元信息(default_branch / visibility / star 数等)', PROJ_DOC,
  async function (a, c) {
    var r = await projBase(a); if (r.err) return r;
    return api({ url: r.proj, callId: c });
  });

op('list_group_projects', 'projects', '列 group(或子 group)下的项目(include_subgroups=true 下钻子 group)',
  'group*:int|string(group id 或完整 path), search?, include_subgroups?:bool, archived?:bool, ' + PP_DOC,
  async function (a, c) {
    if (a.group === undefined || a.group === null || a.group === '') return { err: '需要 group(id 或完整 path)' };
    var r = await apiBase(a); if (r.err) return r;
    return api({
      url: r.base + '/groups/' + encodeURIComponent(String(a.group)) + '/projects' + qs({
        search: a.search, include_subgroups: a.include_subgroups, archived: a.archived,
        per_page: a.per_page, page: a.page,
      }),
      callId: c,
    });
  });

op('list_project_milestones', 'projects', '列项目里程碑', PROJ_DOC + ', state?:active|closed, search?, ' + PP_DOC,
  async function (a, c) {
    var r = await projBase(a); if (r.err) return r;
    return api({ url: r.proj + '/milestones' + qs({ state: a.state, search: a.search, per_page: a.per_page, page: a.page }), callId: c });
  });

op('list_project_members', 'projects', '列项目直接成员', PROJ_DOC + ', query?, ' + PP_DOC,
  async function (a, c) {
    var r = await projBase(a); if (r.err) return r;
    return api({ url: r.proj + '/members' + qs({ query: a.query, per_page: a.per_page, page: a.page }), callId: c });
  });

op('list_project_hooks', 'projects', '列项目 webhook(需要 maintainer;单页 100)', PROJ_DOC,
  async function (a, c) {
    var r = await projBase(a); if (r.err) return r;
    return api({ url: r.proj + '/hooks?per_page=100', callId: c });
  });

op('list_project_variables', 'projects', '列 CI/CD 变量的 metadata(key / 类型 / protected / masked / scope;需要 maintainer)。value 永不返回——防止明文凭据流进对话,raw=true 也不豁免',
  PROJ_DOC,
  async function (a, c) {
    var r = await projBase(a); if (r.err) return r;
    var out = await api({ url: r.proj + '/variables?per_page=100', callId: c });
    if (out.err) return out;
    // 防泄密:CI 变量的 value 可能是明文凭据(masked 只影响 job log 显示,
    // API 仍返原文),逐条剥掉,只留 metadata——与老 MCP stripVariableValues
    // 行为对齐,且在 run 层剥、raw 逃生口也拿不到。
    var vars = Array.isArray(out.data) ? out.data : [];
    for (var i = 0; i < vars.length; i++) {
      if (vars[i] && typeof vars[i] === 'object') delete vars[i].value;
    }
    return { data: vars };
  });

op('list_project_forks', 'projects', '列项目的 fork', PROJ_DOC + ', ' + PP_DOC,
  async function (a, c) {
    var r = await projBase(a); if (r.err) return r;
    return api({ url: r.proj + '/forks' + qs(pg(a)), callId: c });
  });

op('fork_project', 'projects', 'fork 项目到认证用户或指定 namespace(写操作)',
  PROJ_DOC + ', namespace?:int|string, namespace_id?:int, namespace_path?, name?, path?, description?, visibility?:private|internal|public',
  async function (a, c) {
    var r = await projBase(a); if (r.err) return r;
    return api({
      url: r.proj + '/fork', method: 'POST',
      body: {
        namespace: a.namespace, namespace_id: a.namespace_id, namespace_path: a.namespace_path,
        name: a.name, path: a.path, description: a.description, visibility: a.visibility,
      },
      callId: c,
    });
  });

op('star_project', 'projects', 'star 项目(已 star 时 GitLab 返 304,视为成功 no-op;写操作)', PROJ_DOC,
  async function (a, c) {
    var r = await projBase(a); if (r.err) return r;
    return api({ url: r.proj + '/star', method: 'POST', body: {}, callId: c });
  });

op('unstar_project', 'projects', '取消 star(未 star 时 GitLab 返 304,视为成功 no-op;写操作)', PROJ_DOC,
  async function (a, c) {
    var r = await projBase(a); if (r.err) return r;
    return api({ url: r.proj + '/unstar', method: 'POST', body: {}, callId: c });
  });

op('create_project', 'projects', '建项目(归认证用户,或经 namespace_id 建到指定 namespace;写操作)',
  'name*, path?, namespace_id?:int, description?, visibility?:private|internal|public, initialize_with_readme?:bool, default_branch?',
  async function (a, c) {
    if (!a.name) return { err: '需要 name' };
    var r = await apiBase(a); if (r.err) return r;
    return api({
      url: r.base + '/projects', method: 'POST',
      body: {
        name: a.name, path: a.path, namespace_id: a.namespace_id, description: a.description,
        visibility: a.visibility, initialize_with_readme: a.initialize_with_readme,
        default_branch: a.default_branch,
      },
      callId: c,
    });
  });

op('upload_project_file', 'projects', '把用户随消息发给插件的图片附件上传到项目附件区(POST /uploads,不进 git 仓库、不产生 commit),返回可直接嵌入 issue / MR 描述或评论的 markdown(图片渲染为 ![](url))。用法:用户发图 → 主 agent 调 ghost_call 时把图片地址放顶层 attachments 过户 → 本操作按 attachment_index 取第几张上传',
  PROJ_DOC + ', attachment_index?:int(取过户附件的第几张,默认 0)',
  async function (a, c) {
    var r = await projBase(a); if (r.err) return r;
    var granted = Array.isArray(a.attachments) ? a.attachments : [];
    var hashes = [];
    for (var i = 0; i < granted.length; i++) {
      var h = extractHash(granted[i]);
      if (h && hashes.indexOf(h) === -1) hashes.push(h);
    }
    if (!hashes.length) {
      return { err: '没有可上传的附件——需要用户随消息发图,且主 agent 调 ghost_call 时把图片地址放在顶层 attachments 参数过户给本插件' };
    }
    var idx = a.attachment_index || 0;
    if (idx < 0 || idx >= hashes.length) return { err: 'attachment_index 越界:本次共过户 ' + hashes.length + ' 张附件(0 起数)' };
    var res = await cindy.fetch({
      url: r.proj + '/uploads',
      method: 'POST',
      upload: { hashes: [hashes[idx]], field: 'file' },
      callId: c,
    });
    if (!res.ok) return { err: res.message };
    if (res.status < 200 || res.status >= 300) {
      var snippet = typeof res.body === 'string' ? res.body.slice(0, 300) : '';
      return { err: classifyStatus(res.status, snippet) };
    }
    var data = null;
    if (res.body) {
      try { data = JSON.parse(res.body); } catch (e) { data = res.body; }
    }
    return { data: data };
  });

/* ── users(2) ──────────────────────────────────────────────────────── */

op('search_users', 'users', '按名字 / username / 邮箱搜用户', 'query*:string, per_page?:1-100',
  async function (a, c) {
    if (!a.query) return { err: '需要 query' };
    var r = await apiBase(a); if (r.err) return r;
    return api({ url: r.base + '/users' + qs({ search: a.query, per_page: a.per_page }), callId: c });
  });

op('get_user_by_username', 'users', '按精确 username 查单个用户(查不到返回 null)', 'username*:string',
  async function (a, c) {
    if (!a.username) return { err: '需要 username' };
    var r = await apiBase(a); if (r.err) return r;
    var out = await api({ url: r.base + '/users' + qs({ username: a.username }), callId: c });
    if (out.err) return out;
    return { data: (Array.isArray(out.data) && out.data[0]) || null };
  });

/* ── pipelines(4) ──────────────────────────────────────────────────── */

op('list_pipelines', 'pipelines', '列 CI pipeline(scope / status / ref / sha / username 过滤)',
  PROJ_DOC + ', scope?:running|pending|finished|branches|tags, status?, ref?, sha?, username?, updated_after?, updated_before?, order_by?:id|status|ref|updated_at|user_id, sort?:asc|desc, ' + PP_DOC,
  async function (a, c) {
    var r = await projBase(a); if (r.err) return r;
    return api({
      url: r.proj + '/pipelines' + qs({
        scope: a.scope, status: a.status, ref: a.ref, sha: a.sha, username: a.username,
        updated_after: a.updated_after, updated_before: a.updated_before,
        order_by: a.order_by, sort: a.sort, per_page: a.per_page, page: a.page,
      }),
      callId: c,
    });
  });

op('get_pipeline', 'pipelines', '读单个 pipeline', PROJ_DOC + ', pipeline_id*:int',
  async function (a, c) {
    var r = await projBase(a); if (r.err) return r;
    if (!a.pipeline_id) return { err: '需要 pipeline_id' };
    return api({ url: r.proj + '/pipelines/' + a.pipeline_id, callId: c });
  });

op('list_pipeline_jobs', 'pipelines', '列 pipeline 里的 job(scope 可按状态过滤,如 failed)', PROJ_DOC + ', pipeline_id*:int, scope?, ' + PP_DOC,
  async function (a, c) {
    var r = await projBase(a); if (r.err) return r;
    if (!a.pipeline_id) return { err: '需要 pipeline_id' };
    return api({ url: r.proj + '/pipelines/' + a.pipeline_id + '/jobs' + qs({ scope: a.scope, per_page: a.per_page, page: a.page }), callId: c });
  });

op('list_pipeline_schedules', 'pipelines', '列 pipeline 定时计划(单页 100)', PROJ_DOC,
  async function (a, c) {
    var r = await projBase(a); if (r.err) return r;
    return api({ url: r.proj + '/pipeline_schedules?per_page=100', callId: c });
  });

/* ── jobs(3) ───────────────────────────────────────────────────────── */

op('get_job_log', 'jobs', '取 CI job 的 raw 日志(纯文本;大日志会按交卷护栏截断)', PROJ_DOC + ', job_id*:int',
  async function (a, c) {
    var r = await projBase(a); if (r.err) return r;
    if (!a.job_id) return { err: '需要 job_id' };
    return api({ url: r.proj + '/jobs/' + a.job_id + '/trace', text: true, callId: c });
  });

op('retry_job', 'jobs', '重试 CI job(写操作)', PROJ_DOC + ', job_id*:int',
  async function (a, c) {
    var r = await projBase(a); if (r.err) return r;
    if (!a.job_id) return { err: '需要 job_id' };
    return api({ url: r.proj + '/jobs/' + a.job_id + '/retry', method: 'POST', body: {}, callId: c });
  });

op('cancel_job', 'jobs', '取消运行中的 CI job(写操作)', PROJ_DOC + ', job_id*:int',
  async function (a, c) {
    var r = await projBase(a); if (r.err) return r;
    if (!a.job_id) return { err: '需要 job_id' };
    return api({ url: r.proj + '/jobs/' + a.job_id + '/cancel', method: 'POST', body: {}, callId: c });
  });

/* ── discussions(3) ────────────────────────────────────────────────── */

var POSITION_DOC = 'position?:{base_sha*, start_sha*, head_sha*, position_type*:text|image|file, old_path?, new_path?, old_line?:int, new_line?:int}';

op('list_merge_request_discussions', 'discussions', '列 MR 的 discussion 线程(含 note 与 diff 定位;单页 100)', PROJ_DOC + ', iid*:int',
  async function (a, c) {
    var r = await projBase(a); if (r.err) return r;
    if (!a.iid) return { err: '需要 iid' };
    return api({ url: r.proj + '/merge_requests/' + a.iid + '/discussions?per_page=100', callId: c });
  });

op('create_merge_request_discussion', 'discussions', '在 MR 上开新 discussion(传 position 锚到 diff 行;写操作)',
  PROJ_DOC + ', iid*:int, body*:string, commit_id?, ' + POSITION_DOC,
  async function (a, c) {
    var r = await projBase(a); if (r.err) return r;
    if (!a.iid || !a.body) return { err: '需要 iid / body' };
    return api({
      url: r.proj + '/merge_requests/' + a.iid + '/discussions', method: 'POST',
      body: { body: a.body, position: a.position, commit_id: a.commit_id },
      callId: c,
    });
  });

op('resolve_merge_request_discussion', 'discussions', 'resolve / unresolve 一条 discussion(写操作)',
  PROJ_DOC + ', iid*:int, discussion_id*:string, resolved*:bool',
  async function (a, c) {
    var r = await projBase(a); if (r.err) return r;
    if (!a.iid || !a.discussion_id || typeof a.resolved !== 'boolean') return { err: '需要 iid / discussion_id / resolved(bool)' };
    return api({
      url: r.proj + '/merge_requests/' + a.iid + '/discussions/' + encodeURIComponent(String(a.discussion_id)),
      method: 'PUT', body: { resolved: a.resolved }, callId: c,
    });
  });

/* ── approvals(3) ──────────────────────────────────────────────────── */

op('list_merge_request_approvals', 'approvals', '读 MR 审批状态(需要几个 / 还差几个 / 谁批了)', PROJ_DOC + ', iid*:int',
  async function (a, c) {
    var r = await projBase(a); if (r.err) return r;
    if (!a.iid) return { err: '需要 iid' };
    return api({ url: r.proj + '/merge_requests/' + a.iid + '/approvals', callId: c });
  });

op('approve_merge_request', 'approvals', '以认证用户身份 approve MR(sha 传了防并发 push 后误批;写操作)', PROJ_DOC + ', iid*:int, sha?:string',
  async function (a, c) {
    var r = await projBase(a); if (r.err) return r;
    if (!a.iid) return { err: '需要 iid' };
    return api({ url: r.proj + '/merge_requests/' + a.iid + '/approve', method: 'POST', body: a.sha ? { sha: a.sha } : {}, callId: c });
  });

op('unapprove_merge_request', 'approvals', '撤回认证用户对 MR 的 approve(写操作)', PROJ_DOC + ', iid*:int',
  async function (a, c) {
    var r = await projBase(a); if (r.err) return r;
    if (!a.iid) return { err: '需要 iid' };
    var out = await api({ url: r.proj + '/merge_requests/' + a.iid + '/unapprove', method: 'POST', body: {}, callId: c });
    if (out.err) return out;
    return { data: { unapproved: true } };
  });

/* ── draft_notes(6) ────────────────────────────────────────────────── */

op('list_draft_notes', 'draft_notes', '列 MR 上未发布的草稿评论(pending review,只有作者本人可见)', PROJ_DOC + ', iid*:int',
  async function (a, c) {
    var r = await projBase(a); if (r.err) return r;
    if (!a.iid) return { err: '需要 iid' };
    return api({ url: r.proj + '/merge_requests/' + a.iid + '/draft_notes', callId: c });
  });

op('create_draft_note', 'draft_notes', '建一条草稿评论(position 锚 diff 行;in_reply_to_discussion_id 在已有线程里回复;写操作)',
  PROJ_DOC + ', iid*:int, note*:string, resolve_discussion?:bool, in_reply_to_discussion_id?:string, ' + POSITION_DOC,
  async function (a, c) {
    var r = await projBase(a); if (r.err) return r;
    if (!a.iid || !a.note) return { err: '需要 iid / note' };
    return api({
      url: r.proj + '/merge_requests/' + a.iid + '/draft_notes', method: 'POST',
      body: {
        note: a.note, position: a.position,
        resolve_discussion: a.resolve_discussion,
        in_reply_to_discussion_id: a.in_reply_to_discussion_id,
      },
      callId: c,
    });
  });

op('update_draft_note', 'draft_notes', '改草稿评论(发布前改正文 / 锚点)', PROJ_DOC + ', iid*:int, draft_note_id*:int, note?, ' + POSITION_DOC,
  async function (a, c) {
    var r = await projBase(a); if (r.err) return r;
    if (!a.iid || !a.draft_note_id) return { err: '需要 iid / draft_note_id' };
    return api({
      url: r.proj + '/merge_requests/' + a.iid + '/draft_notes/' + a.draft_note_id,
      method: 'PUT', body: { note: a.note, position: a.position }, callId: c,
    });
  });

op('publish_draft_note', 'draft_notes', '发布单条草稿评论(写操作)', PROJ_DOC + ', iid*:int, draft_note_id*:int',
  async function (a, c) {
    var r = await projBase(a); if (r.err) return r;
    if (!a.iid || !a.draft_note_id) return { err: '需要 iid / draft_note_id' };
    var out = await api({
      url: r.proj + '/merge_requests/' + a.iid + '/draft_notes/' + a.draft_note_id + '/publish',
      method: 'PUT', body: {}, callId: c,
    });
    if (out.err) return out;
    return { data: { published: true, draft_note_id: a.draft_note_id } };
  });

op('bulk_publish_draft_notes', 'draft_notes', '一次发布 MR 上全部草稿评论(写操作)', PROJ_DOC + ', iid*:int',
  async function (a, c) {
    var r = await projBase(a); if (r.err) return r;
    if (!a.iid) return { err: '需要 iid' };
    var out = await api({
      url: r.proj + '/merge_requests/' + a.iid + '/draft_notes/bulk_publish',
      method: 'POST', body: {}, callId: c,
    });
    if (out.err) return out;
    return { data: { published: true } };
  });

op('delete_draft_note', 'draft_notes', '删未发布的草稿评论', PROJ_DOC + ', iid*:int, draft_note_id*:int',
  async function (a, c) {
    var r = await projBase(a); if (r.err) return r;
    if (!a.iid || !a.draft_note_id) return { err: '需要 iid / draft_note_id' };
    var out = await api({
      url: r.proj + '/merge_requests/' + a.iid + '/draft_notes/' + a.draft_note_id,
      method: 'DELETE', callId: c,
    });
    if (out.err) return out;
    return { data: { deleted: true, draft_note_id: a.draft_note_id } };
  });

/* ── reactions(9,award emoji) ─────────────────────────────────────── */

var EMOJI_DOC = 'name 是 emoji 名,如 thumbsup / thumbsdown / heart / rocket';

op('list_issue_award_emoji', 'reactions', '列 issue 的 award emoji', PROJ_DOC + ', iid*:int',
  async function (a, c) {
    var r = await projBase(a); if (r.err) return r;
    if (!a.iid) return { err: '需要 iid' };
    return api({ url: r.proj + '/issues/' + a.iid + '/award_emoji', callId: c });
  });

op('add_issue_award_emoji', 'reactions', '给 issue 加 award emoji(' + EMOJI_DOC + ')', PROJ_DOC + ', iid*:int, name*:string',
  async function (a, c) {
    var r = await projBase(a); if (r.err) return r;
    if (!a.iid || !a.name) return { err: '需要 iid / name' };
    return api({ url: r.proj + '/issues/' + a.iid + '/award_emoji', method: 'POST', body: { name: a.name }, callId: c });
  });

op('remove_issue_award_emoji', 'reactions', '删 issue 上自己的 award emoji(award_id 来自 list)', PROJ_DOC + ', iid*:int, award_id*:int',
  async function (a, c) {
    var r = await projBase(a); if (r.err) return r;
    if (!a.iid || !a.award_id) return { err: '需要 iid / award_id' };
    var out = await api({ url: r.proj + '/issues/' + a.iid + '/award_emoji/' + a.award_id, method: 'DELETE', callId: c });
    if (out.err) return out;
    return { data: { removed: true, award_id: a.award_id } };
  });

op('list_merge_request_award_emoji', 'reactions', '列 MR 的 award emoji', PROJ_DOC + ', iid*:int',
  async function (a, c) {
    var r = await projBase(a); if (r.err) return r;
    if (!a.iid) return { err: '需要 iid' };
    return api({ url: r.proj + '/merge_requests/' + a.iid + '/award_emoji', callId: c });
  });

op('add_merge_request_award_emoji', 'reactions', '给 MR 加 award emoji(' + EMOJI_DOC + ')', PROJ_DOC + ', iid*:int, name*:string',
  async function (a, c) {
    var r = await projBase(a); if (r.err) return r;
    if (!a.iid || !a.name) return { err: '需要 iid / name' };
    return api({ url: r.proj + '/merge_requests/' + a.iid + '/award_emoji', method: 'POST', body: { name: a.name }, callId: c });
  });

op('remove_merge_request_award_emoji', 'reactions', '删 MR 上自己的 award emoji', PROJ_DOC + ', iid*:int, award_id*:int',
  async function (a, c) {
    var r = await projBase(a); if (r.err) return r;
    if (!a.iid || !a.award_id) return { err: '需要 iid / award_id' };
    var out = await api({ url: r.proj + '/merge_requests/' + a.iid + '/award_emoji/' + a.award_id, method: 'DELETE', callId: c });
    if (out.err) return out;
    return { data: { removed: true, award_id: a.award_id } };
  });

function noteableSeg(a) {
  if (a.noteable !== 'issues' && a.noteable !== 'merge_requests') {
    return { err: 'noteable 只认 issues / merge_requests' };
  }
  if (!a.iid || !a.note_id) return { err: '需要 iid / note_id' };
  return { seg: '/' + a.noteable + '/' + a.iid + '/notes/' + a.note_id + '/award_emoji' };
}

op('list_note_award_emoji', 'reactions', '列 issue / MR 某条评论(note)的 award emoji',
  PROJ_DOC + ', noteable*:issues|merge_requests, iid*:int, note_id*:int',
  async function (a, c) {
    var r = await projBase(a); if (r.err) return r;
    var n = noteableSeg(a); if (n.err) return n;
    return api({ url: r.proj + n.seg, callId: c });
  });

op('add_note_award_emoji', 'reactions', '给评论(note)加 award emoji(' + EMOJI_DOC + ')',
  PROJ_DOC + ', noteable*:issues|merge_requests, iid*:int, note_id*:int, name*:string',
  async function (a, c) {
    var r = await projBase(a); if (r.err) return r;
    var n = noteableSeg(a); if (n.err) return n;
    if (!a.name) return { err: '需要 name' };
    return api({ url: r.proj + n.seg, method: 'POST', body: { name: a.name }, callId: c });
  });

op('remove_note_award_emoji', 'reactions', '删评论(note)上自己的 award emoji',
  PROJ_DOC + ', noteable*:issues|merge_requests, iid*:int, note_id*:int, award_id*:int',
  async function (a, c) {
    var r = await projBase(a); if (r.err) return r;
    var n = noteableSeg(a); if (n.err) return n;
    if (!a.award_id) return { err: '需要 award_id' };
    var out = await api({ url: r.proj + n.seg + '/' + a.award_id, method: 'DELETE', callId: c });
    if (out.err) return out;
    return { data: { removed: true, award_id: a.award_id } };
  });

/* ── groups(4) ─────────────────────────────────────────────────────── */

var GROUP_DOC = 'group_id*:int|string(group id 或完整 path,如 "smash" / "smash/sub")';

op('list_group_milestones', 'groups', '列 group 里程碑', GROUP_DOC + ', state?:active|closed, search?, ' + PP_DOC,
  async function (a, c) {
    if (a.group_id === undefined || a.group_id === null || a.group_id === '') return { err: '需要 group_id' };
    var r = await apiBase(a); if (r.err) return r;
    return api({
      url: r.base + '/groups/' + encodeURIComponent(String(a.group_id)) + '/milestones' + qs({ state: a.state, search: a.search, per_page: a.per_page, page: a.page }),
      callId: c,
    });
  });

op('list_group_members', 'groups', '列 group 成员', GROUP_DOC + ', query?, ' + PP_DOC,
  async function (a, c) {
    if (a.group_id === undefined || a.group_id === null || a.group_id === '') return { err: '需要 group_id' };
    var r = await apiBase(a); if (r.err) return r;
    return api({
      url: r.base + '/groups/' + encodeURIComponent(String(a.group_id)) + '/members' + qs({ query: a.query, per_page: a.per_page, page: a.page }),
      callId: c,
    });
  });

op('list_group_issues', 'groups', '列 group 下所有项目的 issue',
  GROUP_DOC + ', state?:opened|closed|all, labels?, scope?, author_username?, assignee_username?, search?, milestone?, created_after?, created_before?, updated_after?, updated_before?, order_by?:created_at|updated_at, sort?, ' + PP_DOC,
  async function (a, c) {
    if (a.group_id === undefined || a.group_id === null || a.group_id === '') return { err: '需要 group_id' };
    var r = await apiBase(a); if (r.err) return r;
    return api({
      url: r.base + '/groups/' + encodeURIComponent(String(a.group_id)) + '/issues' + qs({
        state: a.state, labels: a.labels, scope: a.scope,
        author_username: a.author_username, assignee_username: a.assignee_username,
        search: a.search, milestone: a.milestone,
        created_after: a.created_after, created_before: a.created_before,
        updated_after: a.updated_after, updated_before: a.updated_before,
        order_by: a.order_by, sort: a.sort, per_page: a.per_page, page: a.page,
      }),
      callId: c,
    });
  });

op('list_group_merge_requests', 'groups', '列 group 下所有项目的 MR',
  GROUP_DOC + ', ' + MR_LIST_QS_DOC,
  async function (a, c) {
    if (a.group_id === undefined || a.group_id === null || a.group_id === '') return { err: '需要 group_id' };
    var r = await apiBase(a); if (r.err) return r;
    return api({
      url: r.base + '/groups/' + encodeURIComponent(String(a.group_id)) + '/merge_requests' + mrListQs(a),
      callId: c,
    });
  });

/* ── environments(2) ───────────────────────────────────────────────── */

op('list_project_environments', 'environments', '列部署环境', PROJ_DOC + ', name?, search?, states?:available|stopping|stopped, ' + PP_DOC,
  async function (a, c) {
    var r = await projBase(a); if (r.err) return r;
    return api({
      url: r.proj + '/environments' + qs({ name: a.name, search: a.search, states: a.states, per_page: a.per_page, page: a.page }),
      callId: c,
    });
  });

op('list_project_deployments', 'environments', '列 deployment',
  PROJ_DOC + ', environment?, status?:created|running|success|failed|canceled|blocked, updated_after?, updated_before?, order_by?:id|iid|created_at|updated_at|ref, sort?, ' + PP_DOC,
  async function (a, c) {
    var r = await projBase(a); if (r.err) return r;
    return api({
      url: r.proj + '/deployments' + qs({
        environment: a.environment, status: a.status,
        updated_after: a.updated_after, updated_before: a.updated_before,
        order_by: a.order_by, sort: a.sort, per_page: a.per_page, page: a.page,
      }),
      callId: c,
    });
  });

/* ── wiki(2) ───────────────────────────────────────────────────────── */

op('list_wiki_pages', 'wiki', '列项目 wiki 页(with_content=true 带正文)', PROJ_DOC + ', with_content?:bool',
  async function (a, c) {
    var r = await projBase(a); if (r.err) return r;
    return api({ url: r.proj + '/wikis' + qs({ with_content: a.with_content }), callId: c });
  });

op('get_wiki_page', 'wiki', '按 slug 读单个 wiki 页', PROJ_DOC + ', slug*:string',
  async function (a, c) {
    var r = await projBase(a); if (r.err) return r;
    if (!a.slug) return { err: '需要 slug' };
    return api({ url: r.proj + '/wikis/' + encodeURIComponent(String(a.slug)), callId: c });
  });

/* ── snippets(2) ───────────────────────────────────────────────────── */

op('list_snippets', 'snippets', '列项目 snippet(单页 100)', PROJ_DOC,
  async function (a, c) {
    var r = await projBase(a); if (r.err) return r;
    return api({ url: r.proj + '/snippets?per_page=100', callId: c });
  });

op('get_snippet', 'snippets', '读单个 snippet', PROJ_DOC + ', snippet_id*:int',
  async function (a, c) {
    var r = await projBase(a); if (r.err) return r;
    if (!a.snippet_id) return { err: '需要 snippet_id' };
    return api({ url: r.proj + '/snippets/' + a.snippet_id, callId: c });
  });

/* ── releases(2) ───────────────────────────────────────────────────── */

op('list_releases', 'releases', '列 release', PROJ_DOC + ', order_by?:released_at|created_at, sort?:asc|desc, ' + PP_DOC,
  async function (a, c) {
    var r = await projBase(a); if (r.err) return r;
    return api({ url: r.proj + '/releases' + qs({ order_by: a.order_by, sort: a.sort, per_page: a.per_page, page: a.page }), callId: c });
  });

op('get_release', 'releases', '按 tag 名读单个 release', PROJ_DOC + ', tag_name*:string',
  async function (a, c) {
    var r = await projBase(a); if (r.err) return r;
    if (!a.tag_name) return { err: '需要 tag_name' };
    return api({ url: r.proj + '/releases/' + encodeURIComponent(String(a.tag_name)), callId: c });
  });

/* ── meta(1) ───────────────────────────────────────────────────────── */

op('get_current_user', 'meta', '当前 token 对应的用户(username / id / 主页)', '无必填参数(instance? 选实例)',
  async function (a, c) {
    var r = await apiBase(a); if (r.err) return r;
    return api({ url: r.base + '/user', callId: c });
  });

/* ── list_tools / call_tool 元工具 ─────────────────────────────────── */

function listTools(args) {
  var category = args && args.category ? String(args.category) : '';
  if (!category) {
    var overview = {};
    for (var cat in CATEGORIES) {
      if (!Object.prototype.hasOwnProperty.call(CATEGORIES, cat)) continue;
      overview[cat] = { count: 0, description: CATEGORIES[cat] };
    }
    for (var name in OPS) {
      if (!Object.prototype.hasOwnProperty.call(OPS, name)) continue;
      overview[OPS[name].cat].count++;
    }
    return {
      ok: true,
      result: {
        categories: overview,
        hint: '传 category 看该类目下的操作明细;执行用 call_tool({name, args})。project 级操作必须显式传 project_path;配了多个 GitLab 实例时在 args 里带 instance(连接 id 或实例地址)选实例。',
      },
    };
  }
  if (!CATEGORIES[category]) {
    return { ok: false, message: '未知类目:' + category + '(可用:' + Object.keys(CATEGORIES).join(' / ') + ')' };
  }
  var tools = [];
  for (var n in OPS) {
    if (!Object.prototype.hasOwnProperty.call(OPS, n)) continue;
    if (OPS[n].cat !== category) continue;
    tools.push({ name: n, description: OPS[n].desc, params: OPS[n].params });
  }
  return {
    ok: true,
    result: { category: category, tools: tools, hint: '执行用 call_tool({name, args});参数记法:* 必填,pp = per_page/page;所有操作可带 instance? 选 GitLab 实例。' },
  };
}

async function callTool(args, callId) {
  var name = args && args.name ? String(args.name) : '';
  if (!name) return fail('需要 name(list_tools 可查)');
  var entry = OPS[name];
  if (!entry) {
    return fail('未知操作:' + name + '——用 list_tools 查目录(类目:' + Object.keys(CATEGORIES).join(' / ') + ')');
  }
  var inner = args.args && typeof args.args === 'object' ? args.args : {};
  // save_dir / dir 票据与附件指纹由主机注入在 call_tool 这一层,下传给具体操作。
  if (args.save_deposit) inner.save_deposit = args.save_deposit;
  if (args.dir_deposit) inner.dir_deposit = args.dir_deposit;
  if (args.attachments && inner.attachments === undefined) inner.attachments = args.attachments;
  var out = await entry.run(inner, callId);
  if (out.err) {
    // 失败默认带上参数说明,供 AI 自纠重试(两段式约定);服务端能力限制等非参数错误可显式省略,避免误导成参数错误。
    return fail(out.noParamsHint ? out.err : out.err + '\n该操作参数:' + entry.params);
  }
  if (out.result) return { ok: true, result: out.result };
  var outFile = typeof args.out_file === 'string' && args.out_file.trim() ? args.out_file.trim() : null;
  return deliver(out.data, Boolean(args.raw), outFile, callId);
}

var LOCALE_FALLBACK = 'en';
/* null = 尚未从宿主拿到语言;此时按英文回退,下次调用再取。 */
var hostLocale = null;
var localeRequest = null;

function normalizeLocale(value) {
  return typeof value === 'string' && Object.prototype.hasOwnProperty.call(MESSAGES, value) ? value : LOCALE_FALLBACK;
}

function currentLocale() {
  return hostLocale || LOCALE_FALLBACK;
}

async function requestHostLocale() {
  if (typeof cindy.request !== 'function') return null;
  var timer = null;
  try {
    // 宿主不回应时不能卡住工具调用:3 秒取不到就按英文,下次调用再试。
    var r = await Promise.race([
      cindy.request({ kind: 'app-context' }),
      new Promise(function (resolve) { timer = setTimeout(function () { resolve(null); }, 3000); }),
    ]);
    var locale = r && r.ok && r.context && r.context.locale;
    return typeof locale === 'string' ? normalizeLocale(locale) : null;
  } catch (e) {
    return null;
  } finally {
    if (timer !== null) clearTimeout(timer);
  }
}

/* 并发的 tool-call 共享同一个请求;成功后缓存,之后靠 host-context-changed 更新。 */
function ensureLocale() {
  if (hostLocale) return Promise.resolve(hostLocale);
  if (!localeRequest) {
    localeRequest = requestHostLocale().then(function (locale) {
      localeRequest = null;
      // 请求途中若已收到 host-context-changed,以事件里的新语言为准。
      if (!hostLocale && locale) hostLocale = locale;
      return currentLocale();
    });
  }
  return localeRequest;
}

var MESSAGES = {
  "zh-CN": {
    "status404": "对象不存在或无访问权(HTTP 404)",
    "prAskTitle": "要发 MR 吗？",
    "prCommitOne": "1 个提交",
    "prCommitMany": "{count} 个提交",
    "prFileOne": "1 个文件",
    "prFileMany": "{count} 个文件",
    "prPublish": "发 MR",
    "prPublishDraft": "发成草稿",
    "prBusyPublish": "提交中…",
    "prBusyDraft": "草稿提交中…",
    "prBusyFollow": "开启中…",
    "prBusyPause": "暂停中…",
    "prBusyStop": "停止中…",
    "prBusyReady": "转换中…",
    "prBusyResume": "恢复中…",
    "prBusyMerge": "合并中…",
    "prPublishingTitle": "正在发 MR",
    "prPublishingDraftTitle": "正在发草稿 MR",
    "prPublishingMeta": "完成后会在这里显示 MR",
    "prQueuedMeta": "已排队，当前回复结束后开始",
    "prStateOpen": "已发布",
    "prStateDraft": "草稿",
    "prFollowPaused": "跟进已暂停",
    "prStateFollowing": "跟进中",
    "prStateMerged": "已合并",
    "prStateClosed": "已关闭",
    "prFollowEnded": "跟进已结束",
    "prFollow": "自动跟进到合并",
    "prFollowStarting": "正在开启跟进",
    "prMarkReady": "转为正式 MR",
    "prMerge": "合并",
    "prMergeConfirm": "确认合并",
    "prMergeCancel": "取消",
    "prMergePrompt": "将提交 {sha} 合并到 {base}？",
    "prMergeMethod_squash": "压缩合并",
    "prMergeChanged": "未发送合并请求：提交、目标分支、账号或可合并状态已变化，或现在无法核实。",
    "prMergeRejected": "平台拒绝了合并，本次未合并。请在原站查看状态。",
    "prMergeUnknown": "无法确认上次合并结果，请核对状态。不会自动重试。",
    "prMergeRecheck": "核对状态",
    "prMarkingReady": "正在转为正式 MR",
    "prScheduleFailed": "未能确认后台跟进状态（{detail}）",
    "prReadyFailed": "没能转为正式 MR：{detail}",
    "prReadyUnknown": "不确定是否已转为正式 MR，请先到 GitLab 核对，不要重复点",
    "prSaveFailed": "卡片状态没能保存，请稍后重试",
    "prSettingsLater": "卡片设置暂时读不到，改名和跟进的待办留到下次调用 mr_card 时再给",
    "prSettingsReadFailed": "无法读取 MR 跟进设置，请稍后重试；当前不能判断自动跟进是否开启。",
    "agentSettingsChanged": "设置刚被改过，请重新读取后再改",
    "agentSettingsModelMissing": "所选位置没有提供 {model}（{provider}），设置没有改动。请从可用模型里重新选择",
    "agentSettingsModelUnverified": "读不到模型列表，无法确认所选模型可用，设置没有改动。请稍后再试",
    "agentSettingsGroupMissing": "找不到智能路由 {group}，设置没有改动",
    "agentSettingsInvalid": "需要 {fields}",
    "prSettingsUnreadable": "卡片设置暂时读不到，没有发出。请稍后再点一次",
    "prOwnershipUnknown": "无法确认 MR 卡片所属任务，请先回原任务刷新已有卡片，不要新建自动跟进。",
    "prOtherTask": "已展示只读 MR 状态卡片。跳转入口已在卡片内，不要在回复中重复显示 task_url；不要改名、操作原卡片或在当前任务启动自动跟进。",
    "prReadOnly": "其他任务正在跟进",
    "prOtherStarting": "其他任务正在开启跟进",
    "prOtherStopping": "其他任务正在停止跟进",
    "prOpenTask": "打开跟进任务",
    "prCardNotDelivered": "卡片没能显示到对话里，请用同一个 card_id 再调用一次 mr_card",
    "prCardNotShown": "卡片没能显示（例如 IM 渠道），状态已保存；跟进申请、开启和停止的报告仍然有效",
    "prThreadsTruncated": "评审线程太多，未能读完，无法确认未解决数量",
    "prHandedOffSaveFailed": "已交给 Agent，但卡片状态没能保存。请先看对话，不要重复点",
    "prStop": "停止",
    "prStopping": "正在停止跟进",
    "prSettings": "MR 设置",
    "prCopyLink": "复制链接",
    "prHideSettings": "收起 MR 设置",
    "prAutoRename": "发完自动改名",
    "prAutoRenameHint": "任务标题改成 !编号 简短主题",
    "prAutoFollow": "发完自动跟进",
    "prAutoFollowHint": "后台修 CI 和 review 意见，需要你时再通知",
    "prAutoArchive": "合并后自动归档",
    "prAutoArchiveHint": "你看过已合并的卡片、离开这个任务后归档；有未提交的改动时保留",
    "prArchiveTask": "归档任务",
    "prTurnOn": "开启「{name}」",
    "prScopeLabel": "生效范围",
    "prScopePr": "本 MR",
    "prScopePublish": "本次发布",
    "prScopeRepo": "本项目",
    "prScopeGlobal": "所有任务",
    "prScopeHintPr": "仅对 !{number} 生效，优先于 {repo}",
    "prScopeHintPublish": "仅对本次发布生效，优先于 {repo}",
    "prScopeHintRepo": "对 {repo} 生效，优先于所有任务",
    "prScopeHintGlobal": "对所有未单独设置的项目与 MR 生效",
    "prResetAll": "恢复继承 ({count})",
    "prResetField": "恢复「{name}」继承",
    "prResetModelTask": "恢复跟随当前任务",
    "prFollowModelShort": "跟进模型",
    "prFollowModelTask": "跟随当前任务",
    "prFollowModelTaskShort": "使用任务当前模型",
    "prChoiceCurrent": "{name}（当前）",
    "prFollowModelChangeTo": "更换模型（当前：{name}）",
    "prEffortMinimal": "最低",
    "prEffortLow": "低",
    "prEffortMedium": "中",
    "prEffortHigh": "高",
    "prEffortXhigh": "超高",
    "prEffortMax": "最高",
    "prFastMode": "快速",
    "prUltrafastMode": "超快",
    "prFollowModelFailed": "没能打开模型选择：{detail}",
    "prFollowModelFallback": "当前宿主不支持为绑定任务指定该插件引擎，本次跟进已沿用当前任务模型",
    "prTurnOff": "关闭「{name}」",
    "prCiPassed": "CI 通过",
    "prCiFailed": "CI 未通过",
    "prCiRunning": "CI 运行中",
    "prThreadsOpen": "{count} 条意见待处理",
    "prThreadsNone": "没有待处理意见",
    "prMergeReady": "可以合并",
    "prMergeConflict": "有冲突",
    "prMergeBehind": "需要同步 {base}",
    "prMergeApproval": "等待审批",
    "prMergeChanges": "需要修改",
    "prMergeWaiting": "等待合并",
    "prHandoffFailed": "没能交给 Agent，请直接在对话里告诉它",
    "prHandoffUnknown": "不确定是否已交给 Agent，请先看对话，不要重复点",
    "prSettingFailed": "设置没有保存，请稍后再试",
    "prNeedRepo": "需要 project_path(group/project 形式)",
    "prNeedHead": "询问卡片需要 head(改动所在的分支)",
    "prBadPr": "mr 需要是 GitLab MR 链接或编号",
    "prBadCardId": "card_id 无效",
    "prCardNotFound": "找不到 card_id 对应的卡片，已新建一张",
    "prMovedBelow": "最新状态在下方",
    "prFetchFailed": "读取 MR 信息失败({detail})，卡片按已知信息显示",
    "prNextAsk": "卡片已显示。等用户点击或在对话里明确说要发，不要再用文字重复询问；点击会以本插件代发的消息送达。创建 MR 后用 card_id 和 mr 再调用 mr_card，renamed / following 只填已经完成的动作。",
    "prNextApply": "卡片设置要求发完后做 todo 里的事。做完还没做的，再用 card_id 调用 mr_card，带上 renamed / following。",
    "prNextUpdated": "卡片已更新。",
    "prTodoRename": "根据「{title}」提炼简短主题，用 cindy_helper 的 set_current_session_title 把当前任务改名为「!编号 简短主题」；保留编号和核心含义，去掉 MR、跟进等流程前缀及冗余描述，不照搬完整 MR 标题",
    "prTodoRenameTagGuard": "；改名前先用 cindy_helper 的 get_task_tags 检查当前任务，如果已被用户打过标签则跳过改名",
    "prTodoFollow": "按 mr 技能开始后台跟进 {url}",
    "prClickPublish": "用户在 MR 卡片上点了「发 MR」。按 mr 技能现在提交、推送并创建这个 MR；创建后按事件里的 settings 处理改名和跟进，再用 card_id 调用 mr_card 更新卡片。",
    "prClickPublishDraft": "用户在 MR 卡片上点了「发成草稿」。按 mr 技能现在提交、推送并创建 draft MR；创建后按事件里的 settings 处理改名，再用 card_id 调用 mr_card 更新卡片。",
    "prClickFollow": "用户在 MR 卡片上点了「自动跟进到合并」。按 mr 技能开始后台跟进 {url}，再用 card_id 调用 mr_card，following=true。",
    "prReadyFollow": "用户在 MR 卡片上把草稿转成了正式 MR，卡片设置是发完自动跟进。按 mr 技能开始后台跟进 {url}，再用 card_id 调用 mr_card，following=true。",
    "prClickOpenTask": "用户点击了旧版卡片的任务入口。请仅在当前回复中显示一个 Markdown 链接：[打开跟进任务]({url})。这是导航请求，不要启动、停止或转移跟进，不要改名、修改卡片或创建定时任务。",
    "prClickStop": "用户在 MR 卡片上点了「停止」跟进。删除 {url} 的跟进定时任务，再用 card_id 调用 mr_card，following=false。"
  },
  "en": {
    "status404": "Not found or no access (HTTP 404)",
    "prAskTitle": "Open a merge request?",
    "prCommitOne": "1 commit",
    "prCommitMany": "{count} commits",
    "prFileOne": "1 file",
    "prFileMany": "{count} files",
    "prPublish": "Open MR",
    "prPublishDraft": "Open as draft",
    "prBusyPublish": "Opening…",
    "prBusyDraft": "Opening draft…",
    "prBusyFollow": "Starting…",
    "prBusyPause": "Pausing…",
    "prBusyStop": "Stopping…",
    "prBusyReady": "Marking ready…",
    "prBusyResume": "Resuming…",
    "prBusyMerge": "Merging…",
    "prPublishingTitle": "Opening the merge request",
    "prPublishingDraftTitle": "Opening a draft merge request",
    "prPublishingMeta": "The merge request will appear here when it is ready.",
    "prQueuedMeta": "Queued. It starts after the current reply.",
    "prStateOpen": "Open",
    "prStateDraft": "Draft",
    "prFollowPaused": "Follow-up paused",
    "prStateFollowing": "Following",
    "prStateMerged": "Merged",
    "prStateClosed": "Closed",
    "prFollowEnded": "Following ended",
    "prFollow": "Auto-follow until merged",
    "prFollowStarting": "Starting to follow",
    "prMarkReady": "Mark ready for review",
    "prMerge": "Merge",
    "prMergeConfirm": "Confirm merge",
    "prMergeCancel": "Cancel",
    "prMergePrompt": "Merge commit {sha} into {base}?",
    "prMergeMethod_squash": "Squash and merge",
    "prMergeChanged": "Merge not sent: the commit, target branch, account or eligibility changed or could not be verified.",
    "prMergeRejected": "The platform rejected the merge. Check the status on the original site.",
    "prMergeUnknown": "Could not confirm the merge result. Check the status. No automatic retry.",
    "prMergeRecheck": "Check status",
    "prMarkingReady": "Marking ready for review",
    "prScheduleFailed": "Could not verify background follow-up ({detail})",
    "prReadyFailed": "Could not mark it ready for review: {detail}",
    "prReadyUnknown": "Not sure the MR was marked ready. Check it on GitLab before clicking again.",
    "prSaveFailed": "Could not save the card state. Try again in a moment.",
    "prSettingsLater": "The card settings could not be read, so the rename and follow to-do list will come with the next mr_card call.",
    "prSettingsReadFailed": "Could not read MR follow-up settings. Try again later; whether auto-follow is enabled is currently unknown.",
    "agentSettingsChanged": "The settings just changed. Read them again before updating.",
    "agentSettingsModelMissing": "{model} ({provider}) is not offered at the selected location. Nothing was changed. Choose one of the available models.",
    "agentSettingsModelUnverified": "Could not read the model list to confirm the selected model. Nothing was changed. Try again later.",
    "agentSettingsGroupMissing": "Smart route {group} was not found. Nothing was changed.",
    "agentSettingsInvalid": "Required: {fields}",
    "prSettingsUnreadable": "The card settings could not be read, so nothing was sent. Try again in a moment.",
    "prOwnershipUnknown": "Cannot verify the MR card task. Refresh the existing card in its original task before starting any follow-up.",
    "prOtherTask": "A read-only MR status card is shown. The card contains the task link; do not repeat task_url in your reply; do not rename, operate the original card, or start following here.",
    "prReadOnly": "Following in another task",
    "prOtherStarting": "Starting follow-up in another task",
    "prOtherStopping": "Stopping follow-up in another task",
    "prOpenTask": "Open follow-up task",
    "prCardNotDelivered": "The card could not be shown in the conversation. Call mr_card again with the same card_id.",
    "prCardNotShown": "The card could not be shown (for example in an IM channel); the state is saved, so follow claims and start/stop reports still count.",
    "prThreadsTruncated": "Too many review threads to read them all, so the unresolved count is unknown",
    "prHandedOffSaveFailed": "Handed to the agent, but the card state could not be saved. Check the conversation and do not click again.",
    "prStop": "Stop",
    "prStopping": "Stopping",
    "prSettings": "MR settings",
    "prCopyLink": "Copy link",
    "prHideSettings": "Hide MR settings",
    "prAutoRename": "Rename after opening",
    "prAutoRenameHint": "Retitle the task as !number short topic",
    "prAutoFollow": "Follow after opening",
    "prAutoFollowHint": "Fix CI and review feedback in the background and notify you only when needed",
    "prAutoArchive": "Archive after merge",
    "prAutoArchiveHint": "Archive the task after you have seen it merged and moved on; kept while anything is uncommitted",
    "prArchiveTask": "Archive task",
    "prTurnOn": "Turn on \"{name}\"",
    "prScopeLabel": "Scope",
    "prScopePr": "This MR",
    "prScopePublish": "This publish",
    "prScopeRepo": "This project",
    "prScopeGlobal": "All tasks",
    "prScopeHintPr": "Applies only to !{number}; overrides {repo}",
    "prScopeHintPublish": "Applies only to this publish; overrides {repo}",
    "prScopeHintRepo": "Applies to {repo}; overrides all tasks",
    "prScopeHintGlobal": "Default for all projects and MRs without overrides",
    "prResetAll": "Reset ({count})",
    "prResetField": "Reset \"{name}\" to inherited",
    "prResetModelTask": "Reset to task model",
    "prFollowModelShort": "Follow model",
    "prFollowModelTask": "Follow this task",
    "prFollowModelTaskShort": "Uses this task's current model",
    "prChoiceCurrent": "{name} (current)",
    "prFollowModelChangeTo": "Change model (now {name})",
    "prEffortMinimal": "Minimal",
    "prEffortLow": "Low",
    "prEffortMedium": "Medium",
    "prEffortHigh": "High",
    "prEffortXhigh": "Extra high",
    "prEffortMax": "Max",
    "prFastMode": "Fast",
    "prUltrafastMode": "Ultra fast",
    "prFollowModelFailed": "Could not open the model picker: {detail}",
    "prFollowModelFallback": "This host does not support an explicit plugin-engine override on a bound task; follow-up started with this task's current model",
    "prTurnOff": "Turn off \"{name}\"",
    "prCiPassed": "CI passed",
    "prCiFailed": "CI failed",
    "prCiRunning": "CI running",
    "prThreadsOpen": "Open review threads: {count}",
    "prThreadsNone": "No open review threads",
    "prMergeReady": "Ready to merge",
    "prMergeConflict": "Has conflicts",
    "prMergeBehind": "Behind {base}",
    "prMergeApproval": "Waiting for approval",
    "prMergeChanges": "Changes requested",
    "prMergeWaiting": "Waiting to merge",
    "prHandoffFailed": "Could not hand this to the agent. Tell it in the conversation instead.",
    "prHandoffUnknown": "Not sure the agent received this. Check the conversation before clicking again.",
    "prSettingFailed": "The setting was not saved. Try again later.",
    "prNeedRepo": "project_path is required (group/project)",
    "prNeedHead": "An ask card needs head (the branch with the changes)",
    "prBadPr": "mr must be a GitLab merge request URL or number",
    "prBadCardId": "Invalid card_id",
    "prCardNotFound": "No card matches card_id, so a new one was created",
    "prMovedBelow": "Latest status is below",
    "prFetchFailed": "Could not read the merge request ({detail}); the card shows what is known",
    "prNextAsk": "The card is shown. Wait for the user to click or explicitly ask to open it, and do not ask again in text; clicks arrive as messages sent by this plugin. After creating the MR, call mr_card again with card_id and mr; set renamed / following only for actions already done.",
    "prNextApply": "The card settings ask for the todo items after opening. Do any not done yet, then call mr_card with card_id, renamed and following.",
    "prNextUpdated": "Card updated.",
    "prTodoRename": "Condense \"{title}\" into \"!number short topic\" and rename the current task with cindy_helper set_current_session_title; preserve the number and core meaning, omit workflow prefixes such as MR or Follow and redundant wording, and do not copy the full MR title",
    "prTodoRenameTagGuard": "; before renaming, check the current task with cindy_helper get_task_tags and skip renaming if the task already has any tag",
    "prTodoFollow": "Start following {url} in the background with the mr workflow",
    "prClickPublish": "The user clicked \"Open MR\" on the MR card. Commit, push and open this merge request now with the mr workflow; afterwards handle renaming and following as the event settings say, then call mr_card with card_id to update the card.",
    "prClickPublishDraft": "The user clicked \"Open as draft\" on the MR card. Commit, push and open a draft merge request now with the mr workflow; afterwards handle renaming as the event settings say, then call mr_card with card_id to update the card.",
    "prClickFollow": "The user clicked \"Auto-follow until merged\" on the MR card. Start following {url} in the background with the mr workflow, then call mr_card with card_id and following=true.",
    "prReadyFollow": "The user marked the draft ready for review on the MR card, and the card setting says to follow it automatically. Start following {url} in the background with the mr workflow, then call mr_card with card_id and following=true.",
    "prClickOpenTask": "The user clicked the legacy task entry. Reply only with one Markdown link: [Open follow-up task]({url}). This is navigation only: do not start, stop or transfer following, rename tasks, modify cards, or create schedules.",
    "prClickStop": "The user clicked \"Stop\" following on the MR card. Delete the follow-up schedule for {url}, then call mr_card with card_id and following=false."
  },
  "ja": {
    "status404": "対象が存在しないか、アクセス権がありません(HTTP 404)",
    "prAskTitle": "MR を作成しますか？",
    "prCommitOne": "1 件のコミット",
    "prCommitMany": "{count} 件のコミット",
    "prFileOne": "1 個のファイル",
    "prFileMany": "{count} 個のファイル",
    "prPublish": "MR を作成",
    "prPublishDraft": "下書きで作成",
    "prBusyPublish": "作成中…",
    "prBusyDraft": "下書きを作成中…",
    "prBusyFollow": "開始中…",
    "prBusyPause": "一時停止中…",
    "prBusyStop": "停止しています…",
    "prBusyReady": "切り替え中…",
    "prBusyResume": "再開中…",
    "prBusyMerge": "マージ中…",
    "prPublishingTitle": "MR を作成しています",
    "prPublishingDraftTitle": "下書き MR を作成しています",
    "prPublishingMeta": "作成が完了すると、ここに MR が表示されます",
    "prQueuedMeta": "キューに追加しました。現在の返信が終わると始まります",
    "prStateOpen": "公開済み",
    "prStateDraft": "下書き",
    "prFollowPaused": "フォローを一時停止中",
    "prStateFollowing": "フォロー中",
    "prStateMerged": "マージ済み",
    "prStateClosed": "クローズ済み",
    "prFollowEnded": "フォロー終了",
    "prFollow": "マージまで自動フォロー",
    "prFollowStarting": "フォローを開始しています",
    "prMarkReady": "正式な MR にする",
    "prMerge": "マージ",
    "prMergeConfirm": "マージを確認",
    "prMergeCancel": "キャンセル",
    "prMergePrompt": "コミット {sha} を {base} にマージしますか？",
    "prMergeMethod_squash": "スカッシュしてマージ",
    "prMergeChanged": "コミット、対象ブランチ、アカウントまたはマージ可否が変わったか確認できないため、マージを要求しませんでした。",
    "prMergeRejected": "プラットフォームがマージを拒否しました。元のサイトで状態を確認してください。",
    "prMergeUnknown": "マージ結果を確認できません。状態を確認してください。自動再試行は行いません。",
    "prMergeRecheck": "状態を確認",
    "prMarkingReady": "正式な MR に切り替えています",
    "prScheduleFailed": "バックグラウンドフォローを確認できませんでした（{detail}）",
    "prReadyFailed": "正式な MR にできませんでした：{detail}",
    "prReadyUnknown": "MR が正式になったか分かりません。もう一度押す前に GitLab で確認してください",
    "prSaveFailed": "カードの状態を保存できませんでした。しばらくしてからもう一度お試しください",
    "prSettingsLater": "カードの設定を読み込めなかったため、改名とフォローの作業は次回の mr_card 呼び出しでお知らせします",
    "prSettingsReadFailed": "MR のフォロー設定を読み取れません。後で再試行してください。自動フォローが有効かどうかは現在不明です。",
    "agentSettingsChanged": "設定が変更されたばかりです。読み直してから更新してください。",
    "agentSettingsModelMissing": "選択した場所では {model}（{provider}）を利用できません。設定は変更されていません。利用可能なモデルから選び直してください。",
    "agentSettingsModelUnverified": "モデル一覧を読み取れず、選択したモデルを確認できませんでした。設定は変更されていません。後で再試行してください。",
    "agentSettingsGroupMissing": "スマートルート {group} が見つかりません。設定は変更されていません。",
    "agentSettingsInvalid": "必須パラメータ: {fields}",
    "prSettingsUnreadable": "カードの設定を読み込めなかったため、何も送信していません。しばらくしてからもう一度お試しください",
    "prOwnershipUnknown": "MR カードの所属タスクを確認できません。元のタスクで既存カードを更新してからフォローしてください。",
    "prOtherTask": "読み取り専用の MR 状態カードを表示しました。タスクへのリンクはカード内にあるため返信で task_url を繰り返さず、改名・元のカードの操作・ここでのフォローは行わないでください。",
    "prReadOnly": "別のタスクでフォロー中",
    "prOtherStarting": "別のタスクでフォロー開始中",
    "prOtherStopping": "別のタスクでフォロー停止中",
    "prOpenTask": "フォロー中のタスクを開く",
    "prCardNotDelivered": "カードを会話に表示できませんでした。同じ card_id でもう一度 mr_card を呼んでください",
    "prCardNotShown": "カードを表示できませんでした（IM チャンネルなど）。状態は保存済みで、フォローの申請と開始・停止の報告は有効です",
    "prThreadsTruncated": "レビュースレッドが多すぎて読み切れず、未解決の数を確認できません",
    "prHandedOffSaveFailed": "エージェントに渡しましたが、カードの状態を保存できませんでした。会話を確認し、もう一度押さないでください",
    "prStop": "フォロー停止",
    "prStopping": "フォローを停止しています",
    "prSettings": "MR 設定",
    "prCopyLink": "リンクをコピー",
    "prHideSettings": "MR 設定を閉じる",
    "prAutoRename": "作成後に自動で改名",
    "prAutoRenameHint": "タスク名を「!番号 短いテーマ」に変更します",
    "prAutoFollow": "作成後に自動でフォロー",
    "prAutoFollowHint": "バックグラウンドで CI とレビュー指摘を直し、必要なときだけ通知します",
    "prAutoArchive": "マージ後に自動でアーカイブ",
    "prAutoArchiveHint": "マージ済みのカードを見てこのタスクを離れたらアーカイブします。未コミットの変更があるときは残します",
    "prArchiveTask": "タスクをアーカイブ",
    "prTurnOn": "「{name}」をオン",
    "prScopeLabel": "適用範囲",
    "prScopePr": "この MR",
    "prScopePublish": "今回の作成",
    "prScopeRepo": "このプロジェクト",
    "prScopeGlobal": "すべてのタスク",
    "prScopeHintPr": "!{number} のみに適用（{repo} より優先）",
    "prScopeHintPublish": "今回の作成のみに適用（{repo} より優先）",
    "prScopeHintRepo": "{repo} に適用（すべてのタスクより優先）",
    "prScopeHintGlobal": "個別設定のないすべてのプロジェクトと MR の既定値",
    "prResetAll": "継承に戻す ({count})",
    "prResetField": "「{name}」を継承に戻す",
    "prResetModelTask": "タスクのモデルに戻す",
    "prFollowModelShort": "フォローモデル",
    "prFollowModelTask": "タスクに合わせる",
    "prFollowModelTaskShort": "このタスクの現在のモデルを使用",
    "prChoiceCurrent": "{name}（現在）",
    "prFollowModelChangeTo": "モデルを変更（現在：{name}）",
    "prEffortMinimal": "最小",
    "prEffortLow": "低",
    "prEffortMedium": "中",
    "prEffortHigh": "高",
    "prEffortXhigh": "超高",
    "prEffortMax": "最高",
    "prFastMode": "高速",
    "prUltrafastMode": "超高速",
    "prFollowModelFailed": "モデルの選択を開けませんでした：{detail}",
    "prFollowModelFallback": "このホストは紐付け済みタスクへのプラグインエンジン指定に対応していないため、現在のタスクのモデルでフォローを開始しました",
    "prTurnOff": "「{name}」をオフ",
    "prCiPassed": "CI 成功",
    "prCiFailed": "CI 失敗",
    "prCiRunning": "CI 実行中",
    "prThreadsOpen": "未解決のレビュー {count} 件",
    "prThreadsNone": "未解決のレビューなし",
    "prMergeReady": "マージ可能",
    "prMergeConflict": "コンフリクトあり",
    "prMergeBehind": "{base} との同期が必要",
    "prMergeApproval": "承認待ち",
    "prMergeChanges": "修正依頼あり",
    "prMergeWaiting": "マージ待ち",
    "prHandoffFailed": "エージェントに渡せませんでした。会話で直接伝えてください",
    "prHandoffUnknown": "エージェントに届いたか分かりません。もう一度押す前に会話を確認してください",
    "prSettingFailed": "設定を保存できませんでした。しばらくしてから再試行してください",
    "prNeedRepo": "project_path(group/project 形式)が必要です",
    "prNeedHead": "確認カードには head(変更のあるブランチ)が必要です",
    "prBadPr": "mr には GitLab の MR URL か番号を指定してください",
    "prBadCardId": "card_id が無効です",
    "prCardNotFound": "card_id に対応するカードがないため、新しく作成しました",
    "prMovedBelow": "最新の状態は下にあります",
    "prFetchFailed": "MR 情報を取得できませんでした({detail})。分かっている情報でカードを表示します",
    "prNextAsk": "カードを表示しました。ユーザーのクリックか会話での明確な依頼を待ち、テキストで重ねて確認しないでください。クリックはこのプラグインが送るメッセージとして届きます。MR を作成したら card_id と mr を付けて mr_card を再度呼び、renamed / following には完了済みの操作だけを指定してください。",
    "prNextApply": "カード設定により、作成後に todo の操作が必要です。未完了のものを済ませてから、card_id・renamed・following を付けて mr_card を呼んでください。",
    "prNextUpdated": "カードを更新しました。",
    "prTodoRename": "「{title}」から短いテーマをまとめ、cindy_helper の set_current_session_title で現在のタスク名を「!番号 短いテーマ」に変更する。番号と核心を保ち、MR・フォローなどの手順の接頭辞や冗長な説明を省き、MR タイトル全体をそのまま使わない",
    "prTodoRenameTagGuard": "。改名前の確認として cindy_helper の get_task_tags で現在のタスクを確認し、既にタグが付いている場合は改名しない",
    "prTodoFollow": "MR ワークフローで {url} のバックグラウンドフォローを開始する",
    "prClickPublish": "ユーザーが MR カードの「MR を作成」を押しました。MR ワークフローに従って今すぐコミット・プッシュし、この MR をレビュー可能な状態で作成してください。作成後はイベントの settings に従って改名とフォローを処理し、card_id を付けて mr_card でカードを更新してください。",
    "prClickPublishDraft": "ユーザーが MR カードの「下書きで作成」を押しました。MR ワークフローに従って今すぐコミット・プッシュし、下書き MR を作成してください。作成後はイベントの settings に従って改名を処理し、card_id を付けて mr_card でカードを更新してください。",
    "prClickFollow": "ユーザーが MR カードの「マージまで自動フォロー」を押しました。MR ワークフローで {url} のバックグラウンドフォローを開始し、card_id と following=true を付けて mr_card を呼んでください。",
    "prReadyFollow": "ユーザーが MR カードで下書きを正式な MR にしました。カードの設定は作成後に自動フォローです。MR ワークフローで {url} のバックグラウンドフォローを開始し、card_id と following=true を付けて mr_card を呼んでください。",
    "prClickOpenTask": "旧版カードのタスク入口が押されました。返信には Markdown リンク [フォロー中のタスクを開く]({url}) を1つだけ表示してください。移動のみの要求です。フォローの開始・停止・移管、名前やカードの変更、スケジュールの作成はしないでください。",
    "prClickStop": "ユーザーが MR カードの「フォロー停止」を押しました。{url} のフォロー用スケジュールを削除し、card_id と following=false を付けて mr_card を呼んでください。"
  },
  "ko": {
    "status404": "대상이 없거나 접근 권한이 없습니다(HTTP 404)",
    "prAskTitle": "MR을 만들까요?",
    "prCommitOne": "커밋 1개",
    "prCommitMany": "커밋 {count}개",
    "prFileOne": "파일 1개",
    "prFileMany": "파일 {count}개",
    "prPublish": "MR 만들기",
    "prPublishDraft": "초안으로 만들기",
    "prBusyPublish": "만드는 중…",
    "prBusyDraft": "초안 만드는 중…",
    "prBusyFollow": "시작하는 중…",
    "prBusyPause": "일시 중지하는 중…",
    "prBusyStop": "중지하는 중…",
    "prBusyReady": "전환하는 중…",
    "prBusyResume": "다시 시작하는 중…",
    "prBusyMerge": "병합하는 중…",
    "prPublishingTitle": "MR을 만드는 중",
    "prPublishingDraftTitle": "초안 MR을 만드는 중",
    "prPublishingMeta": "생성이 완료되면 여기에 MR이 표시됩니다",
    "prQueuedMeta": "대기열에 추가했습니다. 현재 응답이 끝나면 시작합니다",
    "prStateOpen": "게시됨",
    "prStateDraft": "초안",
    "prFollowPaused": "팔로우 일시 중지됨",
    "prStateFollowing": "팔로우 중",
    "prStateMerged": "병합됨",
    "prStateClosed": "닫힘",
    "prFollowEnded": "팔로우 종료됨",
    "prFollow": "병합까지 자동 팔로우",
    "prFollowStarting": "팔로우 시작 중",
    "prMarkReady": "정식 MR로 전환",
    "prMerge": "병합",
    "prMergeConfirm": "병합 확인",
    "prMergeCancel": "취소",
    "prMergePrompt": "커밋 {sha}을(를) {base}에 병합할까요?",
    "prMergeMethod_squash": "스쿼시 후 병합",
    "prMergeChanged": "커밋, 대상 브랜치, 계정 또는 병합 가능 여부가 변경되었거나 확인되지 않아 병합을 요청하지 않았습니다.",
    "prMergeRejected": "플랫폼에서 병합을 거부했습니다. 원본 사이트에서 상태를 확인하세요.",
    "prMergeUnknown": "병합 결과를 확인할 수 없습니다. 상태를 확인하세요. 자동으로 재시도하지 않습니다.",
    "prMergeRecheck": "상태 확인",
    "prMarkingReady": "정식 MR로 전환 중",
    "prScheduleFailed": "백그라운드 팔로우를 확인하지 못했습니다 ({detail})",
    "prReadyFailed": "정식 MR로 전환하지 못했습니다: {detail}",
    "prReadyUnknown": "정식 MR로 전환됐는지 확실하지 않습니다. 다시 누르기 전에 GitLab에서 확인하세요",
    "prSaveFailed": "카드 상태를 저장하지 못했습니다. 잠시 후 다시 시도하세요",
    "prSettingsLater": "카드 설정을 읽지 못해 이름 변경과 팔로우 할 일은 다음 mr_card 호출 때 알려 드립니다",
    "prSettingsReadFailed": "MR 팔로우 설정을 읽을 수 없습니다. 나중에 다시 시도하세요. 자동 팔로우 활성화 여부는 현재 알 수 없습니다.",
    "agentSettingsChanged": "설정이 방금 변경되었습니다. 다시 읽은 후 수정하세요.",
    "agentSettingsModelMissing": "선택한 위치에서 {model}({provider})을 제공하지 않습니다. 변경된 내용은 없습니다. 사용 가능한 모델에서 다시 선택하세요.",
    "agentSettingsModelUnverified": "모델 목록을 읽지 못해 선택한 모델을 확인할 수 없습니다. 변경된 내용은 없습니다. 나중에 다시 시도하세요.",
    "agentSettingsGroupMissing": "스마트 라우팅 {group}을(를) 찾을 수 없습니다. 변경된 내용은 없습니다.",
    "agentSettingsInvalid": "필수 파라미터: {fields}",
    "prSettingsUnreadable": "카드 설정을 읽지 못해 아무것도 보내지 않았습니다. 잠시 후 다시 시도하세요",
    "prOwnershipUnknown": "MR 카드의 작업을 확인할 수 없습니다. 팔로우를 시작하기 전에 원래 작업에서 기존 카드를 새로 고치세요.",
    "prOtherTask": "읽기 전용 MR 상태 카드가 표시되었습니다. 작업 링크는 카드 안에 있으므로 답변에 task_url을 반복하지 마세요. 이름 변경, 원래 카드 조작 또는 여기서 팔로우를 시작하지 마세요.",
    "prReadOnly": "다른 작업에서 팔로우 중",
    "prOtherStarting": "다른 작업에서 팔로우 시작 중",
    "prOtherStopping": "다른 작업에서 팔로우 중지 중",
    "prOpenTask": "팔로우 작업 열기",
    "prCardNotDelivered": "카드를 대화에 표시하지 못했습니다. 같은 card_id로 mr_card를 다시 호출하세요",
    "prCardNotShown": "카드를 표시하지 못했습니다(예: IM 채널). 상태는 저장되었으며 팔로우 신청과 시작·중지 보고는 유효합니다",
    "prThreadsTruncated": "리뷰 스레드가 너무 많아 모두 읽지 못했고 미해결 수를 확인할 수 없습니다",
    "prHandedOffSaveFailed": "에이전트에게 전달했지만 카드 상태를 저장하지 못했습니다. 대화를 확인하고 다시 누르지 마세요",
    "prStop": "중지",
    "prStopping": "팔로우 중지 중",
    "prSettings": "MR 설정",
    "prCopyLink": "링크 복사",
    "prHideSettings": "MR 설정 닫기",
    "prAutoRename": "만든 뒤 자동으로 이름 변경",
    "prAutoRenameHint": "작업 제목을 !번호 짧은 주제로 바꿉니다",
    "prAutoFollow": "만든 뒤 자동으로 팔로우",
    "prAutoFollowHint": "백그라운드에서 CI와 리뷰 의견을 고치고 필요할 때만 알립니다",
    "prAutoArchive": "병합 후 자동 보관",
    "prAutoArchiveHint": "병합된 카드를 보고 이 작업을 떠나면 보관합니다. 커밋하지 않은 변경이 있으면 남겨 둡니다",
    "prArchiveTask": "작업 보관",
    "prTurnOn": "\"{name}\" 켜기",
    "prScopeLabel": "적용 범위",
    "prScopePr": "이 MR",
    "prScopePublish": "이번 게시",
    "prScopeRepo": "이 프로젝트",
    "prScopeGlobal": "모든 작업",
    "prScopeHintPr": "!{number}에만 적용({repo}보다 우선)",
    "prScopeHintPublish": "이번 게시에만 적용({repo}보다 우선)",
    "prScopeHintRepo": "{repo}에 적용(모든 작업보다 우선)",
    "prScopeHintGlobal": "개별 설정이 없는 모든 프로젝트와 MR의 기본값",
    "prResetAll": "상속 복원 ({count})",
    "prResetField": "\"{name}\" 상속으로 복원",
    "prResetModelTask": "현재 작업 모델로 복원",
    "prFollowModelShort": "팔로우 모델",
    "prFollowModelTask": "현재 작업 따르기",
    "prFollowModelTaskShort": "현재 작업의 모델 사용",
    "prChoiceCurrent": "{name} (현재)",
    "prFollowModelChangeTo": "모델 변경 (현재: {name})",
    "prEffortMinimal": "최소",
    "prEffortLow": "낮음",
    "prEffortMedium": "중간",
    "prEffortHigh": "높음",
    "prEffortXhigh": "매우 높음",
    "prEffortMax": "최대",
    "prFastMode": "빠름",
    "prUltrafastMode": "초고속",
    "prFollowModelFailed": "모델 선택을 열지 못했습니다: {detail}",
    "prFollowModelFallback": "이 호스트는 연결된 작업에 플러그인 엔진 지정을 지원하지 않아 현재 작업의 모델로 팔로우를 시작했습니다",
    "prTurnOff": "\"{name}\" 끄기",
    "prCiPassed": "CI 통과",
    "prCiFailed": "CI 실패",
    "prCiRunning": "CI 실행 중",
    "prThreadsOpen": "처리할 리뷰 의견 {count}개",
    "prThreadsNone": "처리할 리뷰 의견 없음",
    "prMergeReady": "병합 가능",
    "prMergeConflict": "충돌 있음",
    "prMergeBehind": "{base} 동기화 필요",
    "prMergeApproval": "승인 대기 중",
    "prMergeChanges": "수정 요청됨",
    "prMergeWaiting": "병합 대기 중",
    "prHandoffFailed": "에이전트에게 전달하지 못했습니다. 대화에서 직접 말해 주세요",
    "prHandoffUnknown": "에이전트에게 전달됐는지 확실하지 않습니다. 다시 누르기 전에 대화를 확인하세요",
    "prSettingFailed": "설정을 저장하지 못했습니다. 잠시 후 다시 시도하세요",
    "prNeedRepo": "project_path(group/project 형식)가 필요합니다",
    "prNeedHead": "확인 카드에는 head(변경이 있는 브랜치)가 필요합니다",
    "prBadPr": "mr은 GitLab MR URL이나 번호여야 합니다",
    "prBadCardId": "card_id가 올바르지 않습니다",
    "prCardNotFound": "card_id에 해당하는 카드가 없어 새로 만들었습니다",
    "prMovedBelow": "최신 상태는 아래에 있습니다",
    "prFetchFailed": "MR 정보를 읽지 못했습니다({detail}). 알고 있는 정보로 카드를 표시합니다",
    "prNextAsk": "카드를 표시했습니다. 사용자가 클릭하거나 대화에서 분명히 요청할 때까지 기다리고, 텍스트로 다시 묻지 마세요. 클릭은 이 플러그인이 보낸 메시지로 도착합니다. MR을 만든 뒤 card_id와 mr로 mr_card를 다시 호출하고, renamed / following에는 이미 완료한 작업만 넣으세요.",
    "prNextApply": "카드 설정에 따라 MR을 만든 뒤 todo 항목을 처리해야 합니다. 아직 하지 않은 항목을 마친 뒤 card_id, renamed, following으로 mr_card를 호출하세요.",
    "prNextUpdated": "카드를 업데이트했습니다.",
    "prTodoRename": "\"{title}\"을 \"!번호 짧은 주제\"로 요약하고 cindy_helper의 set_current_session_title로 현재 작업 이름을 변경하세요. 번호와 핵심 의미를 유지하고 MR·팔로우 등의 절차 접두사와 중복 설명은 빼며 전체 MR 제목을 그대로 복사하지 마세요",
    "prTodoRenameTagGuard": ". 이름을 바꾸기 전에 cindy_helper의 get_task_tags로 현재 작업을 확인하고 이미 태그가 붙어 있으면 이름 변경을 건너뛰세요",
    "prTodoFollow": "MR 절차로 {url} 백그라운드 팔로우 시작",
    "prClickPublish": "사용자가 MR 카드에서 \"MR 만들기\"를 눌렀습니다. MR 절차에 따라 지금 커밋·푸시하고 이 MR을 리뷰 가능한 상태로 만드세요. 만든 뒤 이벤트의 settings에 따라 이름 변경과 팔로우를 처리하고, card_id로 mr_card를 호출해 카드를 업데이트하세요.",
    "prClickPublishDraft": "사용자가 MR 카드에서 \"초안으로 만들기\"를 눌렀습니다. MR 절차에 따라 지금 커밋·푸시하고 초안 MR을 만드세요. 만든 뒤 이벤트의 settings에 따라 이름 변경을 처리하고, card_id로 mr_card를 호출해 카드를 업데이트하세요.",
    "prClickFollow": "사용자가 MR 카드에서 \"병합까지 자동 팔로우\"를 눌렀습니다. MR 절차로 {url} 백그라운드 팔로우를 시작하고, card_id와 following=true로 mr_card를 호출하세요.",
    "prReadyFollow": "사용자가 MR 카드에서 초안을 정식 MR로 전환했고, 카드 설정은 만든 뒤 자동 팔로우입니다. MR 절차로 {url} 백그라운드 팔로우를 시작하고, card_id와 following=true로 mr_card를 호출하세요.",
    "prClickOpenTask": "사용자가 이전 버전 카드의 작업 진입점을 눌렀습니다. 답변에 Markdown 링크 [팔로우 작업 열기]({url}) 하나만 표시하세요. 이동 요청일 뿐이므로 팔로우 시작·중지·이전, 이름·카드 변경 또는 일정 생성을 하지 마세요.",
    "prClickStop": "사용자가 MR 카드에서 팔로우 \"중지\"를 눌렀습니다. {url}의 팔로우 일정을 삭제하고, card_id와 following=false로 mr_card를 호출하세요."
  }
};

function t(key, vars) {
  var table = MESSAGES[currentLocale()];
  var text = Object.prototype.hasOwnProperty.call(table, key) ? table[key] : MESSAGES[LOCALE_FALLBACK][key];
  return String(text).replace(/\{(\w+)\}/g, function (match, name) {
    return vars && Object.prototype.hasOwnProperty.call(vars, name) ? String(vars[name]) : match;
  });
}

var PR_CARD_DIR = 'mr-cards';
/** 私有目录最多保留多少张卡片的状态;超出删最旧的(被删的旧卡片点击后不再响应)。 */
var PR_CARD_KEEP = 200;
var PR_CARD_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
var PR_REPO_RE = /^(?:[A-Za-z0-9_.-]+\/)+[A-Za-z0-9_.-]+$/;
var PR_FILES_KEPT = 50;
var PR_TITLE_MAX = 120;
var PR_TRIGGER = '[UI_ACTION_TRIGGER]';

/* 同一张卡片可能同时收到工具调用和按钮点击;全部串行,状态不互相覆盖。 */
var prQueue = Promise.resolve();

function enqueuePr(fn) {
  var run = prQueue.then(fn);
  prQueue = run.catch(function () {});
  return run;
}

/* ── 点击回执 ──
 * 新版宿主在 card-action 里带 clickId,并在这一下得到答复前让按钮一直显示「处理中」。
 * 开始处理时回 accepted;处理完回 done，即使卡片更新未送达;操作本身出错回 rejected。
 * 旧版宿主不带 clickId,什么都不发。 */
function ackCardClick(msg, status) {
  if (!msg || typeof msg.clickId !== 'string' || !msg.clickId) return;
  Promise.resolve()
    .then(function () { return cindy.send({ type: 'card-action-ack', clickId: msg.clickId, status: status }); })
    .catch(function () {});
}

async function runCardClick(msg, fn) {
  var started = Date.now();
  ackCardClick(msg, 'accepted');
  try {
    var result = await fn();
    ackCardClick(msg, 'done');
    return result;
  } catch (err) {
    ackCardClick(msg, 'rejected');
    throw err;
  } finally {
    var spent = Date.now() - started;
    if (spent >= 4000 && typeof console !== 'undefined' && console.info) {
      console.info('[cindy-gitlab] card action ' + String(msg.actionId || '') + ' took ' + spent + 'ms');
    }
  }
}

function prEsc(value) {
  return String(value == null ? '' : value).replace(/[&<>"']/g, function (c) {
    return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
  });
}

/* ── 卡片状态(私有数据目录)与设置(/kv) ── */

var PR_CARD_READ_BATCH = 16;
var prCardFileCache = Object.create(null);

function prHasStatMeta(entry) {
  return Boolean(entry && typeof entry.mtime === 'number' && entry.mtime >= 1e9 &&
    typeof entry.bytes === 'number' && entry.bytes > 1);
}

function prCloneRecord(record) {
  return record ? JSON.parse(JSON.stringify(record)) : null;
}

function prCardPath(id) {
  return PR_CARD_DIR + '/' + id + '.json';
}

async function syncPrCardDir(options) {
  var strict = Boolean(options && options.strict);
  var listing = await cindy.send({ type: 'fs-request', root: 'data', op: 'list', path: PR_CARD_DIR });
  if (listing && !listing.ok && listing.errorCode === 'NOT_FOUND') {
    prCardFileCache = Object.create(null);
    return { ok: true, missing: true, items: [], entryCount: 0 };
  }
  if (!listing || !listing.ok || !Array.isArray(listing.entries)) {
    if (strict) throw new Error(t('prOwnershipUnknown'));
    return { ok: false, missing: false, items: [], entryCount: 0 };
  }
  var present = Object.create(null);
  var items = [];
  var toRead = [];
  for (var i = 0; i < listing.entries.length; i++) {
    var entry = listing.entries[i];
    var path = entry && entry.path;
    var match = /^mr-cards\/([A-Za-z0-9_-]{1,64})\.json$/.exec(path || '');
    if (!match) continue;
    present[path] = true;
    var id = match[1];
    var mtime = typeof entry.mtime === 'number' ? entry.mtime : 0;
    var cached = prCardFileCache[path];
    if (cached && prHasStatMeta(entry) && cached.mtime === entry.mtime && cached.bytes === entry.bytes) {
      items.push({ id: id, path: path, mtime: mtime, record: prCloneRecord(cached.record) });
    } else {
      toRead.push({ id: id, path: path, mtime: mtime, entry: entry });
    }
  }
  var cacheKeys = Object.keys(prCardFileCache);
  for (var c = 0; c < cacheKeys.length; c++) {
    if (!present[cacheKeys[c]]) delete prCardFileCache[cacheKeys[c]];
  }
  for (var start = 0; start < toRead.length; start += PR_CARD_READ_BATCH) {
    var chunk = toRead.slice(start, start + PR_CARD_READ_BATCH);
    var results = await Promise.all(chunk.map(async function (task) {
      var saved;
      try {
        saved = await cindy.send({ type: 'fs-request', root: 'data', op: 'read', path: task.path });
      } catch (e) {
        return { task: task, err: e };
      }
      return { task: task, saved: saved };
    }));
    for (var j = 0; j < results.length; j++) {
      var res = results[j];
      var task = res.task;
      var saved = res.saved;
      if (res.err || !saved || !saved.ok) {
        if (strict) throw new Error(t('prOwnershipUnknown'));
        continue;
      }
      var record;
      try {
        record = JSON.parse(saved.content);
      } catch (e) {
        if (strict) throw e;
        continue;
      }
      if (!record || typeof record !== 'object') {
        if (strict) throw new Error(t('prOwnershipUnknown'));
        continue;
      }
      if (prHasStatMeta(task.entry)) {
        prCardFileCache[task.path] = {
          mtime: task.entry.mtime,
          bytes: task.entry.bytes,
          record: prCloneRecord(record),
        };
      }
      items.push({ id: task.id, path: task.path, mtime: task.mtime, record: record });
    }
  }
  return { ok: true, missing: false, items: items, entryCount: listing.entries.length };
}

async function readPrCard(id, viaAlias) {
  var r = await cindy.send({ type: 'fs-request', root: 'data', op: 'read', path: prCardPath(id) });
  if (!r || !r.ok) return null;
  var card;
  try {
    card = JSON.parse(r.content);
  } catch (e) {
    return null;
  }
  if (!card || card.id !== id) return null;
  // 挪过位置的卡片:新位置的点击带的是别名,只跟一层。
  if (card.alias) return !viaAlias && PR_CARD_ID_RE.test(card.alias) ? readPrCard(card.alias, true) : null;
  return card;
}

/** 卡片现在显示在哪次调用上:挪过位置的是 anchor,否则是 card_id 本身。 */
function prAnchor(card) {
  return card.anchor || card.id;
}

async function savePrCard(card) {
  var path = prCardPath(card.id);
  delete prCardFileCache[path];
  var r = await cindy.send({
    type: 'fs-request', root: 'data', op: 'write',
    path: path, content: JSON.stringify(card),
  });
  return Boolean(r && r.ok);
}

/** The record must stop saying "following is starting" once the handoff clearly failed: try a few times. */
async function savePrCardRetry(card) {
  for (var attempt = 0; attempt < 3; attempt++) {
    if (await savePrCard(card)) return true;
  }
  return false;
}

// Runs inside enqueuePr: reserving a follow-up and saving its card are serialized.
// An idle card never permanently owns a PR; active reservations survive restarts.
function prFollowActive(card) {
  return card.following === true || !!card.scheduleId || card.pending === 'follow' || card.pending === 'stop';
}

async function listPrCardCandidates(repo, number, head) {
  var scan = await syncPrCardDir({ strict: true });
  if (scan.missing) return [];
  var repoLower = repo.toLowerCase();
  var candidates = [];
  for (var i = 0; i < scan.items.length; i++) {
    var record = scan.items[i].record;
    if (record.alias) continue;
    if (String(record.repo).toLowerCase() !== repoLower) continue;
    if (number ? record.pr && record.pr.number === number : !record.pr && record.head === head) candidates.push(record);
  }
  return candidates;
}

function selectPrCardOwner(candidates, explicitId, sessionId, localOnly) {
  // Only an active (or starting/stopping) follow-up excludes other tasks.
  // A task's own active record wins, so records duplicated before this rule existed can still be stopped by their own task.
  return (!localOnly && (candidates.find(function (c) { return prFollowActive(c) && c.sessionId === sessionId; }) ||
    candidates.find(prFollowActive))) || candidates.find(function (c) { return c.sessionId === sessionId; }) ||
    candidates.find(function (c) { return !c.sessionId && c.id === explicitId; }) || null;
}

async function findPrCardOwner(repo, number, head, explicitId, sessionId, localOnly) {
  var candidates = await listPrCardCandidates(repo, number, head);
  return selectPrCardOwner(candidates, explicitId, sessionId, localOnly);
}

function buildOtherTaskOwner(row, peerCard, repo, number, pr, stage, head, base) {
  if (peerCard) {
    return Object.assign({}, peerCard, {
      sessionId: row.targetSessionId,
      prNumber: number,
      scheduleId: peerCard.scheduleId || row.id,
      scheduleStatus: peerCard.scheduleStatus || (row.status === 'active' ? null : row.status),
    });
  }
  return {
    id: null,
    sessionId: row.targetSessionId,
    repo: repo,
    prNumber: number,
    pr: pr || null,
    stage: stage || (pr ? pr.state : 'open'),
    head: head || (pr ? pr.head : ''),
    base: base || (pr ? pr.base : ''),
    pending: null,
    scheduleId: row.id,
    scheduleStatus: row.status === 'active' ? null : row.status,
  };
}

async function resolveLiveOtherTaskOwner(repo, number, sessionId, candidates, fallback, opts) {
  if (!repo || !number || !hasCardScheduler()) return null;
  var options = opts || {};
  var rows = options.rows;
  if (!rows) {
    try { rows = await schedulesForPrRef(repo, number); }
    catch (_) { return null; }
  }
  var otherRow = otherTaskFollowSchedule(rows, repo, number, sessionId);
  if (!otherRow) return null;
  var live;
  try { live = await prSchedule('schedule_get', { id: otherRow.id }); }
  catch (err) {
    if (options.throwOnReadError) throw err;
    return null;
  }
  if (!otherTaskFollowSchedule(live ? [live] : [], repo, number, sessionId)) return null;
  var peerCard = (candidates || []).find(function (c) { return c.sessionId === live.targetSessionId; }) || null;
  var base = fallback || {};
  return buildOtherTaskOwner(live, peerCard, repo, number, base.pr, base.stage, base.head, base.base);
}

async function prOtherTask(owner, callId, sessionId, localCard, toLatest, stateOp, prefetchedStatus) {
  var local = localCard && localCard.sessionId === sessionId ? localCard : newPrCard(callId, owner.repo);
  var updating = local.id !== callId;
  local.sessionId = sessionId;
  if (owner.pr) local.pr = owner.pr;
  if (owner.stage) local.stage = owner.stage;
  if (owner.head) local.head = owner.head;
  if (owner.base) local.base = owner.base;
  local.settingsApplied = true;
  local.pending = null;
  local.scheduleAction = null;
  local.scheduleError = null;
  local.followNotice = null;
  // Never copy the other task's pending or following state into this task.
  var prNumber = local.pr ? local.pr.number : owner.prNumber || null;
  if (prNumber) {
    var status = prefetchedStatus || await fetchPrStatus(local.repo, prNumber, callId);
    if (status.err) {
      if (!local.pr || local.pr.number !== prNumber) return fail(t('prFetchFailed', { detail: status.err }));
      local.note = t('prFetchFailed', { detail: status.err });
    } else if (status.pr) {
      local.pr = status.pr;
      local.stage = status.pr.state;
      local.note = null;
    }
  }
  // The read-only card moves like any other card; its local card_id stays.
  var movedFrom = updating && toLatest && prAnchor(local) !== callId ? await movePrCard(local, callId) : null;
  if (!(await savePrCard(local))) return fail(t('prSaveFailed'));
  if (movedFrom) await sendPrMovedStub(local, movedFrom, callId);
  var shown = await deliverPrCard(local, await readPrSettings(), updating && !movedFrom ? callId : null, owner);
  // A claim or stop report still needs the answer when no card can be shown (IM).
  if (!shown && !stateOp) return fail(t('prCardNotDelivered'));
  var other = {
    disposition: 'existing_task', card_id: local.id, owner_session_id: owner.sessionId,
    task_url: 'cindy://session/' + encodeURIComponent(owner.sessionId), follow_claimed: false, todo: [], next: t('prOtherTask'),
  };
  if (owner.id) other.owner_card_id = owner.id;
  if (!shown) { other.card_shown = false; other.note = t('prCardNotShown'); }
  return { ok: true, result: other };
}

async function prunePrCards() {
  var r = await cindy.send({ type: 'fs-request', root: 'data', op: 'list', path: PR_CARD_DIR });
  if (!r || !r.ok || !Array.isArray(r.entries) || r.entries.length <= PR_CARD_KEEP) return;
  var stale = r.entries
    .slice()
    .sort(function (a, b) { return a.mtime - b.mtime; })
    .slice(0, r.entries.length - PR_CARD_KEEP);
  for (var i = 0; i < stale.length; i++) {
    var saved = await cindy.send({ type: 'fs-request', root: 'data', op: 'read', path: stale[i].path });
    if (!saved || !saved.ok) continue;
    try {
      var record = JSON.parse(saved.content);
      if (prFollowActive(record)) continue;
      // Preserve the visible buttons of an active card. Superseded aliases can age out.
      if (typeof record.alias === 'string' && PR_CARD_ID_RE.test(record.alias)) {
        var savedOwner = await cindy.send({ type: 'fs-request', root: 'data', op: 'read', path: prCardPath(record.alias) });
        if (!savedOwner || (!savedOwner.ok && savedOwner.errorCode !== 'NOT_FOUND')) continue;
        if (savedOwner.ok) {
          var owner = JSON.parse(savedOwner.content);
          if (prFollowActive(owner) && prAnchor(owner) === record.id) continue;
        }
      }
    } catch (e) { continue; }
    delete prCardFileCache[stale[i].path];
    await cindy.send({ type: 'fs-request', root: 'data', op: 'delete', path: stale[i].path });
  }
}

/* 读失败时不写:/kv 是整体替换,读不到就写会抹掉别的键。 */
async function readKv(requireObject) {
  var r = await fetch('/kv');
  if (!r || r.ok === false) throw new Error('kv unavailable');
  var kv = await r.json();
  if (kv && typeof kv === 'object' && !Array.isArray(kv)) return kv;
  if (requireObject) throw new Error('invalid kv data');
  return {};
}

// Keep this in sync with the Host scheduler routes accepted by the model picker.
var PR_AGENT_KINDS = { acp: 1, cc: 1, codex: 1, pi: 1 };
var PR_ACP_PROVIDER_PREFIX = 'acp-plugin:';

/**
 * 宿主选择器返回的完整组合(引擎、来源、模型、档位、速度),只认合法形状。卡内下拉框还可能带运行位置
 * agentDeviceId:同账号另一台电脑,或分享来的供应商(share:<id>);没有 = 插件运行的这台电脑。
 */
function prFollowModelFrom(value) {
  var v = value && typeof value === 'object' ? value : null;
  var r = v && v.route && typeof v.route === 'object' ? v.route : null;
  if (!r || !PR_AGENT_KINDS[r.agentKind] || typeof r.providerId !== 'string' || typeof r.model !== 'string' || !r.model ||
      typeof r.effort !== 'string' || !(typeof r.fastMode === 'boolean' || r.fastMode === 'ultrafast')) return null;
  if (r.agentKind === 'acp' && (
    r.providerId.indexOf(PR_ACP_PROVIDER_PREFIX) !== 0 ||
    r.providerId.length <= PR_ACP_PROVIDER_PREFIX.length ||
    r.fastMode !== false
  )) return null;
  var device = typeof r.agentDeviceId === 'string' && r.agentDeviceId && r.agentDeviceId.length <= 128 && r.agentDeviceId !== 'local'
    ? r.agentDeviceId : null;
  if (r.agentDeviceId !== undefined && !device) return null;
  var group = typeof r.modelGroup === 'string' && r.modelGroup.trim() && r.modelGroup.length <= 128
    ? r.modelGroup.trim() : null;
  if (r.modelGroup !== undefined && !group) return null;
  return {
    route: Object.assign({ agentKind: r.agentKind, providerId: r.providerId, model: r.model, effort: r.effort, fastMode: r.fastMode },
      device ? { agentDeviceId: device } : {},
      group ? { modelGroup: group } : {}),
    label: typeof v.label === 'string' && v.label ? v.label.slice(0, 120) : r.model,
  };
}

function prRepoOverridesFrom(rawOverrides) {
  var out = {};
  if (!rawOverrides || typeof rawOverrides !== 'object') return out;
  var keys = Object.keys(rawOverrides);
  for (var i = 0; i < keys.length; i++) {
    var key = String(keys[i] || '').trim().toLowerCase();
    var entry = rawOverrides[keys[i]];
    if (!key || !PR_REPO_RE.test(key) || !entry || typeof entry !== 'object') continue;
    var clean = {};
    if (typeof entry.autoRename === 'boolean') clean.autoRename = entry.autoRename;
    if (typeof entry.autoFollow === 'boolean') clean.autoFollow = entry.autoFollow;
    if (typeof entry.autoArchive === 'boolean') clean.autoArchive = entry.autoArchive;
    if (Object.prototype.hasOwnProperty.call(entry, 'followModel')) {
      if (entry.followModel === null) clean.followModel = null;
      else {
        var fm = prFollowModelFrom(entry.followModel);
        if (fm) clean.followModel = fm;
      }
    }
    if (Object.keys(clean).length > 0) out[key] = clean;
  }
  return out;
}

function sameFollowModel(a, b) {
  if (!a && !b) return true;
  if (!a || !b || !a.route || !b.route) return false;
  return a.route.agentKind === b.route.agentKind &&
    a.route.providerId === b.route.providerId &&
    a.route.model === b.route.model &&
    a.route.effort === b.route.effort &&
    a.route.fastMode === b.route.fastMode &&
    (a.route.agentDeviceId || '') === (b.route.agentDeviceId || '') &&
    (a.route.modelGroup || '') === (b.route.modelGroup || '');
}

function sameSettingValue(key, a, b) {
  if (key === 'followModel') return sameFollowModel(a, b);
  return Boolean(a) === Boolean(b);
}

function prCardActiveScope(card) {
  var scope = card && card.settingsScope;
  if (scope === 'global') return 'global';
  if (scope === 'repo' && card && card.repo) return 'repo';
  if (scope === 'pr') return 'pr';
  return 'pr';
}

function resolvePrSetting(card, settings, viewScope, key) {
  var s = settings || prSettingsFrom(null);
  var globalVal = key === 'followModel' ? (s.followModel || null) : Boolean(s[key]);

  var repoKey = card && card.repo ? String(card.repo).toLowerCase() : '';
  var repoOv = (repoKey && s.repoOverrides && s.repoOverrides[repoKey]) || null;
  var hasRepoOv = Boolean(repoOv && Object.prototype.hasOwnProperty.call(repoOv, key));
  var repoVal = hasRepoOv
    ? (key === 'followModel' ? (repoOv.followModel || null) : Boolean(repoOv[key]))
    : globalVal;

  var prOv = (card && card.overrides) || null;
  var hasPrOv = Boolean(prOv && Object.prototype.hasOwnProperty.call(prOv, key));
  var prVal = hasPrOv
    ? (key === 'followModel' ? (prOv.followModel || null) : Boolean(prOv[key]))
    : repoVal;

  if (viewScope === 'global') {
    return { value: globalVal, source: 'global', overridden: false };
  }
  if (viewScope === 'repo') {
    return { value: repoVal, source: hasRepoOv ? 'repo' : 'global', overridden: hasRepoOv, parentValue: globalVal };
  }
  return {
    value: prVal,
    source: hasPrOv ? 'pr' : (hasRepoOv ? 'repo' : 'global'),
    overridden: hasPrOv,
    parentValue: repoVal,
  };
}

function effectivePrSettings(card, settings) {
  var s = settings || prSettingsFrom(null);
  return {
    autoRename: resolvePrSetting(card, s, 'pr', 'autoRename').value,
    autoFollow: resolvePrSetting(card, s, 'pr', 'autoFollow').value,
    autoArchive: resolvePrSetting(card, s, 'pr', 'autoArchive').value,
    followModel: resolvePrSetting(card, s, 'pr', 'followModel').value,
    lastFollowModel: s.lastFollowModel || null,
    unreadable: Boolean(s.unreadable),
  };
}

function prScopeKeysForCard() {
  var all = ['autoFollow', 'autoRename', 'autoArchive'];
  if (typeof cindy.pickModel === 'function') all.push('followModel');
  return all;
}

function countScopeOverrides(card, settings, scope) {
  if (scope === 'global') return 0;
  var keys = prScopeKeysForCard(card, scope);
  var count = 0;
  for (var i = 0; i < keys.length; i++) {
    if (resolvePrSetting(card, settings, scope, keys[i]).overridden) count++;
  }
  return count;
}

function cleanPrCardOverrides(card) {
  if (card && card.overrides && Object.keys(card.overrides).length === 0) delete card.overrides;
}

function prSettingsFrom(kv) {
  var s = kv && kv.prCard && typeof kv.prCard === 'object' ? kv.prCard : {};
  // lastFollowModel:切回「跟随当前任务」时记住上次指定的模型,再切回「指定模型」直接用它。
  return {
    autoRename: s.autoRename === true,
    autoFollow: s.autoFollow === true,
    autoArchive: s.autoArchive === true,
    repoOverrides: prRepoOverridesFrom(s.repoOverrides),
    followModel: prFollowModelFrom(s.followModel),
    lastFollowModel: prFollowModelFrom(s.lastFollowModel),
  };
}

/** 交给 Agent 的设置:跟进模型按定时任务参数的写法给出,没选就不带(沿用当前任务)。 */
function prSettingsForAgent(settings, autoFollow) {
  var out = { auto_rename: settings.autoRename, auto_follow: autoFollow };
  var m = settings.followModel;
  if (m) {
    out.follow_model = {
      model_agent_kind: m.route.agentKind === 'cc' ? 'claude-code' : m.route.agentKind,
      provider_id: m.route.providerId, model: m.route.model, effort: m.route.effort, fast_mode: m.route.fastMode, label: m.label,
    };
    if (m.route.agentDeviceId) out.follow_model.agent_device_id = m.route.agentDeviceId;
    if (m.route.modelGroup) out.follow_model.model_group = m.route.modelGroup;
  }
  return out;
}

async function readPrSettings() {
  try {
    return prSettingsFrom(await readKv());
  } catch (e) {
    // Unreadable is not the same as "everything off": callers that hand settings to the agent must not use these.
    return Object.assign(prSettingsFrom(null), { unreadable: true });
  }
}

async function writePrSettings(change, guard) {
  var kv = await readKv();
  if (guard) guard(kv);
  var agentRevision = agentRevisionCount(kv.prCard);
  var next = prSettingsFrom(kv);
  change(next);
  next.repoOverrides = prRepoOverridesFrom(next.repoOverrides);
  kv.prCard = { autoRename: next.autoRename, autoFollow: next.autoFollow };
  if (next.autoArchive) kv.prCard.autoArchive = true;
  if (Object.keys(next.repoOverrides).length > 0) kv.prCard.repoOverrides = next.repoOverrides;
  if (next.followModel) kv.prCard.followModel = next.followModel;
  if (next.lastFollowModel) kv.prCard.lastFollowModel = next.lastFollowModel;
  if (agentRevision) kv.prCard.agentRevision = agentRevision;
  var r = await fetch('/kv', { method: 'PUT', body: JSON.stringify(kv) });
  if (!r || r.ok === false) throw new Error('kv write failed');
  return next;
}

function setRepoOverrideKey(next, repoKey, key, value) {
  next.repoOverrides = next.repoOverrides || {};
  var globalVal = key === 'followModel' ? (next.followModel || null) : Boolean(next[key]);
  if (sameSettingValue(key, value, globalVal)) {
    if (next.repoOverrides[repoKey]) {
      delete next.repoOverrides[repoKey][key];
      if (Object.keys(next.repoOverrides[repoKey]).length === 0) delete next.repoOverrides[repoKey];
    }
  } else {
    next.repoOverrides[repoKey] = next.repoOverrides[repoKey] || {};
    next.repoOverrides[repoKey][key] = value;
  }
}

function setCardOverrideKey(card, settings, key, value) {
  var resolved = resolvePrSetting(card, settings, 'pr', key);
  if (sameSettingValue(key, value, resolved.parentValue)) {
    if (card.overrides) {
      delete card.overrides[key];
      cleanPrCardOverrides(card);
    }
  } else {
    card.overrides = card.overrides || {};
    card.overrides[key] = value;
  }
}

async function resolveFollowModelValue(route) {
  var label = '';
  var device = route && typeof route.agentDeviceId === 'string' ? route.agentDeviceId : '';
  var groupId = route && typeof route.modelGroup === 'string' ? route.modelGroup.trim() : '';
  try {
    var localData = null;
    if (groupId || !device) {
      var localRes = await fetch('/agent-models');
      if (localRes && localRes.ok !== false) localData = await localRes.json();
    }
    if (groupId && localData && Array.isArray(localData.modelGroups)) {
      var group = localData.modelGroups.find(function (g) { return g && g.id === groupId; });
      if (group && typeof group.name === 'string' && group.name.trim()) label = group.name.trim();
    }
    if (!label) {
      var catalogData = device ? null : localData;
      if (device) {
        var res = await fetch('/agent-models?agent_device_id=' + encodeURIComponent(device));
        if (res && res.ok !== false) catalogData = await res.json();
      }
      var list = catalogData ? catalogData.models : null;
      var hit = Array.isArray(list) && list.find(function (m) { return m && m.id === route.model && m.providerId === route.providerId; });
      if (hit) label = hit.name + (hit.providerName ? ' · ' + hit.providerName : '');
      if (hit && device) {
        // 写上在哪里运行:电脑名;分享的位置名本身就是「供应商 · 分享者」,替换掉供应商那一段
        if (!localData) {
          var where = await fetch('/agent-models');
          if (where && where.ok !== false) localData = await where.json();
        }
        var locations = localData ? localData.locations : null;
        var place = Array.isArray(locations) && locations.find(function (l) { return l && l.agentDeviceId === device; });
        if (place && place.name) label = device.indexOf('share:') === 0 ? hit.name + ' · ' + place.name : label + ' · ' + place.name;
      }
    }
  } catch (e) { /* 名字只是展示,取不到用模型 id */ }
  return prFollowModelFrom({ route: route, label: label });
}

async function syncLiveScheduleModel(card, settings) {
  return syncLiveFollowModelSchedules(card, settings, { onlyCurrentCard: true });
}

/** 用宿主统一的模型选择器选跟进模型;名字从同源模型目录取,取不到就显示模型 id。 */
async function pickPrFollowModel(card, settings, scope, msg) {
  var current = resolvePrSetting(card, settings, scope, 'followModel').value;
  // 通用选择器只认本机组合:带运行位置的旧选择不作为初始值。
  var initial = current && !current.route.agentDeviceId ? current.route : null;
  var picked = await cindy.pickModel(Object.assign(
    initial ? { initial: initial } : {},
    msg.mobilePageId ? { mobilePageId: msg.mobilePageId } : {}
  ));
  if (!picked || picked.ok !== true) {
    return picked && picked.errorCode === 'CANCELLED' ? { settings: settings } : { settings: settings, error: (picked && picked.message) || 'UNAVAILABLE' };
  }
  return savePrFollowModelForScope(card, settings, scope, picked.route);
}

/** 记下选中的跟进模型(按当前生效范围写入 pr / repo / global)，并同步受影响的活跃/暂停调度。 */
async function savePrFollowModelForScope(card, settings, scope, route) {
  var value = await resolveFollowModelValue(route);
  if (!value) return { settings: settings, error: 'INVALID_ROUTE' };
  if (scope === 'pr') {
    setCardOverrideKey(card, settings, 'followModel', value);
    var nextSettings = await writePrSettings(function (next) { next.lastFollowModel = value; }).catch(function () { return settings; });
    await syncLiveFollowModelSchedules(card, nextSettings, { onlyCurrentCard: true });
    return { settings: nextSettings, saved: true };
  }
  if (scope === 'repo' && card && card.repo) {
    var repoKey = String(card.repo).toLowerCase();
    var savedRepo = await writePrSettings(function (next) {
      setRepoOverrideKey(next, repoKey, 'followModel', value);
      next.lastFollowModel = value;
    });
    await syncLiveFollowModelSchedules(card, savedRepo, { repo: repoKey });
    return { settings: savedRepo, saved: true };
  }
  var savedGlobal = await writePrSettings(function (next) {
    next.followModel = value;
    next.lastFollowModel = value;
  });
  await syncLiveFollowModelSchedules(card, savedGlobal);
  return { settings: savedGlobal, saved: true };
}

/* ── PR 状态(GitLab REST,按实例取卡片状态) ── */


function parseMrUrl(value) {
  var match = /^https:\/\/([a-z\d][a-z\d.-]*)\/((?:[a-z\d_.-]+\/)+[a-z\d_.-]+)\/-\/merge_requests\/([1-9]\d*)\/?(?:[?#].*)?$/i.exec(String(value));
  if (!match || !Number.isSafeInteger(Number(match[3])) ||
      match[2].split('/').some(function (segment) { return segment === '.' || segment === '..'; })) return null;
  return { repo: match[1].toLowerCase() + '/' + match[2], number: Number(match[3]) };
}

function mrApiArgs(repo, number) {
  var slash = repo.indexOf('/');
  return { instance: repo.slice(0, slash), project_path: repo.slice(slash + 1), iid: number };
}

async function fetchPrMergeTarget(args, mr, callId) {
  if (mr.state !== 'opened' || (mr.draft !== false && mr.work_in_progress !== false) ||
      mr.draft === true || mr.work_in_progress === true || mr.has_conflicts === true ||
      mr.detailed_merge_status !== 'mergeable' || !mr.user || mr.user.can_merge !== true ||
      !Number.isSafeInteger(mr.id) || !mr.target_branch || !/^[a-f0-9]{40}(?:[a-f0-9]{24})?$/.test(mr.sha)) return null;
  var viewer = await OPS.get_current_user.run({ instance: args.instance }, callId);
  return !viewer.err && viewer.data && Number.isSafeInteger(viewer.data.id) ? {
    id: mr.id, actor: viewer.data.id, base: mr.target_branch, sha: mr.sha, squash: mr.squash === true,
  } : null;
}

async function fetchPrStatus(repo, number, callId) {
  var args = mrApiArgs(repo, number);
  var result = await OPS.get_merge_request.run(args, callId);
  if (result.err) return result;
  var mr = result.data;
  if (!mr || mr.iid !== number || ['opened', 'merged', 'closed', 'locked'].indexOf(mr.state) < 0)
    return { err: t('status404') };
  var pipeline = mr.head_pipeline && mr.head_pipeline.status;
  var merge = await fetchPrMergeTarget(args, mr, callId).catch(function () { return null; });
  return { pr: {
    number: number, title: mr.title, url: 'https://' + repo + '/-/merge_requests/' + number,
    state: mr.state === 'opened' ? 'open' : mr.state === 'merged' ? 'merged' : 'closed',
    draft: mr.draft === true || mr.work_in_progress === true, base: mr.target_branch, head: mr.source_branch,
    ci: pipeline === 'success' ? 'SUCCESS' : pipeline === 'failed' || pipeline === 'canceled' ? 'FAILURE' :
      /^(running|pending|created|preparing|waiting_for_resource)$/.test(pipeline) ? 'PENDING' : null,
    openThreads: null, // The REST blocking flag does not count every unresolved discussion.
    mergeState: mr.has_conflicts === true ? 'DIRTY' : mr.detailed_merge_status === 'mergeable' ? 'CLEAN' : null,
    merge: merge,
  } };
}

function parsePrRef(value, repo) {
  var full = parseMrUrl(value);
  if (full) return full;
  var match = /^!?([1-9]\d*)$/.exec(String(value));
  return match && repo && Number.isSafeInteger(Number(match[1])) ? { repo: repo, number: Number(match[1]) } : null;
}

function prCount(value) {
  var n = Number(value);
  return value !== null && value !== '' && Number.isInteger(n) && n >= 0 && n < 1e7 ? n : null;
}

function prFiles(list) {
  if (!Array.isArray(list)) return null;
  var out = [];
  for (var i = 0; i < list.length && out.length < PR_FILES_KEPT; i++) {
    var f = list[i];
    var p = f && typeof f === 'object' ? f.path : f;
    if (typeof p !== 'string' || !p.trim()) continue;
    out.push({
      path: p.trim().slice(0, 300),
      additions: f && typeof f === 'object' ? prCount(f.additions) : null,
      deletions: f && typeof f === 'object' ? prCount(f.deletions) : null,
    });
  }
  return out;
}

function prText(value) {
  return typeof value === 'string' && value.trim() ? value.trim().slice(0, 255) : '';
}

/** 提供给 Agent 精简的标题素材；最终任务名遵循 #编号 简短主题。 */
function prTaskTitle(card) {
  return ('!' + card.pr.number + ' ' + (card.pr.title || card.repo)).slice(0, PR_TITLE_MAX);
}

function newPrCard(id, repo) {
  return {
    id: id, repo: repo, head: '', base: '', commits: null, files: null, filesTotal: null,
    stage: 'ask', publishingDraft: false, queued: false, pr: null,
    renamed: false, following: false, followedEver: false, pending: null,
    settingsOpen: false, note: null, followNotice: null, settingsApplied: false,
  };
}

/* ── 渲染 ───────────────────────────────────────────────────────────────
 * 颜色全部取宿主注入的主题变量;PR 状态色不在宿主变量里,用 light-dark() 按
 * 宿主声明的 color-scheme 取浅/深两套值(与客户端 PR 状态色一致)。
 * ──────────────────────────────────────────────────────────────────── */

var PR_GREEN = 'light-dark(#2ea043,#3fb950)';
var PR_BLUE = '#417cdd';
var PR_HOVER = 'color-mix(in srgb,transparent,var(--text-primary) 7%)';
var PR_BASE_CSS =
  '*{box-sizing:border-box}' +
  'button{font:inherit;color:inherit;margin:0;padding:0;border:0;background:var(--bg,transparent);cursor:pointer;' +
  '-webkit-user-select:none;user-select:none;transition:background-color var(--motion-fast,120ms) var(--motion-ease-out,ease-out)}' +
  'button:hover:not(:disabled){background:var(--hover,var(--bg,transparent))}' +
  'button:disabled{cursor:default;opacity:.5}' +
  'button:focus-visible{outline:2px solid var(--focus-ring,#417cdd);outline-offset:2px}';
var PR_CSS = '<style>' + PR_BASE_CSS +
  'button[data-ghost-action^="pr:"]::before,button[data-ghost-task-archive]::before{content:attr(aria-label)}' +
  'a{color:inherit;text-decoration:none}a:hover{text-decoration:underline;text-underline-offset:2px}' +
  'button[data-ghost-action="pr:stop"]{opacity:0;visibility:hidden;transition:opacity var(--motion-fast,120ms) var(--motion-ease-out,ease-out),visibility 0s linear var(--motion-fast,120ms)}' +
  'div:hover>div>button[data-ghost-action="pr:stop"],div:focus-within>div>button[data-ghost-action="pr:stop"]{opacity:1;visibility:visible;transition-delay:0s}' +
  '@keyframes prspin{to{transform:rotate(360deg)}}' +
  '</style>';

function prSpan(style) {
  return '<span style="position:absolute;' + style + '"></span>';
}

function prRing(cx, cy) {
  return prSpan('left:' + (cx - 2.4) + 'px;top:' + (cy - 2.4) + 'px;width:4.8px;height:4.8px;border:1.6px solid currentColor;border-radius:50%');
}

function prVLine(x, y1, y2) {
  return prSpan('left:' + (x - 0.8) + 'px;top:' + y1 + 'px;width:1.6px;height:' + (y2 - y1) + 'px;border-radius:1px;background:currentColor');
}

function prHLine(y, x1, x2) {
  return prSpan('left:' + x1 + 'px;top:' + (y - 0.8) + 'px;width:' + (x2 - x1) + 'px;height:1.6px;border-radius:1px;background:currentColor');
}

/** 16px 的 git 图形(分支 / PR / 草稿 / 已合并 / 已关闭 / 进行中),按 Lucide 的几何画。 */
function prGlyph(kind) {
  var stroke = '1.6px solid currentColor';
  var parts;
  if (kind === 'branch') {
    parts = prVLine(4, 2, 9.6) + prRing(12, 4) + prRing(4, 12) +
      prSpan('left:6.4px;top:6.4px;width:6.4px;height:6.4px;border-right:' + stroke + ';border-bottom:' + stroke + ';border-bottom-right-radius:6px');
  } else if (kind === 'spinner') {
    parts = prSpan('left:1px;top:1px;width:14px;height:14px;border:' + stroke + ';border-top-color:transparent;border-radius:50%;animation:prspin var(--motion-spinner-cycle,900ms) linear infinite');
  } else if (kind === 'merged') {
    parts = prRing(4, 4) + prVLine(4, 6.4, 14.4) + prRing(12, 12) +
      prSpan('left:3.2px;top:6px;width:6.4px;height:6.8px;border-left:' + stroke + ';border-bottom:' + stroke + ';border-bottom-left-radius:6px');
  } else {
    parts = prRing(4, 4) + prVLine(4, 6.4, 14.4) + prRing(12, 12);
    if (kind === 'draft') {
      parts += prVLine(12, 2.2, 4) + prVLine(12, 5.8, 7.6);
    } else if (kind === 'closed') {
      parts += prVLine(12, 6.8, 9.6) +
        prSpan('left:11.2px;top:0.8px;width:1.6px;height:4.6px;border-radius:1px;background:currentColor;transform:rotate(45deg)') +
        prSpan('left:11.2px;top:0.8px;width:1.6px;height:4.6px;border-radius:1px;background:currentColor;transform:rotate(-45deg)');
    } else {
      parts += prSpan('left:7.6px;top:3.2px;width:5.2px;height:6.4px;border-top:' + stroke + ';border-right:' + stroke + ';border-top-right-radius:2.4px');
    }
  }
  return '<span style="position:relative;display:block;width:16px;height:16px">' + parts + '</span>';
}

/**
 * 设置按钮的齿轮。新版宿主认 data-ghost-icon="settings",换成 App 里同一个设置图标;
 * 旧版宿主显示里面用 CSS 拼的兜底齿轮(描边外圈 + 中心孔,8 个齿绕中心旋转排布)。
 */
function prGearGlyph() {
  var teeth = '';
  for (var i = 0; i < 8; i++) {
    teeth += prSpan('left:6.8px;top:0.6px;width:2.4px;height:2.8px;border-radius:0.6px;background:currentColor;' +
      'transform-origin:1.2px 7.4px;transform:rotate(' + (i * 45) + 'deg)');
  }
  return '<span data-ghost-icon="settings" style="position:relative;display:block;width:16px;height:16px">' + teeth +
    prSpan('left:2.6px;top:2.6px;width:10.8px;height:10.8px;border:1.6px solid currentColor;border-radius:50%') +
    prRing(8, 8) + '</span>';
}

function prCheckGlyph() {
  return '<span style="display:inline-block;width:5px;height:9px;margin:-3px 3px 0 2px;' +
    'border-right:1.6px solid currentColor;border-bottom:1.6px solid currentColor;transform:rotate(45deg)"></span>';
}

function prMiniSpinner() {
  return '<span style="display:inline-block;width:11px;height:11px;margin-right:2px;border:1.5px solid currentColor;' +
    'border-top-color:transparent;border-radius:50%;animation:prspin var(--motion-spinner-cycle,900ms) linear infinite"></span>';
}

function prTile(glyph, tone) {
  var color = 'var(--text-secondary)';
  var bg = 'var(--surface-chip)';
  if (tone === 'open') {
    color = PR_GREEN;
    bg = 'color-mix(in srgb,' + PR_GREEN + ' 14%,transparent)';
  } else if (tone === 'merged') {
    color = PR_BLUE;
    bg = 'color-mix(in srgb,' + PR_BLUE + ' 16%,transparent)';
  } else if (tone === 'muted') {
    color = 'var(--text-tertiary)';
  }
  return '<div style="display:grid;flex:none;place-items:center;width:36px;height:36px;border-radius:8px;color:' + color + ';background:' + bg + '">' +
    prGlyph(glyph) + '</div>';
}

var PR_SEP = '<span style="color:var(--text-tertiary)"> · </span>';

/** 上层:图标、标题、仓库或进度说明,设置按钮靠右。 */
function prHeader(tile, titleHtml, metaParts, pr, gear) {
  return '<div style="display:flex;align-items:center;gap:12px;padding:14px 12px 14px 16px">' +
    tile +
    '<div style="flex:1;min-width:0">' +
    '<div style="display:flex;align-items:center;gap:2px">' +
    '<span style="min-width:0;overflow:hidden;white-space:nowrap;text-overflow:ellipsis;font-size:14px;line-height:20px;font-weight:500">' + titleHtml + '</span>' +
    prCopyButton(pr) + '</div>' +
    '<div style="overflow:hidden;white-space:nowrap;text-overflow:ellipsis;margin-top:2px;font-size:12px;line-height:16px;color:var(--text-secondary)">' +
    metaParts.join(PR_SEP) + '</div>' +
    '</div>' + (gear || '') + '</div>';
}

/** 下层:左边分支或状态,右边按钮;窄的时候按钮换到下一行。 */
function prFooter(leftHtml, actionsHtml, openOnly, archiveHtml) {
  return '<div style="display:flex;flex-wrap:wrap;align-items:center;gap:8px 16px;min-height:52px;padding:10px 16px;border-top:1px solid var(--border-default)">' +
    '<div style="flex:1 1 220px;min-width:0;font-size:12px;line-height:16px;color:var(--text-secondary)">' + leftHtml + '</div>' +
    (actionsHtml ? '<div' + (openOnly || '') + ' style="display:flex;flex-wrap:wrap;align-items:center;gap:8px;margin-left:auto">' + actionsHtml + '</div>' : '') +
    // 归档按钮不放进 open-only 的那一组:PR 在卡片之外合并后,那一组被藏起,这颗正好露出来。
    (archiveHtml ? '<div style="display:flex;align-items:center;margin-left:auto">' + archiveHtml + '</div>' : '') +
    '</div>';
}

/**
 * 归档任务按钮(data-ghost-task-archive):点击由 Cindy 走标准归档流程,插件收不到这次点击。
 * 写成 display:none,新版 Cindy 在 PR 已合并或关闭时把它露出来(包括在卡片之外合并的情况),
 * 旧版 Cindy 和手机不认这个标记,一直藏着。开了「合并后自动归档」时加 -auto,由 Cindy 自己确认
 * 已合并、用户看过并离开、归档不会丢东西后才归档。
 */
function prArchiveButton(card, settings) {
  if (!card.pr) return '';
  var eff = effectivePrSettings(card, settings);
  var ended = card.stage === 'merged' || card.stage === 'closed';
  return '<button data-ghost-task-archive="' + prEsc(card.pr.url) + '"' +
    (ended ? ' data-ghost-task-archive-state="' + card.stage + '"' : '') +
    (eff.autoArchive ? ' data-ghost-task-archive-auto' : '') +
    ' aria-label="' + prEsc(t('prArchiveTask')) + '" style="' + PR_PILL.replace('display:inline-flex;', 'display:none;') +
    'border:1px solid var(--border-default);--bg:var(--surface-elevated);--hover:color-mix(in srgb,var(--surface-elevated),var(--text-primary) 8%)"></button>';
}

/**
 * data-ghost-pr-open-only:只在 PR 还开着时成立的部分(跟进中、操作按钮、「开放中」)。
 * 卡片是调用时的快照;PR 在卡片之外被合并或关闭时(有人在 GitLab 上手动合并,Agent 没被叫醒),
 * 宿主按标题栏同一份状态把这些藏起来,卡片不会继续说「跟进中」。旧版宿主不认这个属性,照常显示。
 */
function prOpenOnly(card) {
  return card.pr ? ' data-ghost-pr-open-only="' + prEsc(card.pr.url) + '"' : '';
}

var PR_PILL = 'display:inline-flex;align-items:center;height:32px;padding:0 12px;border-radius:9999px;font-size:13px;font-weight:500;white-space:nowrap;';

// 点击后按钮上显示的「处理中」文字:新版宿主据此转圈并一直保持到插件答复(新卡片或回执),
// 旧版宿主忽略这个属性。只给会交给 Agent 或要等网络的按钮加。
function prBusyLabel(action) {
  switch (action) {
    case 'pr:publish': return t('prBusyPublish');
    case 'pr:draft': return t('prBusyDraft');
    case 'pr:follow': return t('prBusyFollow');
    case 'pr:pause': return t('prBusyPause');
    case 'pr:stop': return t('prBusyStop');
    case 'pr:ready': return t('prBusyReady');
    case 'pr:resume': return t('prBusyResume');
    case 'pr:merge': return t('prBusyMerge');
    default: return action.indexOf('pr:merge-confirm:') === 0 ? t('prBusyMerge') : '';
  }
}

function prBusyLabelAttr(action) {
  var label = prBusyLabel(action);
  return label ? ' data-ghost-pending-label="' + prEsc(label) + '"' : '';
}

function prButton(action, label, style, inner, extraAttrs) {
  return '<button data-ghost-action="' + action + '" aria-label="' + prEsc(label) + '"' + (extraAttrs || '') + prBusyLabelAttr(action) + ' style="' + style + '">' + (inner || '') + '</button>';
}

// data-ghost-primary:手机端把它画成主按钮(电脑端靠这里的样式)。
function prCtaButton(action, label) {
  return prButton(action, label, PR_PILL + 'border:1px solid transparent;color:var(--accent-pure-cta-fg,#fff);' +
    '--bg:var(--accent-cta-bg,#000);--hover:color-mix(in srgb,var(--accent-cta-bg,#000),var(--surface-elevated) 18%)', '', ' data-ghost-primary');
}

function prPillButton(action, label) {
  return prButton(action, label, PR_PILL + 'border:1px solid var(--border-default);' +
    '--bg:var(--surface-elevated);--hover:color-mix(in srgb,var(--surface-elevated),var(--text-primary) 8%)');
}

function prQuietButton(action, label, extra, inner) {
  return prButton(action, label, 'display:inline-flex;align-items:center;height:32px;padding:0 10px;border-radius:9999px;' +
    'font-size:12px;font-weight:500;color:var(--text-secondary);--hover:' + PR_HOVER + (extra || ''), inner);
}

/** 跟进中:按钮原地换成一行安静的状态(小绿点 + 次级文字),圆点由宿主播呼吸光环(data-ghost-live)。 */
function prFollowingPill() {
  // data-ghost-live-label:手机端据此把这一项画成带呼吸点的状态。
  return '<div data-ghost-live-label="' + prEsc(t('prStateFollowing')) + '" style="display:inline-flex;align-items:center;gap:7px;height:32px;padding:0 4px;font-size:13px;color:var(--text-secondary);white-space:nowrap">' +
    '<span style="position:relative;flex:none;width:6px;height:6px">' +
    // 宿主按 data-ghost-live 给这层播呼吸光环;旧版宿主不认这个属性时它只是叠在圆点下的同色圆。
    '<span data-ghost-live style="position:absolute;inset:0;border-radius:50%;background:' + PR_GREEN + '"></span>' +
    '<span style="position:absolute;inset:0;border-radius:50%;background:' + PR_GREEN + '"></span></span>' +
    prEsc(t('prStateFollowing')) + '</div>';
}

function prChip(label, pending) {
  return '<div style="display:inline-flex;align-items:center;height:32px;padding:0 2px;font-size:13px;color:var(--text-secondary);white-space:nowrap">' +
    '<span style="display:inline-flex;align-items:center;color:var(--text-tertiary)">' + (pending ? prMiniSpinner() : prCheckGlyph()) + '</span>' +
    '<span style="margin-left:4px">' + prEsc(label) + '</span></div>';
}

function prStatusItem(tone, label) {
  var dot = tone === 'good'
    ? 'background:' + PR_GREEN
    : tone === 'bad'
      ? 'background:var(--error-fg,#d93025)'
      : 'border:1.5px solid var(--text-tertiary)';
  return '<div style="display:inline-flex;align-items:center;gap:6px;' + (tone === 'good' ? 'color:var(--text-primary)' : '') + '">' +
    '<span style="flex:none;width:7px;height:7px;border-radius:50%;' + dot + '"></span>' + prEsc(label) + '</div>';
}

function prStatusStrip(pr) {
  var items = '';
  if (pr.ci === 'SUCCESS') items += prStatusItem('good', t('prCiPassed'));
  else if (pr.ci === 'FAILURE' || pr.ci === 'ERROR') items += prStatusItem('bad', t('prCiFailed'));
  else if (pr.ci) items += prStatusItem('wait', t('prCiRunning'));
  if (pr.openThreads != null) items += pr.openThreads > 0
    ? prStatusItem('wait', t('prThreadsOpen', { count: pr.openThreads }))
    : prStatusItem('good', t('prThreadsNone'));
  if (pr.mergeState === 'DIRTY') items += prStatusItem('bad', t('prMergeConflict'));
  else if (pr.mergeState === 'BEHIND') items += prStatusItem('wait', t('prMergeBehind', { base: pr.base || 'base' }));
  else if (pr.mergeState === 'CLEAN') items += prStatusItem('good', t('prMergeReady'));
  else if (pr.review === 'CHANGES_REQUESTED') items += prStatusItem('wait', t('prMergeChanges'));
  else if (pr.review === 'REVIEW_REQUIRED') items += prStatusItem('wait', t('prMergeApproval'));
  else items += prStatusItem('wait', t('prMergeWaiting'));
  return '<div style="display:flex;flex-wrap:wrap;gap:6px 16px">' + items + '</div>';
}

/** 分支与改动概况(下层左边)。 */
function prContextLine(card) {
  var head = card.head || (card.pr && card.pr.head) || '';
  var base = card.base || (card.pr && card.pr.base) || '';
  var parts = head ? [prEsc(head) + (base ? ' → ' + prEsc(base) : '')] : [];
  parts = parts.concat(prStatsParts(card));
  return '<div style="overflow:hidden;white-space:nowrap;text-overflow:ellipsis">' + parts.join(PR_SEP) + '</div>';
}

function prRotateGlyph() {
  return '<span data-ghost-icon="rotate-ccw" style="display:inline-flex;align-items:center;justify-content:center;width:13px;height:13px;font-size:13px;line-height:1">↺</span>';
}

function prResetIconButton(action, label, extraStyle) {
  return prButton(action, label,
    'display:grid;flex:none;place-items:center;width:24px;height:24px;border-radius:9999px;color:var(--text-tertiary);--hover:' + PR_HOVER +
    (extraStyle ? ';' + extraStyle : ''),
    prRotateGlyph());
}

function prScopeSourceBadge(scope, resolved, isAsk) {
  if (scope === 'global' || !resolved.overridden) return '';
  var badgeText = scope === 'pr' ? (isAsk ? t('prScopePublish') : t('prScopePr')) : t('prScopeRepo');
  return '<span style="flex:none;padding:1px 6px;border-radius:9999px;font-size:11px;line-height:15px;font-weight:500;' +
    'background:color-mix(in srgb,' + PR_BLUE + ' 14%,transparent);color:' + PR_BLUE + ';white-space:nowrap">' + prEsc(badgeText) + '</span>';
}

function prScopedToggleRow(action, resetKey, label, hint, scope, resolved, opts) {
  var o = opts || {};
  var on = Boolean(resolved.value);
  var showReset = scope !== 'global' && resolved.overridden;
  var badgeHtml = prScopeSourceBadge(scope, resolved, o.isAsk);
  var switchHtml = '<span style="position:relative;flex:none;width:36px;height:20px;border-radius:9999px;background:' +
    (on ? PR_BLUE : 'light-dark(#808080,#787878)') + '">' +
    '<span style="position:absolute;top:2px;left:' + (on ? 18 : 2) + 'px;width:16px;height:16px;border-radius:50%;background:#fcfcfc"></span></span>';
  var resetSlot = showReset ? '<span style="flex:none;width:24px;height:24px"></span>' : '';
  var toggleBtn = '<button data-ghost-action="' + action + '" data-ghost-toggle="' + (on ? 'on' : 'off') + '" aria-label="' +
    prEsc(on ? t('prTurnOff', { name: label }) : t('prTurnOn', { name: label })) + '"' +
    ' style="display:flex;flex:1;min-width:0;align-items:center;justify-content:space-between;gap:12px;padding:7px 6px;border-radius:8px;text-align:left;--hover:' + PR_HOVER + '">' +
    '<div style="min-width:0">' +
      '<div style="font-size:13px;line-height:18px;font-weight:500">' + prEsc(label) + '</div>' +
      (hint ? '<div style="font-size:12px;line-height:16px;color:var(--text-secondary)">' + prEsc(hint) + '</div>' : '') +
    '</div>' +
    '<span style="display:inline-flex;flex:none;align-items:center;gap:6px">' + badgeHtml + resetSlot + switchHtml + '</span></button>';
  // 重置按钮位于开关左侧:避免 <button> 嵌套且兼容手机端 data-ghost-toggle 解析,叠在 24px 占位槽上(6px 右边距 + 36px 开关 + 6px 间距 = 48px)。
  var resetBtn = showReset
    ? prResetIconButton('prset:reset:' + resetKey, t('prResetField', { name: label }),
      'position:absolute;right:48px;top:50%;transform:translateY(-50%);z-index:1')
    : '';
  return '<div style="position:relative;display:flex;align-items:center">' + toggleBtn + resetBtn + '</div>';
}

// 手机端只看得到按钮的名字(aria-label),选中的那一段在名字里注明「当前」并附 data-ghost-selected;电脑端显示里面的文字。
function prSegment(action, label, active, inner, extraAttrs) {
  return prButton(action, active ? t('prChoiceCurrent', { name: label }) : label, 'display:inline-flex;align-items:center;gap:5px;height:26px;padding:0 10px;border-radius:9999px;' +
    'font-size:12px;font-weight:500;white-space:nowrap;' + (active
      ? 'color:var(--text-primary);--bg:var(--surface-elevated);box-shadow:0 0 0 1px var(--border-default)'
      : 'color:var(--text-secondary);--hover:' + PR_HOVER), inner, (active ? ' data-ghost-selected' : '') + (extraAttrs || ''));
}

/** 推理档位与速度的显示名(和输入框旁的模型选择器一样跟在模型名后面)。 */
function prRouteExtras(route) {
  var effort = { minimal: t('prEffortMinimal'), low: t('prEffortLow'), medium: t('prEffortMedium'), high: t('prEffortHigh'),
    xhigh: t('prEffortXhigh'), max: t('prEffortMax') }[route.effort] || route.effort;
  var parts = effort ? [effort] : [];
  if (route.fastMode === 'ultrafast') parts.push(t('prUltrafastMode'));
  else if (route.fastMode === true) parts.push(t('prFastMode'));
  return parts;
}

/** 下拉箭头(卡内没有 SVG,用描边拼)。 */
function prChevron() {
  return '<span style="flex:none;display:inline-block;width:6px;height:6px;margin:0 2px -1px 8px;' +
    'border-right:1.5px solid var(--text-tertiary);border-bottom:1.5px solid var(--text-tertiary);transform:translateY(-2px) rotate(45deg)"></span>';
}

function prSplitModelLabel(label) {
  var raw = typeof label === 'string' ? label.trim() : '';
  var sep = raw.indexOf(' · ');
  if (sep > 0) {
    var primary = raw.slice(0, sep).trim();
    var secondary = raw.slice(sep + 3).trim();
    if (primary && secondary) return { primary: primary, secondary: secondary };
  }
  return { primary: raw, secondary: '' };
}

function prScopedModelRow(scope, resolved, opts) {
  if (typeof cindy.pickModel !== 'function') return '';
  var o = opts || {};
  var m = resolved.value;
  var parts = m ? prSplitModelLabel(m.label) : null;
  var subtitle = m ? (parts.secondary || '') : t('prFollowModelTaskShort');
  var displayTitle = m ? parts.primary : t('prFollowModelTask');
  var ariaLabel = t('prFollowModelChangeTo', { name: m ? m.label : t('prFollowModelTask') });
  var triggerAttrs = ' data-ghost-model-select="' + (m ? prEsc(JSON.stringify(m.route)) : '') + '"' +
    ' data-ghost-model-clear-action="prset:modelTask" data-ghost-model-clear-label="' + prEsc(t('prFollowModelTask')) + '"';
  var trigger = prButton('prset:modelPick', ariaLabel,
    'display:inline-flex;align-items:center;min-width:0;max-width:220px;height:30px;padding:0 10px;border-radius:8px;font-size:12px;' +
    'border:1px solid var(--border-default);--bg:var(--surface-elevated);--hover:color-mix(in srgb,var(--surface-elevated),var(--text-primary) 6%)',
    '<span style="overflow:hidden;white-space:nowrap;text-overflow:ellipsis;font-weight:500">' + prEsc(displayTitle) + '</span>' +
    (m ? prRouteExtras(m.route).map(function (x) { return '<span style="flex:none;margin-left:6px;color:var(--text-secondary)">' + prEsc(x) + '</span>'; }).join('') : '') +
    prChevron(), triggerAttrs);
  var badgeHtml = prScopeSourceBadge(scope, resolved, o.isAsk);
  var resetBtn = '';
  if (scope !== 'global' && resolved.overridden) {
    resetBtn = prResetIconButton('prset:reset:followModel', t('prResetField', { name: t('prFollowModelShort') }));
  } else if (scope === 'global' && m) {
    resetBtn = prResetIconButton('prset:modelTask', t('prResetModelTask'));
  }
  return '<div style="display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:8px 12px;padding:7px 6px">' +
    '<div style="flex:1 1 120px;min-width:0">' +
      '<div style="font-size:13px;line-height:18px;font-weight:500">' + prEsc(t('prFollowModelShort')) + '</div>' +
      (subtitle ? '<div style="overflow:hidden;white-space:nowrap;text-overflow:ellipsis;font-size:12px;line-height:16px;color:var(--text-secondary)">' + prEsc(subtitle) + '</div>' : '') +
    '</div>' +
    '<div style="display:inline-flex;flex:none;align-items:center;gap:6px;max-width:100%">' + badgeHtml + resetBtn + trigger + '</div>' +
  '</div>';
}

function prScopeTabDot(activeCount) {
  return activeCount > 0
    ? '<span style="display:inline-block;width:5px;height:5px;border-radius:50%;background:' + PR_BLUE + ';flex:none"></span>'
    : '';
}

function prSettingsPanel(settings, card) {
  var isAsk = !card || card.stage === 'ask';
  var isPublished = !isAsk;
  var hasRepo = Boolean(card && card.repo);
  var scope = prCardActiveScope(card);
  if (scope === 'repo' && !hasRepo) scope = 'pr';
  var prCount = countScopeOverrides(card, settings, 'pr');
  var repoCount = hasRepo ? countScopeOverrides(card, settings, 'repo') : 0;
  var activeOverrides = scope === 'pr' ? prCount : scope === 'repo' ? repoCount : 0;

  var prTabLabel = isAsk ? t('prScopePublish') : t('prScopePr');
  var tabs = prSegment('prset:scope:pr', prTabLabel, scope === 'pr', prEsc(prTabLabel) + prScopeTabDot(prCount)) +
    (hasRepo ? prSegment('prset:scope:repo', t('prScopeRepo'), scope === 'repo', prEsc(t('prScopeRepo')) + prScopeTabDot(repoCount)) : '') +
    prSegment('prset:scope:global', t('prScopeGlobal'), scope === 'global', prEsc(t('prScopeGlobal')));

  var contextHint = scope === 'global'
    ? t('prScopeHintGlobal')
    : scope === 'repo'
      ? t('prScopeHintRepo', { repo: card.repo })
      : isAsk
        ? t('prScopeHintPublish', { repo: card && card.repo ? card.repo : '' })
        : t('prScopeHintPr', { number: card && card.pr ? card.pr.number : '', repo: card && card.repo ? card.repo : '' });

  var resetAllBtn = activeOverrides > 0
    ? prButton('prset:resetAll', t('prResetAll', { count: activeOverrides }),
      'display:inline-flex;align-items:center;flex:none;height:24px;padding:0 8px;border-radius:9999px;font-size:12px;font-weight:500;' +
      'color:var(--text-secondary);--hover:' + PR_HOVER, prEsc(t('prResetAll', { count: activeOverrides })))
    : '';

  var scopeHeader =
    '<div style="padding:2px 4px 10px;border-bottom:1px solid var(--border-default)">' +
      '<div style="display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:8px">' +
        '<span style="font-size:12px;line-height:16px;font-weight:500;color:var(--text-tertiary)">' + prEsc(t('prScopeLabel')) + '</span>' +
        '<div style="display:inline-flex;flex:none;gap:2px;padding:2px;border-radius:9999px;background:var(--surface-chip)">' + tabs + '</div>' +
      '</div>' +
      '<div style="display:flex;align-items:center;justify-content:space-between;gap:8px;margin-top:6px">' +
        '<div style="min-width:0;font-size:12px;line-height:16px;color:var(--text-secondary)">' + prEsc(contextHint) + '</div>' +
        resetAllBtn +
      '</div>' +
    '</div>';

  var rows = '';
  var rowOpts = { isAsk: isAsk };
  var followResolved = resolvePrSetting(card, settings, scope, 'autoFollow');
  rows += prScopedToggleRow('prset:follow', 'autoFollow', t('prAutoFollow'), t('prAutoFollowHint'), scope, followResolved, rowOpts);
  var modelHtml = prScopedModelRow(scope, resolvePrSetting(card, settings, scope, 'followModel'), rowOpts);
  if (modelHtml) {
    rows += '<div style="margin:2px 0 4px 12px;padding-left:10px;border-left:2px solid var(--border-default)">' + modelHtml + '</div>';
  }
  rows += prScopedToggleRow('prset:rename', 'autoRename', t('prAutoRename'), t('prAutoRenameHint'),
    scope, resolvePrSetting(card, settings, scope, 'autoRename'), rowOpts);
  rows += prScopedToggleRow('prset:archive', 'autoArchive', t('prAutoArchive'), t('prAutoArchiveHint'),
    scope, resolvePrSetting(card, settings, scope, 'autoArchive'), rowOpts);

  return '<div data-ghost-pr-settings="' + prEsc(t('prSettings')) + '" style="padding:10px 10px 12px;border-top:1px solid var(--border-default)">' +
    scopeHeader +
    '<div style="padding-top:6px">' + rows + '</div>' +
    '</div>';
}

function prGearButton(open) {
  return prButton('prui:settings', open ? t('prHideSettings') : t('prSettings'),
    'display:grid;flex:none;align-self:flex-start;place-items:center;width:32px;height:32px;border-radius:9999px;' +
    'color:' + (open ? 'var(--text-primary);--bg:' + PR_HOVER : 'var(--text-tertiary)') + ';--hover:' + PR_HOVER,
    prGearGlyph());
}

/** 两张叠放的圆角方块,与 App 的复制图标同形;新版宿主按 data-ghost-icon="copy" 换成 App 图标。 */
function prCopyGlyph() {
  return '<span data-ghost-icon="copy" style="position:relative;display:block;width:14px;height:14px">' +
    prSpan('left:5px;top:5px;width:8px;height:8px;border:1.4px solid currentColor;border-radius:2px') +
    prSpan('left:1px;top:1px;width:8px;height:8px;border-top:1.4px solid currentColor;border-left:1.4px solid currentColor;border-top-left-radius:2px') +
    '</span>';
}

/**
 * 复制 PR 链接按钮(data-ghost-copy-link),与标题栏 PR 浮窗里的复制按钮对应:点击由 Cindy 写剪贴板,
 * 插件收不到这次点击。写成 display:none,新版 Cindy 认得才露出来;旧版和手机一直藏着。
 */
function prCopyButton(pr) {
  if (!pr || !parseMrUrl(pr.url || '')) return '';
  return '<button data-ghost-copy-link="' + prEsc(pr.url) + '" aria-label="' + prEsc(t('prCopyLink')) + '"' +
    ' style="display:none;flex:none;align-items:center;justify-content:center;width:24px;height:24px;border-radius:4px;' +
    'color:var(--text-tertiary);--hover:' + PR_HOVER + '">' + prCopyGlyph() + '</button>';
}

function prStatsParts(card) {
  var parts = [];
  // 改动还没提交时只报文件数,不显示「0 个提交」。
  if (card.commits) parts.push(prEsc(card.commits === 1 ? t('prCommitOne') : t('prCommitMany', { count: card.commits })));
  var files = card.filesTotal != null ? card.filesTotal : card.files ? card.files.length : null;
  if (files != null && files > 0) parts.push(prEsc(files === 1 ? t('prFileOne') : t('prFileMany', { count: files })));
  return parts;
}

function renderPrReference(card, owner) {
  owner = owner || card;
  var pr = card.pr;
  var title = pr ? '!' + pr.number + ' ' + (pr.title || card.repo) : t('prAskTitle');
  var tile = !pr ? prTile('branch') : card.stage === 'merged' ? prTile('merged', 'merged') :
    card.stage === 'closed' ? prTile('closed', 'muted') : pr.draft ? prTile('draft', 'muted') : prTile('pr', 'open');
  var status = !pr ? prContextLine(card) :
    '<div data-ghost-pr-status="' + prEsc(pr.url) + '">' +
    (card.stage === 'merged' ? prEsc(t('prStateMerged')) : card.stage === 'closed' ? prEsc(t('prStateClosed')) : prStatusStrip(pr)) + '</div>';
  if (card.note) status += '<div style="margin-top:4px;color:var(--text-secondary)">' + prEsc(card.note) + '</div>';
  var taskLink = '<button data-ghost-action="pr:open-task" data-ghost-session-link="cindy://session/' + prEsc(encodeURIComponent(owner.sessionId)) +
    '" style="display:inline-flex;align-items:center;padding:5px 10px;border:1px solid var(--border-default);' +
    'border-radius:9999px;background:transparent;color:var(--text-primary);font:inherit;font-size:12px;white-space:nowrap;cursor:pointer">' +
    prEsc(t('prOpenTask')) + ' ↗</button>';
  return '<style>' + PR_BASE_CSS + '</style><div data-ghost-width="full" style="overflow:hidden;border:1px solid var(--border-default);border-radius:12px;' +
    'background:var(--surface-elevated);color:var(--text-primary);font-family:Inter,system-ui,sans-serif;font-size:14px;line-height:1.5">' +
    prHeader(tile, prEsc(title), [prEsc(card.repo), prEsc(owner.pending === 'follow' ? t('prOtherStarting') : owner.pending === 'stop' ? t('prOtherStopping') : t('prReadOnly'))], pr) + prFooter(status, taskLink, '', '') + '</div>';
}

function prHasSettings(card) {
  return card.stage === 'ask' || card.stage === 'open' || card.stage === 'merged' || card.stage === 'closed';
}


function prCanFollow(card) {
  return card.stage === 'open' && !!card.pr && !card.pr.draft;
}

function prCanStartFollow(card) {
  return prCanFollow(card) && card.pending !== 'stop' && !card.following && !card.scheduleId;
}

function prShouldAutoFollow(card, settings) {
  var eff = effectivePrSettings(card, settings);
  return eff.autoFollow && !card.followDeclined && !card.followedEver && prCanStartFollow(card);
}

function prShouldStopSchedule(card, verified) {
  return hasCardScheduler() && (card.scheduleAction === 'stop' ||
    (verified && !prCanFollow(card) && (card.scheduleAction === 'start' || !!card.scheduleId)));
}

function prMayMerge(card) {
  return prCanFollow(card) && card.pr.merge && !card.pending && !card.mergeUncertain;
}

function samePrMerge(left, right) {
  return !!left && !!right && JSON.stringify(left) === JSON.stringify(right);
}

function updatePrMergeStatus(card, status) {
  if (status.pr) card.pr = status.pr;
  else if (card.pr) card.pr.merge = null;
  if (card.mergeConfirmation && !samePrMerge(card.mergeConfirmation.target, card.pr.merge)) card.mergeConfirmation = null;
  if (status.pr && status.pr.state !== 'open') card.mergeUncertain = false;
}

async function readPrMergeStatus(card) {
  var latest = await fetchPrStatus(card.repo, card.pr.number).catch(function () { return {}; });
  updatePrMergeStatus(card, latest);
  if (latest.pr) card.stage = latest.pr.state;
  return !!latest.pr;
}

async function prMergeAction(card, settings, msg, action) {
  if (!msg.userActionToken || !card.pr || card.stage !== 'open') return;
  var confirmation = card.mergeConfirmation;
  var attempted = false;
  var verified = false;
  if (action === 'pr:merge' && prMayMerge(card) && !confirmation) {
    card.mergeRevision = (card.mergeRevision || 0) + 1;
    card.mergeConfirmation = { revision: card.mergeRevision, target: card.pr.merge };
    card.note = null;
  } else if (confirmation && action === 'pr:merge-cancel:' + confirmation.revision) {
    card.mergeConfirmation = null;
  } else if (confirmation && prMayMerge(card) && action === 'pr:merge-confirm:' + confirmation.revision) {
    card.mergeConfirmation = null;
    verified = await readPrMergeStatus(card);
    if (!prMayMerge(card) || !samePrMerge(confirmation.target, card.pr.merge)) {
      if (card.stage === 'open') card.note = t('prMergeChanged');
    } else {
      card.mergeUncertain = true;
      if (!await savePrCard(card)) {
        card.mergeUncertain = false;
        card.note = t('prSaveFailed');
      } else {
        attempted = true;
        var result = await OPS.merge_merge_request.run(Object.assign(mrApiArgs(card.repo, card.pr.number), { sha: confirmation.target.sha })).catch(function () { return {}; });
        if (result.data && result.data.state === 'merged' && result.data.iid === card.pr.number) {
          verified = true;
          card.stage = card.pr.state = 'merged';
          card.pr.merge = null;
          card.mergeUncertain = false;
          card.note = null;
        } else if (/^(400|401|403|404|405|409|422|429)$/.test(result.status)) {
          card.mergeUncertain = false;
          card.pr.merge = null;
          card.note = t('prMergeRejected');
        } else {
          verified = await readPrMergeStatus(card);
        }
      }
    }
  } else if (action === 'pr:merge-recheck' && card.mergeUncertain) {
    verified = await readPrMergeStatus(card);
  } else {
    return;
  }
  if (prShouldStopSchedule(card, verified)) {
    var mergeNote = card.note;
    await syncCardSchedule(card, settings, false);
    if (!card.note) card.note = mergeNote;
  }
  if (await savePrCardRetry(card) || attempted) await sendPrCard(card, settings, null);
}

function renderPrCard(card, settings) {
  var tile, title, meta, left, actions = '';
  var gear = prHasSettings(card);
  if (card.stage === 'ask') {
    tile = prTile('branch');
    title = prEsc(t('prAskTitle'));
    meta = [prEsc(card.repo)];
    left = prContextLine(card);
    // 看改动交给宿主的审查面板(真实 diff、可撤销),卡片只管发不发。
    actions = prPillButton('pr:draft', t('prPublishDraft')) + prCtaButton('pr:publish', t('prPublish'));
  } else if (card.stage === 'publishing') {
    tile = prTile('spinner');
    title = prEsc(card.publishingDraft ? t('prPublishingDraftTitle') : t('prPublishingTitle'));
    meta = [prEsc(card.queued ? t('prQueuedMeta') : t('prPublishingMeta'))];
    left = prContextLine(card);
  } else {
    var pr = card.pr;
    title = '<span style="margin-right:2px;color:var(--text-secondary);font-weight:500">!' + pr.number + '</span> ' + prEsc(pr.title || card.repo);
    // 标题即 PR 链接:宿主确认后用系统浏览器打开(需 card.externalLinks)。
    if (parseMrUrl(pr.url)) {
      title = '<a href="' + prEsc(pr.url) + '">' + title + '</a>';
    }
    if (card.stage === 'open') {
      tile = pr.draft ? prTile('draft', 'muted') : prTile('pr', 'open');
      // 跟进中由下层的「● 跟进中」表达,标题行不再重复。
      meta = card.following
        ? [prEsc(card.repo)]
        : [prEsc(card.repo), '<span' + prOpenOnly(card) + '>' + prEsc(pr.draft ? t('prStateDraft') : t('prStateOpen')) + '</span>'];
      // 跟进中的检查状态交给宿主按标题栏同一份数据实时填写;这里画的是兜底快照
      // (旧版宿主、手机,或宿主还没查到这条 PR 时显示)。
      left = card.following
        ? '<div data-ghost-pr-status="' + prEsc(pr.url) + '">' + prStatusStrip(pr) + '</div>'
        : prContextLine(card);
      // 停止排在状态左边:悬停这一行才出现,出现时不推动「跟进中」。
      // 草稿不提供自动跟进(还在改,Agent 后台推提交会撞车),主操作是转为正式。
      actions = card.pending === 'follow'
        ? prChip(t('prFollowStarting'), true)
        : card.pending === 'stop'
          ? prChip(t('prStopping'), true)
          : card.pending === 'ready'
            ? prChip(t('prMarkingReady'), true)
            : card.following
              ? prQuietButton('pr:stop', t('prStop')) + prFollowingPill()
              : card.scheduleId
                ? prQuietButton('pr:stop', t('prStop')) + prChip(card.scheduleStatus === 'paused' ? t('prFollowPaused') : t('prFollowEnded'))
                : pr.draft
                  ? (card.readyUncertain ? '' : prCtaButton('pr:ready', t('prMarkReady')))
                  : prPillButton('pr:follow', t('prFollow'));
      if (card.mergeUncertain) {
        left += '<div>' + prEsc(t('prMergeUnknown')) + '</div>';
        actions += prPillButton('pr:merge-recheck', t('prMergeRecheck'));
      } else if (prMayMerge(card)) {
        var confirmation = card.mergeConfirmation;
        if (confirmation) {
          var target = confirmation.target;
          left += '<div style="overflow-wrap:anywhere">' + prEsc(t('prMergePrompt', { base: target.base, sha: target.sha.slice(0, 12) })) +
            (target.squash ? ' · ' + prEsc(t('prMergeMethod_squash')) : '') + '</div>';
          actions = prPillButton('pr:merge-cancel:' + confirmation.revision, t('prMergeCancel')) +
            prCtaButton('pr:merge-confirm:' + confirmation.revision, t('prMergeConfirm'));
        } else {
          actions += prCtaButton('pr:merge', t('prMerge'));
        }
      }
    } else {
      tile = card.stage === 'merged' ? prTile('merged', 'merged') : prTile('closed', 'muted');
      meta = [prEsc(card.repo), prEsc(card.stage === 'merged' ? t('prStateMerged') : t('prStateClosed'))];
      if (card.followedEver) meta.push(prEsc(t('prFollowEnded')));
      left = prContextLine(card);
    }
  }
  if (card.followNotice && card.stage === 'open' && card.following && !card.note) {
    left += '<div style="margin-top:4px;color:var(--text-secondary)">' + prEsc(card.followNotice) + '</div>';
  }
  if (card.note) {
    left += '<div style="margin-top:4px;color:var(--error-fg,#d93025)">' + prEsc(card.note) + '</div>';
  }
  var openOnly = card.stage === 'open' ? prOpenOnly(card) : '';
  var body = prHeader(tile, title, meta, card.pr, gear ? prGearButton(card.settingsOpen) : '') + prFooter(left, actions, openOnly, prArchiveButton(card, settings));
  // Settings remain available after merge/close, including when the host updates an open snapshot.
  if (gear && card.settingsOpen) body += prSettingsPanel(settings, card);
  // 排到本轮末尾、铺满消息列:宿主把卡放在「已更改 N 个文件」卡之后,与它同宽。
  return PR_CSS +
    '<div data-ghost-placement="turn-end" data-ghost-width="full" style="display:flex;flex-direction:column;justify-content:space-between;' +
    'min-height:120px;overflow:hidden;border:1px solid var(--border-default);border-radius:12px;background:var(--surface-elevated);' +
    'color:var(--text-primary);font-family:Inter,system-ui,-apple-system,Segoe UI,sans-serif;font-size:14px;line-height:1.5">' +
    body + '</div>';
}

/** 声明高度宁低勿高:宿主按实际内容量高只会往上调,声明偏高会在卡片下方留白。 */
function prCardHeight(card) {
  var h = 120;
  if (card.note || (card.followNotice && card.stage === 'open' && card.following)) h += 22;
  if (card.settingsOpen && prHasSettings(card)) {
    h += 240;
  }
  return Math.min(900, h);
}

async function sendPrCard(card, settings, sourceCallId) {
  var active = await findPrCardOwner(card.repo, card.pr && card.pr.number, card.head, card.id, card.sessionId);
  var other = active && prFollowActive(active) && active.sessionId !== card.sessionId ? active : null;
  return deliverPrCard(card, settings, sourceCallId, other);
}

async function deliverPrCard(card, settings, sourceCallId, other) {
  var msg = {
    // 正在发、正在开启或停止跟进时报 working:宿主才播卡内转圈(静态版会剥掉动画),
    // Agent 用 mr_card 更新结果时换回 done。
    type: 'card-update', callId: prAnchor(card), v: 2,
    state: !other && (card.stage === 'publishing' || card.pending) ? 'working' : 'done',
    html: other ? renderPrReference(card, other) : renderPrCard(card, settings), height: prCardHeight(card),
  };
  // 后续工具调用改的是之前那张卡片:带上当前调用作凭证,宿主才会重开旧卡片。
  if (sourceCallId) msg.sourceCallId = sourceCallId;
  // Resolves true when the host took the update, false when it refused it (so the caller can say so).
  try {
    var receipt = await cindy.send(msg);
    return !receipt || receipt.ok !== false;
  } catch (e) { return false; }
}

/** 挪走后留在原处的一行:PR 号和标题,提示最新状态在下方。没有按钮,点击不会落到这里。 */
function renderPrMovedStub(card) {
  var label = card.pr ? '!' + card.pr.number + ' ' + (card.pr.title || card.repo) : card.repo;
  return '<div data-ghost-placement="turn-end" data-ghost-width="full" style="display:flex;align-items:center;gap:6px;' +
    'padding:10px 14px;border:1px solid var(--border-default);border-radius:12px;color:var(--text-secondary);' +
    'font-family:Inter,system-ui,-apple-system,Segoe UI,sans-serif;font-size:13px;line-height:1.5">' +
    '<span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">' + prEsc(label) + '</span> ' +
    '<span style="flex:none">· ' + prEsc(t('prMovedBelow')) + '</span></div>';
}

/** 挪卡第一步:新位置记别名并改 anchor(卡片状态保存成功后再用 sendPrMovedStub 收口旧位置)。返回旧位置,别名写不进去时返回 null。 */
async function movePrCard(card, callId) {
  var from = prAnchor(card);
  var aliasPath = prCardPath(callId);
  delete prCardFileCache[aliasPath];
  var alias = await cindy.send({
    type: 'fs-request', root: 'data', op: 'write',
    path: aliasPath, content: JSON.stringify({ id: callId, alias: card.id }),
  });
  // 别名写不进去时不挪:新位置的按钮会找不回卡片。
  if (!alias || !alias.ok) return null;
  card.anchor = callId;
  return from;
}

/** 收口旧位置(凭这次调用重开旧卡片):supersededBy 让认得它的 Cindy 整张藏起旧卡,旧版 Cindy 和手机显示这一行提示。 */
function sendPrMovedStub(card, from, callId) {
  return Promise.resolve(cindy.send({
    type: 'card-update', callId: from, v: 2, state: 'done',
    html: renderPrMovedStub(card), height: 44, sourceCallId: callId, supersededBy: callId,
  })).catch(function () {});
}

/* ── mr_card 工具 ── */

function hasCardScheduler() {
  return !!(cindy.host && typeof cindy.host.call === 'function');
}

function formatScheduleValidationIssue(verr) {
  if (!verr || typeof verr !== 'object') return '';
  var vpath = Array.isArray(verr.path) && verr.path.length ? verr.path.join('.') + ': ' : '';
  if (verr.code === 'unrecognized_keys' && Array.isArray(verr.keys) && verr.keys.length) {
    var msg = typeof verr.message === 'string' ? verr.message : '';
    var mentionsKey = verr.keys.some(function (k) { return typeof k === 'string' && k && msg.indexOf(k) >= 0; });
    if (!mentionsKey) {
      return vpath + 'Unrecognized key' + (verr.keys.length > 1 ? 's' : '') + ': ' + verr.keys.join(', ');
    }
  }
  return verr.message ? vpath + verr.message : '';
}

async function prSchedule(tool, args) {
  var result = await cindy.host.call('cindy_scheduler', tool, Object.assign({ device: 'local' }, args));
  var block = result && result.content && result.content.find(function (item) { return item.type === 'text'; });
  var body = block && JSON.parse(block.text);
  if (!body || result.isError || body.ok !== true) {
    var code = body && (body.code || body.errorCode);
    var detail = body && (body.message || code);
    if (code && detail && detail.indexOf(code) < 0) detail = code + ': ' + detail;
    var validationErrors = body && body.data && Array.isArray(body.data.validation_errors)
      ? body.data.validation_errors
      : null;
    var verr = validationErrors && validationErrors[0];
    var verrText = formatScheduleValidationIssue(verr);
    if (verrText) {
      detail = (detail ? detail + ': ' : '') + verrText;
    }
    var err = new Error(detail || tool);
    if (code) err.errorCode = code;
    if (validationErrors) err.validationErrors = validationErrors;
    if (body && body.data && body.data.schema && typeof body.data.schema === 'object') {
      err.schema = body.data.schema;
    }
    throw err;
  }
  return body.data;
}

function mrFollowUrl(repo, number) {
  return 'https://' + String(repo).toLowerCase() + '/-/merge_requests/' + number;
}

function followUrl(card) {
  return card.pr.url.toLowerCase();
}

function mentionsPr(row, url) {
  return !!row.prTrigger && String(row.prTrigger.url).toLowerCase() === url;
}

function isFollowScheduleForUrl(row, url) {
  return !!row && row.recurring && mentionsPr(row, url) &&
    /\bMR card: [A-Za-z0-9_-]{1,64}$/.test(String(row.prompt || ''));
}

function ownedFollowSchedule(row, card) {
  return !!row && row.targetSessionId === card.sessionId && row.recurring &&
    mentionsPr(row, followUrl(card)) && String(row.prompt).endsWith('MR card: ' + card.id);
}

async function schedulesForPrRef(repo, number) {
  var url = mrFollowUrl(repo, number);
  var rows = await prSchedule('schedule_list', { query: url });
  if (!Array.isArray(rows)) throw new Error('schedule_list');
  return rows.filter(function (row) { return mentionsPr(row, url); });
}

async function schedulesForPr(card) {
  var url = followUrl(card);
  var rows = await prSchedule('schedule_list', { query: url });
  if (!Array.isArray(rows)) throw new Error('schedule_list');
  return rows.filter(function (row) { return mentionsPr(row, url); });
}

function otherTaskFollowSchedule(rows, repo, number, sessionId) {
  if (!Array.isArray(rows) || rows.length !== 1) return null;
  var row = rows[0];
  if (!row || !row.id || typeof row.targetSessionId !== 'string' || !row.targetSessionId || row.targetSessionId === sessionId) {
    return null;
  }
  if (row.status !== 'active' && row.status !== 'paused') return null;
  if (!isFollowScheduleForUrl(row, mrFollowUrl(repo, number))) return null;
  return row;
}

async function readOwnedFollowSchedule(card) {
  if (card.scheduleId) {
    var known = await prSchedule('schedule_get', { id: card.scheduleId });
    if (known && (!ownedFollowSchedule(known, card) || known.id !== card.scheduleId))
      throw new Error(t('prOwnershipUnknown'));
    if (known) return known;
  }
  // A failed start read-back may leave a real schedule without a saved ID.
  var owned = (await schedulesForPr(card)).filter(function (row) { return ownedFollowSchedule(row, card); });
  if (!owned.length) return null;
  if (owned.length !== 1 || !owned[0].id) throw new Error(t('prOwnershipUnknown'));
  var id = owned[0].id;
  var saved = await prSchedule('schedule_get', { id: id });
  if (saved && (!ownedFollowSchedule(saved, card) || saved.id !== id)) throw new Error(t('prOwnershipUnknown'));
  return saved;
}

function buildCardScheduleInput(card, model) {
  var url = followUrl(card);
  var input = {
    name: 'MR !' + card.pr.number, targetSessionId: card.sessionId,
    prompt: 'Follow ' + url + ' using the GitLab plugin in this task. Read the MR, pipeline and unresolved discussions. ' +
      'Address actionable feedback and failed checks within the task permissions. Respect the user’s merge instructions. ' +
      'Refresh mr_card with card_id after the round, including on merge or close so the card stops its schedule. MR card: ' + card.id,
    // The bound session supplies its live engine unless a model override is present.
    agentKind: model ? model.model_agent_kind : 'codex',
    recurring: true, cronExpr: '*/5 * * * *', intervalMs: 300000,
    timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
    prTrigger: { url: url, change: 'any' }, silentWhenIdle: true, notify: { desktop: true, feishu: false },
  };
  if (model) {
    input.modelAgentKind = model.model_agent_kind;
    input.model = model.model;
    input.providerId = model.provider_id;
    input.modelAgentDeviceId = model.agent_device_id || '';
    input.fastMode = model.fast_mode;
    if (model.effort) input.effort = model.effort;
    if (typeof model.model_group === 'string' && model.model_group && model.model_group.length <= 64) {
      input.modelGroup = model.model_group;
    }
  }
  return input;
}

function hasUnrecognizedScheduleKey(err, keyName) {
  var issues = err && Array.isArray(err.validationErrors) ? err.validationErrors : null;
  if (!issues || !issues.length) return false;
  var schemaProps = err && err.schema && err.schema.properties && typeof err.schema.properties === 'object'
    ? err.schema.properties
    : null;
  var schemaMissingKey = Boolean(
    schemaProps &&
    Object.keys(schemaProps).length > 0 &&
    !Object.prototype.hasOwnProperty.call(schemaProps, keyName)
  );
  for (var i = 0; i < issues.length; i++) {
    var issue = issues[i];
    if (!issue || issue.code !== 'unrecognized_keys') continue;
    if (Array.isArray(issue.keys) && issue.keys.indexOf(keyName) >= 0) return true;
    if ((!Array.isArray(issue.keys) || !issue.keys.length) && schemaMissingKey) return true;
  }
  return false;
}

function isUnsupportedScheduleModelGroup(err) {
  if (hasUnrecognizedScheduleKey(err, 'modelGroup')) return true;
  var msg = String(err && (err.message || err) || '');
  return /unrecognized key[^\n]*\bmodelGroup\b|INVALID_ARGS[^\n]*\bmodelGroup\b|\bmodelGroup\b[^\n]*(?:not supported|unsupported|unknown|unrecognized)/i.test(msg);
}

function isUnsupportedBoundPluginEngineOverride(err) {
  var issues = err && Array.isArray(err.validationErrors) ? err.validationErrors : null;
  if (issues) {
    for (var i = 0; i < issues.length; i++) {
      var issue = issues[i];
      var field = issue && Array.isArray(issue.path) && issue.path.length === 1 ? issue.path[0] : '';
      if ((field === 'modelAgentKind' || field === 'agentKind') &&
          (issue.code === 'invalid_value' || issue.code === 'invalid_enum_value')) {
        return true;
      }
    }
  }
  var msg = String(err && (err.message || err) || '');
  return /A plugin engine schedule starts a new task each run|Plugin engines run on the automation host only|Explicit scheduled model Harness requires a supported Harness and model|A plugin engine schedule must choose the plugin engine as its model|SSH automation targets must keep their current Harness|Collaborative tasks cannot switch to or from a plugin engine|This task cannot switch to or from a plugin engine|INVALID_ARGS[^\n]*\b(?:modelAgentKind|agentKind)\b|Invalid (?:enum value|option)[^\n]*\bacp\b/i.test(msg);
}

async function createCardSchedule(card, settings) {
  var model = prSettingsForAgent(effectivePrSettings(card, settings), true).follow_model;
  var input = buildCardScheduleInput(card, model);
  try {
    return { schedule: await prSchedule('schedule_create', input), usedTaskModelFallback: false };
  } catch (err) {
    var retryErr = err;
    if (input.modelGroup && isUnsupportedScheduleModelGroup(err)) {
      var existingBeforeGroupFallback = await schedulesForPr(card);
      if (existingBeforeGroupFallback.length > 0) throw err;
      var withoutGroupModel = Object.assign({}, model);
      delete withoutGroupModel.model_group;
      try {
        return {
          schedule: await prSchedule('schedule_create', buildCardScheduleInput(card, withoutGroupModel)),
          usedTaskModelFallback: false,
        };
      } catch (nextErr) {
        retryErr = nextErr;
      }
    }
    if (!model || model.model_agent_kind !== 'acp' || !isUnsupportedBoundPluginEngineOverride(retryErr)) throw retryErr;
    var existing = await schedulesForPr(card);
    if (existing.length > 0) throw retryErr;
    // Older hosts or tasks that disallow explicit bound ACP overrides still accept
    // a bound schedule without model override fields, using the task's current model.
    return { schedule: await prSchedule('schedule_create', buildCardScheduleInput(card, null)), usedTaskModelFallback: true };
  }
}

function normScheduleStr(v) {
  return typeof v === 'string' ? v : '';
}

function normFastMode(v) {
  return v === undefined || v === null || v === false || v === '' ? false : v;
}

function scheduleModelConfigSnapshot(src) {
  return {
    agentKind: normScheduleStr(src && src.agentKind) || 'codex',
    modelAgentKind: normScheduleStr(src && src.modelAgentKind),
    model: normScheduleStr(src && src.model),
    providerId: normScheduleStr(src && src.providerId),
    modelAgentDeviceId: normScheduleStr(src && src.modelAgentDeviceId),
    fastMode: normFastMode(src && src.fastMode),
    effort: normScheduleStr(src && src.effort),
    modelGroup: normScheduleStr(src && src.modelGroup),
  };
}

function sameScheduleModelConfig(a, b) {
  if (!a || !b) return false;
  return a.agentKind === b.agentKind &&
    a.modelAgentKind === b.modelAgentKind &&
    a.model === b.model &&
    a.providerId === b.providerId &&
    a.modelAgentDeviceId === b.modelAgentDeviceId &&
    a.fastMode === b.fastMode &&
    a.effort === b.effort &&
    a.modelGroup === b.modelGroup;
}

function extractCardIdFromFollowPrompt(prompt) {
  if (typeof prompt !== 'string' || !prompt) return '';
  var m = /\bMR card: ([A-Za-z0-9_-]{1,64})$/.exec(prompt);
  return m && PR_CARD_ID_RE.test(m[1]) ? m[1] : '';
}

function buildCardScheduleModelPatch(scheduleId, model, currentRow) {
  var patch = { id: scheduleId };
  if (model) {
    patch.agentKind = model.model_agent_kind;
    patch.modelAgentKind = model.model_agent_kind;
    patch.model = model.model;
    patch.providerId = model.provider_id;
    patch.modelAgentDeviceId = model.agent_device_id || '';
    patch.fastMode = model.fast_mode;
    patch.effort = model.effort || null;
    if (typeof model.model_group === 'string' && model.model_group && model.model_group.length <= 64) {
      patch.modelGroup = model.model_group;
    } else if (currentRow && currentRow.modelGroup) {
      patch.modelGroup = null;
    }
  } else {
    patch.agentKind = 'codex';
    patch.modelAgentKind = null;
    patch.model = null;
    patch.providerId = null;
    patch.modelAgentDeviceId = null;
    patch.fastMode = false;
    patch.effort = null;
    if (currentRow && currentRow.modelGroup) {
      patch.modelGroup = null;
    }
  }
  return patch;
}

async function updateCardScheduleModel(scheduleId, model, currentRow) {
  var patch = buildCardScheduleModelPatch(scheduleId, model, currentRow);
  try {
    await prSchedule('schedule_update', patch);
    return { appliedPatch: patch, usedTaskModelFallback: false };
  } catch (err) {
    var retryErr = err;
    if (Object.prototype.hasOwnProperty.call(patch, 'modelGroup') && isUnsupportedScheduleModelGroup(err)) {
      var withoutGroupPatch = Object.assign({}, patch);
      delete withoutGroupPatch.modelGroup;
      try {
        await prSchedule('schedule_update', withoutGroupPatch);
        return { appliedPatch: withoutGroupPatch, usedTaskModelFallback: false };
      } catch (nextErr) {
        retryErr = nextErr;
      }
    }
    if (!model || model.model_agent_kind !== 'acp' || !isUnsupportedBoundPluginEngineOverride(retryErr)) {
      throw retryErr;
    }
    var fallbackPatch = buildCardScheduleModelPatch(scheduleId, null, currentRow);
    var fallbackConfig = scheduleModelConfigSnapshot(Object.assign({}, fallbackPatch, { modelGroup: '' }));
    if (sameScheduleModelConfig(scheduleModelConfigSnapshot(currentRow), fallbackConfig)) {
      return { appliedPatch: fallbackPatch, usedTaskModelFallback: true };
    }
    try {
      await prSchedule('schedule_update', fallbackPatch);
      return { appliedPatch: fallbackPatch, usedTaskModelFallback: true };
    } catch (fbErr) {
      if (Object.prototype.hasOwnProperty.call(fallbackPatch, 'modelGroup') && isUnsupportedScheduleModelGroup(fbErr)) {
        var fbNoGroup = Object.assign({}, fallbackPatch);
        delete fbNoGroup.modelGroup;
        await prSchedule('schedule_update', fbNoGroup);
        return { appliedPatch: fbNoGroup, usedTaskModelFallback: true };
      }
      throw fbErr;
    }
  }
}

/** 同步所有卡片管理的活跃/暂停 MR 跟进调度到各自当前生效的跟进模型。 */
async function syncLiveFollowModelSchedules(currentCard, settings, opts) {
  if (!hasCardScheduler()) return;
  var o = opts || {};
  var onlyCurrentCard = o.onlyCurrentCard === true;
  var filterRepo = typeof o.repo === 'string' && o.repo ? o.repo.toLowerCase() : '';
  if (onlyCurrentCard && (!currentCard || !currentCard.scheduleId)) return;
  var rows = null;
  if (!onlyCurrentCard) {
    try {
      var listed = await prSchedule('schedule_list', {});
      if (Array.isArray(listed)) rows = listed;
    } catch (_) {
      rows = null;
    }
  }
  var candidates = [];
  var seenScheduleIds = {};
  var seenCardIds = {};
  var addCandidate = function (targetCard, row) {
    if (!targetCard || !row || !row.id || seenScheduleIds[row.id] || seenCardIds[targetCard.id]) return;
    if (filterRepo && String(targetCard.repo || '').toLowerCase() !== filterRepo) return;
    if (row.status !== 'active' && row.status !== 'paused') return;
    if (targetCard.stage !== 'open' || targetCard.scheduleId !== row.id || targetCard.managedFollow !== true) return;
    if (targetCard.pending || targetCard.scheduleAction || targetCard.scheduleError || targetCard.scheduleStatus === 'unverified') return;
    seenScheduleIds[row.id] = true;
    seenCardIds[targetCard.id] = true;
    candidates.push({ card: targetCard, row: row });
  };

  if (rows !== null) {
    var liveById = {};
    for (var i = 0; i < rows.length; i++) {
      var r = rows[i];
      if (r && r.id && (r.status === 'active' || r.status === 'paused')) liveById[r.id] = r;
    }
    if (currentCard && currentCard.scheduleId && liveById[currentCard.scheduleId]) {
      addCandidate(currentCard, liveById[currentCard.scheduleId]);
    }
    for (var j = 0; j < rows.length; j++) {
      var row = rows[j];
      if (!row || !row.id || seenScheduleIds[row.id] || (row.status !== 'active' && row.status !== 'paused')) continue;
      var promptCardId = extractCardIdFromFollowPrompt(row.prompt);
      if (!promptCardId || seenCardIds[promptCardId]) continue;
      if (currentCard && promptCardId === currentCard.id) {
        addCandidate(currentCard, row);
        continue;
      }
      var otherCard = null;
      try { otherCard = await readPrCard(promptCardId); } catch (_) {}
      if (otherCard) addCandidate(otherCard, row);
    }
  } else if (currentCard && currentCard.scheduleId && currentCard.managedFollow === true &&
      !currentCard.pending && !currentCard.scheduleAction && !currentCard.scheduleError &&
      currentCard.scheduleStatus !== 'unverified') {
    try {
      var singleRow = await prSchedule('schedule_get', { id: currentCard.scheduleId });
      if (singleRow) addCandidate(currentCard, singleRow);
    } catch (_) {}
  }

  if (!candidates.length) return;
  for (var k = 0; k < candidates.length; k++) {
    var targetCard = candidates[k].card;
    var liveRow = candidates[k].row;
    var defaults = targetCard.scheduleModelDefaults;
    if (!defaults || defaults.id !== liveRow.id || !ownedFollowSchedule(liveRow, targetCard)) continue;
    if (rows !== null) {
      try { liveRow = await prSchedule('schedule_get', { id: liveRow.id }); } catch (_) { continue; }
    }
    if (!liveRow || liveRow.id !== defaults.id || (liveRow.status !== 'active' && liveRow.status !== 'paused') ||
        !ownedFollowSchedule(liveRow, targetCard) ||
        !sameScheduleModelConfig(scheduleModelConfigSnapshot(liveRow), defaults)) continue;
    var model = prSettingsForAgent(effectivePrSettings(targetCard, settings), true).follow_model || null;
    var desiredPatch = buildCardScheduleModelPatch(liveRow.id, model, liveRow);
    var desiredConfig = scheduleModelConfigSnapshot(Object.assign({}, desiredPatch, {
      modelGroup: typeof desiredPatch.modelGroup === 'string' ? desiredPatch.modelGroup : '',
    }));
    if (sameScheduleModelConfig(scheduleModelConfigSnapshot(liveRow), desiredConfig)) {
      if (targetCard.followNotice && (!model || model.model_agent_kind !== 'acp')) {
        targetCard.followNotice = null;
        if (targetCard !== currentCard) await savePrCardRetry(targetCard).catch(function () {});
      }
      continue;
    }
    try {
      var updated = await updateCardScheduleModel(liveRow.id, model, liveRow);
      targetCard.scheduleModelDefaults = Object.assign({ id: liveRow.id },
        scheduleModelConfigSnapshot(Object.assign({}, liveRow, updated.appliedPatch)));
      var nextNotice = (liveRow.status === 'active' && updated.usedTaskModelFallback) ? t('prFollowModelFallback') : null;
      targetCard.followNotice = nextNotice;
      if (targetCard !== currentCard) {
        await savePrCardRetry(targetCard).catch(function () {});
      }
    } catch (_) {
      // 宿主不支持或单条调度拒绝直接改模型时跳过，不影响设置保存与其他调度同步。
    }
  }
}

// Save the intent first. After a lost receipt or a restart, look up the schedule
// before creating one. All local card operations already share the same queue.
async function syncCardSchedule(card, settings, start) {
  var prevPending = card.pending;
  var prevAction = card.scheduleAction;
  var prevManaged = card.managedFollow;
  card.pending = start ? 'follow' : 'stop';
  card.scheduleAction = start ? 'start' : 'stop';
  card.managedFollow = true;
  if (!(await savePrCard(card))) {
    card.pending = prevPending;
    card.scheduleAction = prevAction;
    card.managedFollow = prevManaged;
    card.note = t('prSaveFailed');
    return;
  }
  try {
    var rows = start ? await schedulesForPr(card) : [];
    var requestedModel = start ? prSettingsForAgent(effectivePrSettings(card, settings), true).follow_model : null;
    var usedTaskModelFallback = false;
    var createdSchedule = null;
    if (start && rows.length === 0) {
      var creationError;
      try {
        var created = await createCardSchedule(card, settings);
        createdSchedule = created && created.schedule;
        usedTaskModelFallback = Boolean(created && created.usedTaskModelFallback);
      } catch (err) { creationError = err; }
      rows = await schedulesForPr(card);
      if (!rows.length) throw creationError || new Error('schedule_create');
    }
    if (start) {
      var otherRow = otherTaskFollowSchedule(rows, card.repo, card.pr.number, card.sessionId);
      if (otherRow) {
        var peerCandidates = [];
        try { peerCandidates = await listPrCardCandidates(card.repo, card.pr.number, card.head); } catch (_) {}
        var otherOwner = await resolveLiveOtherTaskOwner(card.repo, card.pr.number, card.sessionId, peerCandidates, card, {
          rows: rows, throwOnReadError: true,
        });
        if (otherOwner) {
          card.pending = card.scheduleAction = null;
          card.managedFollow = prevManaged;
          card.scheduleError = null;
          card.followNotice = null;
          card.note = null;
          await savePrCardRetry(card);
          return { otherOwner: otherOwner };
        }
      }
      var row = rows.length === 1 && rows[0];
      if (!ownedFollowSchedule(row, card) || !row.id || (row.status !== 'active' && row.status !== 'paused')) {
        card.pending = card.scheduleAction = null;
        throw new Error(t('prOwnershipUnknown'));
      }
      var saved = await prSchedule('schedule_get', { id: row.id });
      if (!ownedFollowSchedule(saved, card) || (saved.status !== 'active' && saved.status !== 'paused') || saved.id !== row.id) throw new Error('schedule_get');
      card.scheduleId = row.id;
      if (createdSchedule && createdSchedule.id === saved.id) {
        card.scheduleModelDefaults = Object.assign({ id: saved.id }, scheduleModelConfigSnapshot(createdSchedule));
      }
      card.following = saved.status === 'active';
      card.scheduleStatus = card.following ? null : saved.status;
      card.followedEver = true;
      card.followDeclined = false;
      card.followNotice = (card.following && (usedTaskModelFallback ||
        (requestedModel && requestedModel.model_agent_kind === 'acp' && !saved.modelAgentKind && !saved.model)))
        ? t('prFollowModelFallback')
        : null;
    } else {
      var owned = await readOwnedFollowSchedule(card);
      if (owned) {
        await prSchedule('schedule_delete', { id: owned.id });
        if (await prSchedule('schedule_get', { id: owned.id })) throw new Error('schedule_delete');
      }
      card.scheduleId = null;
      delete card.scheduleModelDefaults;
      card.scheduleStatus = null;
      card.followNotice = null;
      card.following = false;
      card.followDeclined = true;
    }
    card.pending = card.scheduleAction = null;
    card.scheduleError = null;
    card.note = null;
  } catch (err) {
    card.note = t('prScheduleFailed', { detail: String(err.message || err).slice(0, 160) });
    card.scheduleError = card.note;
    card.followNotice = null;
    // Stop stays pending until absence is verified, including when the delete receipt is lost.
    if (start) {
      try {
        var remaining = await schedulesForPr(card);
        if (!remaining.some(function (row) { return ownedFollowSchedule(row, card); })) {
          card.pending = card.scheduleAction = null;
        }
      } catch (_) {}
    }
  }
  await savePrCardRetry(card);
}

async function prCardTool(args, callId) {
  var a = args && typeof args === 'object' ? args : {};
  var sessionId = a.session_context && a.session_context.session_id;
  if (typeof sessionId !== 'string' || !sessionId) return fail(t('prOwnershipUnknown'));
  var repo = '';
  if (a.project_path) {
    if (typeof a.project_path !== 'string' || !PR_REPO_RE.test(a.project_path) ||
        a.project_path.split('/').some(function (part) { return part === '.' || part === '..'; })) return fail(t('prNeedRepo'));
    var connection = await resolveInstance(a);
    if (connection.err) return fail(connection.err);
    repo = connection.host + '/' + a.project_path;
  }
  var cardId = a.card_id !== undefined && a.card_id !== null && a.card_id !== '' ? String(a.card_id) : '';
  if (cardId && !PR_CARD_ID_RE.test(cardId)) return fail(t('prBadCardId'));

  var notes = [];
  var card = cardId ? await readPrCard(cardId) : null;
  if (cardId && !card) notes.push(t('prCardNotFound'));
  var updating = Boolean(card);
  var ref = null;
  if (a.mr !== undefined && a.mr !== null && a.mr !== '') {
    // 只给编号时,仓库取参数或卡片上记的那个。
    ref = parsePrRef(a.mr, repo || (card ? card.repo : ''));
    if (!ref || (repo && ref.repo.toLowerCase() !== repo.toLowerCase())) return fail(t('prBadPr'));
  }
  if (card && card.sessionId && card.sessionId !== sessionId) {
    if (!ref && card.pr) ref = { repo: card.repo, number: card.pr.number };
    if (!repo) repo = card.repo;
    card = null;
    updating = false;
  }
  if (card && repo && card.repo.toLowerCase() !== repo.toLowerCase()) return fail(t('prBadCardId'));
  if (card && ref && card.pr && (card.repo.toLowerCase() !== ref.repo.toLowerCase() || card.pr.number !== ref.number)) {
    return fail(t('prBadCardId'));
  }
  var targetRepo = ref ? ref.repo : repo || (card && card.repo) || '';
  var targetNumber = ref ? ref.number : card && card.pr ? card.pr.number : null;
  var targetHead = prText(a.head) || (card && card.head);
  var stateOp = a.claim_follow === true || typeof a.following === 'boolean';
  var candidates = targetRepo ? await listPrCardCandidates(targetRepo, targetNumber, targetHead) : [];
  var owner = selectPrCardOwner(candidates, card && card.id, sessionId, false);
  var hasPeerCard = candidates.some(function (c) { return c.sessionId && c.sessionId !== sessionId; });
  var checkedLiveOwner = false;
  if ((!owner || !prFollowActive(owner)) && targetRepo && targetNumber &&
      (hasPeerCard || a.claim_follow === true ||
       (owner && owner.sessionId === sessionId && Boolean(owner.scheduleError)))) {
    checkedLiveOwner = true;
    var earlyLiveOwner = await resolveLiveOtherTaskOwner(targetRepo, targetNumber, sessionId, candidates, owner || card);
    if (earlyLiveOwner) owner = earlyLiveOwner;
  }
  if (owner) {
    if (!owner.sessionId && (!card || card.id !== owner.id)) return fail(t('prOwnershipUnknown'));
    if (owner.sessionId && owner.sessionId !== sessionId) {
      // Reuse a local card even when a different task currently holds the follow-up.
      var local = card || selectPrCardOwner(candidates, null, sessionId, true);
      return prOtherTask(owner, callId, sessionId, local, a.to_latest === true, stateOp);
    }
    card = owner;
    updating = true;
  }
  if (card && !card.pr && ref && card.repo.toLowerCase() !== ref.repo.toLowerCase()) return fail(t('prBadCardId'));
  if (!card) {
    if (!repo && !ref) return fail(t('prNeedRepo'));
    if (!ref && !prText(a.head)) return fail(t('prNeedHead'));
    card = newPrCard(callId, repo);
  }
  card.sessionId = sessionId;
  if (ref) card.repo = ref.repo;
  else if (repo) card.repo = repo;
  if (prText(a.head)) card.head = prText(a.head);
  if (prText(a.base)) card.base = prText(a.base);
  if (a.commits !== undefined) card.commits = prCount(a.commits);
  if (a.files !== undefined) card.files = prFiles(a.files);
  if (a.files_total !== undefined) card.filesTotal = prCount(a.files_total);
  if (typeof a.renamed === 'boolean') {
    card.renamed = a.renamed;
  }
  card.note = card.scheduleError || null;

  var wasDraft = Boolean(card.pr && card.pr.draft);
  var number = ref ? ref.number : card.pr ? card.pr.number : null;
  var publishedHereBefore = card.publishedHere;
  if (number) {
    var status = await fetchPrStatus(card.repo, number, callId);
    if (status.err) {
      // 读不到这条 PR 的状态又没有旧快照时不凭空画一张「开放、非草稿」的卡:状态未知,让 Agent 稍后重试。
      if (!card.pr || card.pr.number !== number) return fail(t('prFetchFailed', { detail: status.err }));
      notes.push(t('prFetchFailed', { detail: status.err }));
    }
    updatePrMergeStatus(card, status);
    if (status.pr) {
      card.readyUncertain = false;
      // The PR was read: a 'ready' left by a mark-ready flow whose last save was lost is over (nothing runs concurrently).
      if (card.pending === 'ready') card.pending = null;
    }
    card.stage = card.pr.state === 'merged' ? 'merged' : card.pr.state === 'closed' ? 'closed' : 'open';
    card.queued = false;
    if (ref && a.published === true) card.publishedHere = true;
  } else if (card.stage === 'publishing') {
    // 发布没成功,Agent 不带 pr 再调一次:卡片回到询问。
    card.stage = 'ask';
  }

  var canFollow = prCanFollow(card);
  var stopSchedule = prShouldStopSchedule(card, !!status && !status.err);
  var hadBoundSchedule = Boolean(card.scheduleId);
  if (card.stage !== 'open' && !card.scheduleAction && !stopSchedule) card.pending = null;
  if (!stopSchedule && card.scheduleId && hasCardScheduler() && !card.scheduleAction) {
    try {
      var currentSchedule = await prSchedule('schedule_get', { id: card.scheduleId });
      if (currentSchedule && !ownedFollowSchedule(currentSchedule, card))
        return fail(t('prScheduleFailed', { detail: t('prOwnershipUnknown') }));
      if (currentSchedule && a.following === false) return fail(t('prScheduleFailed', { detail: currentSchedule.status }));
      if (currentSchedule && a.following === true && currentSchedule.status !== 'active')
        return fail(t('prScheduleFailed', { detail: currentSchedule.status }));
      card.following = !!currentSchedule && currentSchedule.status === 'active';
      card.scheduleStatus = currentSchedule && !card.following ? currentSchedule.status : null;
      if (!card.following || (currentSchedule && currentSchedule.modelAgentKind)) card.followNotice = null;
      if (!currentSchedule) {
        card.scheduleId = null;
        delete card.scheduleModelDefaults;
        if (a.following === true) return fail(t('prScheduleFailed', { detail: 'schedule_get' }));
      }
    } catch (err) { return fail(t('prScheduleFailed', { detail: String(err.message || err) })); }
  }
  if (!stopSchedule && hasCardScheduler() && typeof a.following === 'boolean' &&
      (card.scheduleAction || (a.following && !card.scheduleId))) {
    return fail(t('prScheduleFailed', { detail: 'schedule_get' }));
  }
  var wasPendingStop = card.pending === 'stop';
  var hadFollowedBefore = Boolean(card.followedEver || card.following);
  if (!stopSchedule && typeof a.following === 'boolean') {
    card.following = a.following;
    card.scheduleAction = null;
    if (!a.following) {
      card.scheduleId = card.scheduleStatus = null;
      delete card.scheduleModelDefaults;
      card.followNotice = null;
    }
    if (a.following) {
      card.followedEver = true;
      card.followDeclined = false;
    } else if (wasPendingStop || hadFollowedBefore) {
      card.followDeclined = true;
    }
    if (card.pending === 'follow' || card.pending === 'stop') card.pending = null;
  }

  // A claim is permission to create a schedule, not a report that one already exists.
  // Keep stop reservations until deletion is confirmed; contradictory requests never reacquire.
  var prFresh = Boolean(status && !status.err);
  var pendingBefore = card.pending;
  if (prFresh && a.claim_follow === true && a.following !== false && canFollow && !card.scheduleAction &&
      card.pending !== 'stop' && !card.following && !card.scheduleId) {
    card.pending = 'follow';
  }

  var settings = await readPrSettings();
  var todo = [];
  var nativeStart = false;
  var settingsAppliedBefore = card.settingsApplied;
  var readyFollowPendingBefore = Boolean(card.readyFollowPending);
  var readyAfterPublish = updating && prFresh && wasDraft &&
    Boolean(card.pr && !card.pr.draft) && card.publishedHere === true && !card.followedEver && !card.followDeclined;
  if (!canFollow || wasPendingStop || card.followedEver || card.followDeclined) {
    card.readyFollowPending = false;
  } else if (readyAfterPublish && settings.unreadable) {
    card.readyFollowPending = true;
  }
  var applyPublishedSettings = card.publishedHere === true && card.stage === 'open' && !card.settingsApplied;
  var needReadyFollow = canFollow && !applyPublishedSettings &&
    (readyAfterPublish || card.readyFollowPending === true) && !card.followedEver && !card.followDeclined;
  if ((applyPublishedSettings || needReadyFollow) && prFresh && settings.unreadable) {
    // Unreadable settings are not "all off": keep the one-time to-do list for the next call.
    notes.push(t('prSettingsLater'));
  }
  var eff = effectivePrSettings(card, settings);
  var hasTagsForPublish = Boolean(a.session_context && a.session_context.has_tags === true);
  if (applyPublishedSettings && prFresh && !settings.unreadable) {
    card.settingsApplied = true;
    card.renameRequested = eff.autoRename && !hasTagsForPublish;
    if (prShouldAutoFollow(card, settings) && !wasPendingStop) {
      card.pending = 'follow';
      nativeStart = hasCardScheduler();
      if (!nativeStart) todo.push(t('prTodoFollow', { url: card.pr.url }));
    }
  } else if (needReadyFollow && prFresh && !settings.unreadable) {
    card.readyFollowPending = false;
    if (prShouldAutoFollow(card, settings) && !wasPendingStop) {
      card.pending = 'follow';
      nativeStart = Boolean(card.publishedHere) && hasCardScheduler();
      if (!nativeStart) todo.push(t('prTodoFollow', { url: card.pr.url }));
    }
  }

  if (card.renameRequested && !card.renamed && !hasTagsForPublish && card.stage === 'open' && !settings.unreadable && eff.autoRename) {
    var renameTodo = t('prTodoRename', { title: prTaskTitle(card) });
    if (!(a.session_context && typeof a.session_context.has_tags === 'boolean')) {
      renameTodo += t('prTodoRenameTagGuard');
    }
    todo.push(renameTodo);
  }

  if (stopSchedule) {
    await syncCardSchedule(card, settings, false);
  } else if (hasCardScheduler() && (nativeStart || card.scheduleAction === 'start')) {
    if (settings.unreadable || status.err) {
      card.note = settings.unreadable ? t('prSettingsUnreadable') : t('prFetchFailed', { detail: status.err });
      notes.push(card.note);
      card.scheduleAction = 'start';
    } else if (canFollow) {
      var syncResult = await syncCardSchedule(card, settings, true);
      if (syncResult && syncResult.otherOwner) {
        if (publishedHereBefore === undefined) delete card.publishedHere; else card.publishedHere = publishedHereBefore;
        return prOtherTask(syncResult.otherOwner, callId, sessionId, updating ? card : null, a.to_latest === true, stateOp, status);
      }
    }
  } else if (!checkedLiveOwner && !hadBoundSchedule && status && !status.err && canFollow && !prFollowActive(card) &&
      !card.scheduleAction && !card.followDeclined && typeof a.following !== 'boolean') {
    checkedLiveOwner = true;
    var openLiveOwner = await resolveLiveOtherTaskOwner(card.repo, card.pr.number, sessionId, candidates, card);
    if (openLiveOwner) {
      if (publishedHereBefore === undefined) delete card.publishedHere; else card.publishedHere = publishedHereBefore;
      return prOtherTask(openLiveOwner, callId, sessionId, updating ? card : null, a.to_latest === true, stateOp, status);
    }
  }
  if (card.stage !== 'open') card.followNotice = null;
  var activeFollowNotice = card.stage === 'open' && card.following ? card.followNotice : null;
  if (activeFollowNotice && !notes.includes(activeFollowNotice)) notes.push(activeFollowNotice);
  if (card.note && !notes.includes(card.note)) notes.push(card.note);
  var movedFrom = updating && a.to_latest === true && prAnchor(card) !== callId ? await movePrCard(card, callId) : null;
  // 状态没存上时按钮点了找不到记录:不显示卡片,让 Agent 稍后重试。
  if (!(await savePrCard(card))) return fail(t('prSaveFailed'));
  if (movedFrom) await sendPrMovedStub(card, movedFrom, callId);
  var delivered = await sendPrCard(card, settings, updating && !movedFrom ? callId : null);
  if (!updating) await prunePrCards();
  // The state is saved but the card did not reach the conversation: do not report a card the user cannot see.
  if (!delivered && !stateOp && !nativeStart && !card.managedFollow) {
    // The retry must produce the same to-do list again, so the one-time settings are not used up by this call.
    // No permission to follow was handed out either, so a reservation added by this call must not keep other tasks out.
    var released = card.pending !== pendingBefore;
    if (released) card.pending = pendingBefore;
    var nextReadyPending = needReadyFollow ? true : readyFollowPendingBefore;
    var readyRestored = Boolean(card.readyFollowPending) !== nextReadyPending;
    if (readyRestored) card.readyFollowPending = nextReadyPending;
    if (card.settingsApplied !== settingsAppliedBefore || released || readyRestored) {
      card.settingsApplied = settingsAppliedBefore;
      await savePrCardRetry(card);
    }
    return fail(t('prCardNotDelivered'));
  }

  var effReceipt = effectivePrSettings(card, settings);
  var result = {
    card_id: card.id,
    stage: card.stage === 'open' && card.pr.draft ? 'draft' : card.stage,
    settings: prSettingsForAgent(effReceipt, effReceipt.autoFollow),
  };
  if (nativeStart || card.scheduleId || card.scheduleAction || card.managedFollow) {
    if (card.scheduleAction) result.follow_state = 'unverified';
    else if (card.following) result.follow_state = 'active';
    else if (card.scheduleStatus === 'paused') result.follow_state = 'paused';
    else result.follow_state = card.scheduleError ? 'failed' : 'stopped';
  }
  if (activeFollowNotice) result.follow_model_fallback = true;
  if (!delivered) { result.card_shown = false; notes.push(t('prCardNotShown')); }
  if (a.claim_follow === true) result.follow_claimed = prFresh && a.following !== false && canFollow &&
    !card.scheduleAction && !card.scheduleId && card.pending === 'follow';
  if (card.pr) {
    result.mr = { number: card.pr.number, title: card.pr.title, url: card.pr.url, state: card.pr.state, draft: card.pr.draft };
  }
  if (todo.length) {
    result.todo = todo;
    result.next = t('prNextApply');
  } else {
    result.next = card.stage === 'ask' ? t('prNextAsk') : t('prNextUpdated');
  }
  if (notes.length) result.note = notes.join(' ');
  return { ok: true, result: result };
}

/* ── 卡片按钮 ── */

var PR_AGENT_ACTIONS = {
  'pr:publish': function (card) { return card.stage === 'ask'; },
  'pr:draft': function (card) { return card.stage === 'ask'; },
  'pr:follow': function (card) { return prCanStartFollow(card) && !card.pending; },
  'pr:stop': function (card) { return card.stage === 'open' && (card.following || card.scheduleId) && !card.pending; },
};

/**
 * 把点击交给本任务的 Agent。返回 ok=true 已交出;ok=false 未交出;
 * unknown=true 宿主没给明确结果(可能已交出),卡片据此提示用户先看对话、别重复点。
 */
async function handOffPr(card, action, settings, msg, taskUrl) {
  if (!msg.userActionToken || !cindy.agent || typeof cindy.agent.run !== 'function') return { ok: false };
  var url = card.pr ? card.pr.url : '';
  var text;
  if (action === 'pr:publish') text = t('prClickPublish');
  else if (action === 'pr:draft') text = t('prClickPublishDraft');
  else if (action === 'pr:follow') text = msg.afterReady ? t('prReadyFollow', { url: url }) : t('prClickFollow', { url: url });
  else if (action === 'pr:open-task') text = t('prClickOpenTask', { url: taskUrl });
  else text = t('prClickStop', { url: url });
  var event = Object.assign({ card_id: card.id, action: action.slice(3) }, mrApiArgs(card.repo, card.pr && card.pr.number));
  if (action === 'pr:open-task') event.task_url = taskUrl;
  var eff = effectivePrSettings(card, settings);
  if (card.pr) {
    event.mr_number = card.pr.number;
    event.mr_url = url;
    // 插件替用户把草稿转了正式:告诉 Agent,免得它以为是用户在 GitLab 上改的。
    if (card.markedReady) event.marked_ready_on_card = true;
    if (action === 'pr:follow' && eff.followModel) event.follow_model = prSettingsForAgent(eff, true).follow_model;
  } else {
    event.head = card.head;
    if (card.base) event.base = card.base;
    event.settings = prSettingsForAgent(eff, eff.autoFollow && action === 'pr:publish');
  }
  var r;
  try {
    r = await cindy.agent.run({
      mode: 'continue',
      userActionToken: msg.userActionToken,
      promptTemplate: PR_TRIGGER + '{{user_message}}\n{{event_json}}',
      userMessage: text,
      event: event,
    });
  } catch (e) {
    return { ok: false, unknown: true };
  }
  if (r && r.ok === true) return { ok: true, queued: r.disposition === 'queued' };
  return r && r.ok === false ? { ok: false } : { ok: false, unknown: true };
}

/**
 * 草稿转正式:插件直接调 GitLab,不经过 Agent。成功后按卡片设置决定是否把跟进交给 Agent。
 * 写操作失败时重读一次状态,以 GitLab 上的实际结果为准(请求可能已生效、只是回包丢了)。
 */
async function markPrReady(card, settings, msg) {
  var progress = { sent: false, rejected: false, handedOff: false };
  try {
    await markPrReadyInner(card, settings, msg, progress);
  } catch (e) {
    // An exception after the write went out (network, re-read, save) says nothing about whether GitLab did it.
    // If the follow-up was already handed to the agent, the card stays in that in-progress state.
    card.pending = progress.handedOff ? 'follow' : null;
    card.readyUncertain = !progress.handedOff && progress.sent && !progress.rejected;
    card.note = progress.handedOff ? t('prHandedOffSaveFailed') : progress.sent && !progress.rejected
      ? t('prReadyUnknown')
      : t('prReadyFailed', { detail: String(e && e.message ? e.message : e).slice(0, 160) });
    try { await savePrCard(card); } catch (e2) { /* the card is redrawn below either way */ }
    await sendPrCard(card, settings, null);
  }
}

async function markPrReadyInner(card, settings, msg, progress) {
  card.pending = 'ready';
  // 记不下「进行中」就不发外部写操作:之后无从核对结果。
  if (!(await savePrCard(card))) {
    card.pending = null;
    card.note = t('prSaveFailed');
    await sendPrCard(card, settings, null);
    return;
  }
  await sendPrCard(card, settings, null);
  var current = await fetchPrStatus(card.repo, card.pr.number);
  var err = current.err;
  var confirmedReady = current.pr && !current.pr.draft;
  var sent = false, rejected = false;
  if (current.pr && current.pr.state === 'open' && current.pr.draft) {
    // GitLab's quick action edits the draft flag server-side, preserving concurrent title edits.
    var args = mrApiArgs(card.repo, card.pr.number);
    args.body = '/ready';
    sent = progress.sent = true;
    var mutation = await OPS.add_merge_request_comment.run(args);
    err = mutation.err;
  }
  var fresh = await fetchPrStatus(card.repo, card.pr.number);
  if (fresh.pr) {
    card.pr = fresh.pr;
    card.stage = card.pr.state === 'merged' ? 'merged' : card.pr.state === 'closed' ? 'closed' : 'open';
  } else if (confirmedReady) {
    // 重读失败,但写请求的回包已经确认转成了正式:按回包记下,不沿用旧的草稿快照。
    card.pr.draft = false;
  }
  card.pending = null;
  card.readyUncertain = false;
  if (!card.pr.draft) card.markedReady = true;
  var otherOwner = null;
  if (card.pr.draft) {
    // 重读到的状态才算准;读不到时,写请求发出过又没被服务端明确拒绝就是不确定,要用户先核对。
    var uncertain = !fresh.pr && sent && !rejected;
    // Not sure whether GitLab did it: no button to press again until the PR has been read successfully.
    card.readyUncertain = uncertain;
    card.note = uncertain
      ? t('prReadyUnknown')
      : t('prReadyFailed', { detail: String(err || fresh.err || '').slice(0, 160) });
  } else if (card.stage === 'open' && !card.followDeclined && !card.followedEver && (settings.unreadable || (effectivePrSettings(card, settings).autoFollow && !fresh.pr))) {
    card.readyFollowPending = true;
    card.note = !fresh.pr ? t('prFetchFailed', { detail: fresh.err || '' }) : t('prSettingsLater');
  } else if (prShouldAutoFollow(card, settings) && card.publishedHere && hasCardScheduler()) {
    var readySync = await syncCardSchedule(card, settings, true);
    if (readySync && readySync.otherOwner) otherOwner = readySync.otherOwner;
  } else if (prShouldAutoFollow(card, settings)) {
    // Record "following is starting" before handing it to the agent, as the first step does for "ready":
    // if that cannot be saved, nothing is sent, so a later click can never send it a second time.
    card.pending = 'follow';
    if (!(await savePrCard(card))) {
      card.pending = null;
      card.note = t('prSaveFailed');
    } else {
      var handoff = await handOffPr(card, 'pr:follow', settings, Object.assign({}, msg, { afterReady: true }));
      // An unclear result may still have been delivered: treat it as handed off, never as "not sent".
      progress.handedOff = handoff.ok || handoff.unknown === true;
      if (!progress.handedOff) {
        // A clear refusal: the saved 'follow' is wrong now, so write it back before anything else can fail.
        card.pending = null;
        await savePrCardRetry(card);
      }
      if (handoff.unknown) card.note = t('prHandoffUnknown');
      else if (!handoff.ok) card.note = t('prHandoffFailed');
    }
  }
  if (!(await savePrCard(card))) {
    // The record may still say 'ready' or 'follow'. 'ready' is stale (nothing runs concurrently) and is refreshed
    // from GitLab at the next click or update; a 'follow' that was handed off is cleared by the agent's update.
    card.note = t('prSaveFailed');
  }
  if (otherOwner) await deliverPrCard(card, settings, null, otherOwner);
  else await sendPrCard(card, settings, null);
}

var PR_BOOL_SETTING_KEYS = { autoRename: 1, autoFollow: 1, autoArchive: 1 };
var PR_RESETTABLE_KEYS = { autoFollow: 1, autoRename: 1, autoArchive: 1, followModel: 1 };

async function applyScopedBoolSetting(card, settings, scope, key, value) {
  var nextVal = Boolean(value);
  if (scope === 'pr') {
    setCardOverrideKey(card, settings, key, nextVal);
    return settings;
  }
  if (scope === 'repo' && card && card.repo) {
    var repoKey = String(card.repo).toLowerCase();
    return writePrSettings(function (next) {
      setRepoOverrideKey(next, repoKey, key, nextVal);
    });
  }
  return writePrSettings(function (next) {
    next[key] = nextVal;
  });
}

async function applyScopedModelTask(card, settings, scope) {
  if (scope === 'pr') {
    setCardOverrideKey(card, settings, 'followModel', null);
    await syncLiveFollowModelSchedules(card, settings, { onlyCurrentCard: true });
    return settings;
  }
  if (scope === 'repo' && card && card.repo) {
    var repoKey = String(card.repo).toLowerCase();
    var savedRepo = await writePrSettings(function (next) {
      setRepoOverrideKey(next, repoKey, 'followModel', null);
    });
    await syncLiveFollowModelSchedules(card, savedRepo, { repo: repoKey });
    return savedRepo;
  }
  var savedGlobal = await writePrSettings(function (next) {
    next.followModel = null;
  });
  await syncLiveFollowModelSchedules(card, savedGlobal);
  return savedGlobal;
}

async function applyScopedResetKey(card, settings, scope, key) {
  if (scope === 'global' || !PR_RESETTABLE_KEYS[key]) return settings;
  if (scope === 'pr') {
    if (card.overrides && Object.prototype.hasOwnProperty.call(card.overrides, key)) {
      delete card.overrides[key];
      cleanPrCardOverrides(card);
      if (key === 'followModel') await syncLiveFollowModelSchedules(card, settings, { onlyCurrentCard: true });
    }
    return settings;
  }
  if (scope === 'repo' && card && card.repo) {
    var repoKey = String(card.repo).toLowerCase();
    var hadKey = Boolean(settings.repoOverrides && settings.repoOverrides[repoKey] && Object.prototype.hasOwnProperty.call(settings.repoOverrides[repoKey], key));
    if (hadKey) {
      settings = await writePrSettings(function (next) {
        if (next.repoOverrides && next.repoOverrides[repoKey]) {
          delete next.repoOverrides[repoKey][key];
          if (Object.keys(next.repoOverrides[repoKey]).length === 0) delete next.repoOverrides[repoKey];
        }
      });
      if (key === 'followModel') {
        await syncLiveFollowModelSchedules(card, settings, { repo: repoKey });
      }
    }
  }
  return settings;
}

async function applyScopedResetAll(card, settings, scope) {
  if (scope === 'global') return settings;
  var keys = prScopeKeysForCard(card, scope);
  if (scope === 'pr') {
    var hadModel = Boolean(card.overrides && Object.prototype.hasOwnProperty.call(card.overrides, 'followModel') && keys.indexOf('followModel') >= 0);
    if (card.overrides) {
      for (var i = 0; i < keys.length; i++) delete card.overrides[keys[i]];
      cleanPrCardOverrides(card);
    }
    if (hadModel) await syncLiveFollowModelSchedules(card, settings, { onlyCurrentCard: true });
    return settings;
  }
  if (scope === 'repo' && card && card.repo) {
    var repoKey = String(card.repo).toLowerCase();
    var repoOv = settings.repoOverrides && settings.repoOverrides[repoKey];
    if (!repoOv) return settings;
    var hadRepoModel = Object.prototype.hasOwnProperty.call(repoOv, 'followModel');
    settings = await writePrSettings(function (next) {
      if (next.repoOverrides) delete next.repoOverrides[repoKey];
    });
    if (hadRepoModel) {
      await syncLiveFollowModelSchedules(card, settings, { repo: repoKey });
    }
  }
  return settings;
}

async function prCardAction(msg) {
  var id = String(msg.callId || '');
  if (!PR_CARD_ID_RE.test(id)) return;
  var initial = await Promise.all([readPrCard(id), readPrSettings()]);
  var card = initial[0];
  var settings = initial[1];
  if (!card) return;
  if (card.sessionId && card.sessionId !== msg.sessionId) return;
  var action = String(msg.actionId || '');
  var candidates = card.repo ? await listPrCardCandidates(card.repo, card.pr && card.pr.number, card.head) : [];
  var active = selectPrCardOwner(candidates, card.id, card.sessionId, false);
  if ((!active || !prFollowActive(active)) && card.pr &&
      (action === 'pr:follow' || action === 'pr:open-task' || action === 'pr:ready')) {
    var liveOther = await resolveLiveOtherTaskOwner(card.repo, card.pr.number, card.sessionId, candidates, card);
    if (liveOther) active = liveOther;
  }
  if (active && (prFollowActive(active) || active.scheduleId) && active.sessionId && active.sessionId !== card.sessionId) {
    var clearedLocalError = false;
    if (card.scheduleError || card.followNotice || card.pending || card.scheduleAction || card.settingsOpen) {
      card.pending = null;
      card.scheduleAction = null;
      card.settingsOpen = false;
      card.scheduleError = null;
      card.followNotice = null;
      card.note = null;
      clearedLocalError = true;
    }
    // Legacy clients use the existing click handoff to provide a normal task link.
    // Re-resolve the active task at click time; never start/stop or transfer follow-up.
    if (action === 'pr:open-task' && active.sessionId) {
      var navigation = await handOffPr(card, action, settings, msg, 'cindy://session/' + encodeURIComponent(active.sessionId));
      card.note = navigation.unknown ? t('prHandoffUnknown') : navigation.ok ? null : t('prHandoffFailed');
      await savePrCard(card);
    } else if (clearedLocalError) {
      await savePrCard(card);
    }
    await deliverPrCard(card, settings, null, active);
    return;
  }
  if (action.startsWith('pr:merge')) return prMergeAction(card, settings, msg, action);
  // Card actions run one at a time, so a mark-ready flow cannot be running now: a 'ready' left in the record
  // means its final save was lost. Read the PR again to find the real state before acting.
  if (card.pending === 'ready' && card.pr) {
    var current = await fetchPrStatus(card.repo, card.pr.number);
    if (current.pr) {
      card.pr = current.pr;
      card.stage = card.pr.state === 'merged' ? 'merged' : card.pr.state === 'closed' ? 'closed' : 'open';
      card.pending = null;
      card.readyUncertain = false;
    }
  }
  card.note = null;
  var scope = prCardActiveScope(card);
  var handedOff = false;
  var nextUpdateAt = 0;
  if (action === 'prui:settings' && prHasSettings(card)) {
    card.settingsOpen = !card.settingsOpen;
  } else if (action === 'prset:scope:pr' || action === 'prset:scope:repo' || action === 'prset:scope:global') {
    var nextScope = action.slice('prset:scope:'.length);
    if (nextScope !== 'repo' || card.repo) card.settingsScope = nextScope;
  } else if (action === 'prset:resetAll') {
    try {
      settings = await applyScopedResetAll(card, settings, scope);
    } catch (e) {
      card.note = t('prSettingFailed');
    }
  } else if (action.indexOf('prset:reset:') === 0) {
    try {
      settings = await applyScopedResetKey(card, settings, scope, action.slice('prset:reset:'.length));
    } catch (e) {
      card.note = t('prSettingFailed');
    }
  } else if (action === 'prset:rename' || action === 'prset:follow' || action === 'prset:archive') {
    try {
      var settingKey = action === 'prset:rename' ? 'autoRename' : action === 'prset:follow' ? 'autoFollow' : 'autoArchive';
      var curBool = resolvePrSetting(card, settings, scope, settingKey).value;
      settings = await applyScopedBoolSetting(card, settings, scope, settingKey, !curBool);
    } catch (e) {
      card.note = t('prSettingFailed');
    }
  } else if ((action === 'prset:model' || action === 'prset:modelPick') && msg.modelSelection) {
    // 新版宿主在卡内下拉框里已选好(并核对过可用),按当前生效范围写入并同步受影响调度。
    try {
      var chosen = await savePrFollowModelForScope(card, settings, scope, msg.modelSelection);
      settings = chosen.settings;
      if (chosen.error) card.note = t('prFollowModelFailed', { detail: chosen.error });
    } catch (e) {
      card.note = t('prSettingFailed');
    }
  } else if (action === 'prset:model' && resolvePrSetting(card, settings, scope, 'followModel').value) {
    // 兼容旧卡片按钮:已经是「指定模型」时不重复打开选择器。
  } else if (action === 'prset:model' && settings.lastFollowModel) {
    try {
      var reused = await savePrFollowModelForScope(card, settings, scope, settings.lastFollowModel.route);
      settings = reused.settings;
    } catch (e) {
      card.note = t('prSettingFailed');
    }
  } else if ((action === 'prset:model' || action === 'prset:modelPick') && typeof cindy.pickModel === 'function') {
    try {
      var picked = await pickPrFollowModel(card, settings, scope, msg);
      settings = picked.settings;
      if (picked.error) card.note = t('prFollowModelFailed', { detail: String(picked.error).slice(0, 120) });
    } catch (e) {
      card.note = t('prSettingFailed');
    }
  } else if (action === 'prset:modelTask') {
    try {
      settings = await applyScopedModelTask(card, settings, scope);
    } catch (e) {
      card.note = t('prSettingFailed');
    }
  } else if (action === 'pr:ready' && card.stage === 'open' && card.pr.draft && !card.following && !card.pending && !card.readyUncertain) {
    await markPrReady(card, settings, msg);
    return;
  } else if (msg.userActionToken && hasCardScheduler() && (action === 'pr:follow' ||
      action === 'pr:stop' && card.scheduleId) && PR_AGENT_ACTIONS[action](card)) {
    if (settings.unreadable && action === 'pr:follow') card.note = t('prSettingsUnreadable');
    else if (action === 'pr:stop') await syncCardSchedule(card, settings, false);
    else {
      var latest = await fetchPrStatus(card.repo, card.pr.number);
      if (latest.err) card.note = t('prFetchFailed', { detail: latest.err });
      else {
        card.pr = latest.pr;
        card.stage = latest.pr.state;
        if (prCanFollow(card)) {
          var followSync = await syncCardSchedule(card, settings, true);
          if (followSync && followSync.otherOwner) {
            await deliverPrCard(card, settings, null, followSync.otherOwner);
            return;
          }
        }
      }
    }
  } else if (PR_AGENT_ACTIONS[action] && PR_AGENT_ACTIONS[action](card)) {
    var publishing = action === 'pr:publish' || action === 'pr:draft';
    if ((publishing || action === 'pr:follow') && settings.unreadable) {
      // The settings (and the chosen follow model) travel with the request; sending "everything off" for a read
      // that failed would be wrong.
      card.note = t('prSettingsUnreadable');
    } else {
      // Record the in-progress state before handing the click to the agent: if it cannot be saved nothing is sent,
      // and if the handoff then goes through and a later save is lost, the record already blocks a second send.
      var before = { stage: card.stage, publishingDraft: card.publishingDraft, queued: card.queued, settingsOpen: card.settingsOpen, pending: card.pending };
      var restoreCard = function () { Object.assign(card, before); };
      if (publishing) {
        card.stage = 'publishing';
        card.publishingDraft = action === 'pr:draft';
        card.settingsOpen = false;
      } else {
        card.pending = action === 'pr:follow' ? 'follow' : 'stop';
      }
      if (!(await savePrCard(card))) {
        restoreCard();
        card.note = t('prSaveFailed');
      } else {
        // The phone's delivery receipt only covers dispatch to this plugin. Show the saved
        // state while the task is waking up. Ownership was checked in this serialized action.
        if (publishing && await deliverPrCard(card, settings, null, null)) {
          // The host accepts one update per second on the same click.
          nextUpdateAt = Date.now() + 1000;
        }
        var handoff = await handOffPr(card, action, settings, msg);
        // An unclear result (the call threw, or no verdict) may still have reached the agent: keep the in-progress
        // state with its note, so the same action cannot be sent twice. Only a clear refusal restores the buttons.
        handedOff = handoff.ok || handoff.unknown === true;
        if (!handedOff) {
          restoreCard();
          await savePrCardRetry(card);
        } else if (publishing) {
          card.queued = handoff.queued === true;
        }
        if (handoff.unknown) card.note = t('prHandoffUnknown');
        else if (!handoff.ok) card.note = t('prHandoffFailed');
      }
    }
  }
  var recorded = await savePrCard(card);
  // A normal handoff leaves the working card exactly as shown.
  if (recorded && nextUpdateAt && handedOff && !card.queued && !card.note) return;
  var wait = nextUpdateAt - Date.now();
  if (wait > 0) await new Promise(function (resolve) { setTimeout(resolve, wait); });
  if (!recorded) {
    if (handedOff) {
      // 点击已经交给 Agent:卡片不能退回有按钮的旧状态,否则用户会把同一件事再派一遍。
      // 画交出后的进行中状态(没有操作按钮)并提示先看对话;Agent 之后用 card_id 回写时仍读到旧记录,照常更新。
      card.note = t('prHandedOffSaveFailed');
      await deliverPrCard(card, settings, null, null);
      return;
    }
    // 没存上就不显示新状态(按钮会和记录对不上):重画已保存的那一版并提示。
    var saved = await readPrCard(id);
    if (!saved) return;
    saved.note = t('prSaveFailed');
    await deliverPrCard(saved, settings, null, null);
    return;
  }
  // 原地更新被点的卡片:归属已在本轮序列化动作开头核实,无需再扫整目录。
  await deliverPrCard(card, settings, null, null);
}

async function applySettingsPageUpdate(m) {
  return enqueuePr(async function () {
    await ensureLocale();
    var op = m.op || 'set';
    var scope = m.scope || 'global';
    var key = m.key;
    var repo = typeof m.repo === 'string' ? m.repo.trim() : '';
    var settings = await readPrSettings();
    if (settings.unreadable) return { ok: false, message: t('prSettingsReadFailed') };

    if (op === 'reset-repo') {
      if (!PR_REPO_RE.test(repo)) return { ok: false, message: t('prNeedRepo') };
      var rk = repo.toLowerCase();
      var hadRepoModelReset = Boolean(settings.repoOverrides && settings.repoOverrides[rk] &&
        Object.prototype.hasOwnProperty.call(settings.repoOverrides[rk], 'followModel'));
      var nextAfterReset = await writePrSettings(function (next) {
        if (next.repoOverrides) delete next.repoOverrides[rk];
      });
      if (hadRepoModelReset) await syncLiveFollowModelSchedules(null, nextAfterReset, { repo: rk });
      return { ok: true, settings: nextAfterReset };
    }

    if (op === 'reset-repo-key') {
      if (!PR_REPO_RE.test(repo) || !PR_RESETTABLE_KEYS[key]) return { ok: false, message: t('prSettingFailed') };
      var rk2 = repo.toLowerCase();
      var nextAfterKey = await writePrSettings(function (next) {
        if (next.repoOverrides && next.repoOverrides[rk2]) {
          delete next.repoOverrides[rk2][key];
          if (Object.keys(next.repoOverrides[rk2]).length === 0) delete next.repoOverrides[rk2];
        }
      });
      if (key === 'followModel') await syncLiveFollowModelSchedules(null, nextAfterKey, { repo: rk2 });
      return { ok: true, settings: nextAfterKey };
    }

    if (op !== 'set') return { ok: false, message: t('prSettingFailed') };

    if (scope === 'global') {
      if (key === 'followModel') {
        var gm = m.value === null ? null : (prFollowModelFrom(m.value) || await resolveFollowModelValue(m.value));
        if (m.value !== null && !gm) return { ok: false, message: t('prSettingFailed') };
        var savedGm = await writePrSettings(function (next) {
          next.followModel = gm;
          if (gm) next.lastFollowModel = gm;
        });
        await syncLiveFollowModelSchedules(null, savedGm);
        return { ok: true, settings: savedGm };
      }
      if (!PR_BOOL_SETTING_KEYS[key]) return { ok: false, message: t('prSettingFailed') };
      var savedGb = await writePrSettings(function (next) { next[key] = Boolean(m.value); });
      return { ok: true, settings: savedGb };
    }

    if (scope === 'repo') {
      if (!PR_REPO_RE.test(repo)) return { ok: false, message: t('prNeedRepo') };
      var rKey = repo.toLowerCase();
      if (key === 'followModel') {
        var rm = m.value === null ? null : (prFollowModelFrom(m.value) || await resolveFollowModelValue(m.value));
        if (m.value !== null && !rm) return { ok: false, message: t('prSettingFailed') };
        var savedRm = await writePrSettings(function (next) {
          setRepoOverrideKey(next, rKey, 'followModel', rm);
          if (rm) next.lastFollowModel = rm;
        });
        await syncLiveFollowModelSchedules(null, savedRm, { repo: rKey });
        return { ok: true, settings: savedRm };
      }
      if (!PR_BOOL_SETTING_KEYS[key]) return { ok: false, message: t('prSettingFailed') };
      var savedRb = await writePrSettings(function (next) {
        setRepoOverrideKey(next, rKey, key, Boolean(m.value));
      });
      return { ok: true, settings: savedRb };
    }

    return { ok: false, message: t('prSettingFailed') };
  });
}


/* ── Agent 可读写的插件设置（ghost.json agentSettings） ──
 * 与设置页共用存储和保存函数。新增设置项时同时补进这里,否则 Agent 看得到界面却改不了。 */

var AGENT_MR_BOOLS = { auto_follow: 'autoFollow', auto_rename: 'autoRename', auto_archive: 'autoArchive' };
var AGENT_INHERIT = 'inherit';
var AGENT_MODEL_FIELDS = ['model_agent_kind', 'provider_id', 'model', 'effort', 'fast_mode', 'agent_device_id', 'model_group', 'label'];
var hasOwnKey = function (o, k) { return Object.prototype.hasOwnProperty.call(o, k); };

function isPlainRecord(v) {
  return Boolean(v) && typeof v === 'object' && !Array.isArray(v);
}

function agentSettingError(code, message) {
  var err = new Error(message);
  err.agentCode = code;
  return err;
}

function agentModelValue(m) {
  if (!m || !m.route) return null;
  var out = {
    model_agent_kind: m.route.agentKind === 'cc' ? 'claude-code' : m.route.agentKind,
    provider_id: m.route.providerId,
    model: m.route.model,
    effort: m.route.effort,
    fast_mode: m.route.fastMode,
    label: m.label,
  };
  if (m.route.agentDeviceId) out.agent_device_id = m.route.agentDeviceId;
  if (m.route.modelGroup) out.model_group = m.route.modelGroup;
  return out;
}

function agentMrSettingsValue(settings) {
  var defaults = {};
  Object.keys(AGENT_MR_BOOLS).forEach(function (field) { defaults[field] = settings[AGENT_MR_BOOLS[field]] === true; });
  defaults.follow_model = agentModelValue(settings.followModel);
  var repos = {};
  Object.keys(settings.repoOverrides || {}).sort().forEach(function (repo) {
    var ov = settings.repoOverrides[repo];
    var out = {};
    Object.keys(AGENT_MR_BOOLS).forEach(function (field) {
      if (typeof ov[AGENT_MR_BOOLS[field]] === 'boolean') out[field] = ov[AGENT_MR_BOOLS[field]];
    });
    if (hasOwnKey(ov, 'followModel')) out.follow_model = agentModelValue(ov.followModel);
    repos[repo] = out;
  });
  return { defaults: defaults, repos: repos };
}

/** 内容指纹 + 写入序号:界面改动会变指纹,Agent 每次提交会变序号,所以重复提交同一个值也有新版本。 */
function agentSettingRevision(value, count) {
  var text = JSON.stringify(value);
  var a = 0x811c9dc5, b = 0x1b873593;
  for (var i = 0; i < text.length; i++) {
    var c = text.charCodeAt(i);
    a = Math.imul(a ^ c, 0x01000193) >>> 0;
    b = Math.imul(b ^ c, 0x5bd1e995) >>> 0;
    b = (b ^ (b >>> 15)) >>> 0;
  }
  return count + '-' + a.toString(16) + b.toString(16);
}

function agentRevisionCount(section) {
  var n = isPlainRecord(section) ? Number(section.agentRevision) : 0;
  return Number.isSafeInteger(n) && n > 0 ? n : 0;
}

/** Agent 传来的模型换成宿主选择器的组合,并向所选运行位置核对确实提供,避免存下一个跑不起来的组合。 */
async function agentModelRoute(value, current, field) {
  if (value === null) return null;
  var shape = field + ' (null, or {model_agent_kind: "claude-code"|"codex"|"pi"|"acp", provider_id, model, effort?, fast_mode?, agent_device_id?, model_group?})';
  var invalid = function () { return agentSettingError('SETTING_VALUE_INVALID', t('agentSettingsInvalid', { fields: shape })); };
  if (!isPlainRecord(value) || Object.keys(value).some(function (k) { return AGENT_MODEL_FIELDS.indexOf(k) < 0; })) throw invalid();
  var kind = value.model_agent_kind;
  var device = value.agent_device_id === undefined || value.agent_device_id === null || value.agent_device_id === 'local' ? '' : value.agent_device_id;
  var group = value.model_group === undefined || value.model_group === null ? '' : value.model_group;
  if ((kind !== 'claude-code' && kind !== 'codex' && kind !== 'pi' && kind !== 'acp') || typeof device !== 'string' || typeof group !== 'string' ||
      typeof value.provider_id !== 'string' || !value.provider_id || typeof value.model !== 'string' || !value.model) throw invalid();
  group = group.trim();
  var route = {
    agentKind: kind === 'claude-code' ? 'cc' : kind, providerId: value.provider_id, model: value.model,
    effort: value.effort === undefined || value.effort === null ? '' : value.effort,
    fastMode: value.fast_mode === undefined || value.fast_mode === null ? false : value.fast_mode,
  };
  if (device) route.agentDeviceId = device;
  if (group) route.modelGroup = group;
  if (!prFollowModelFrom({ route: route })) throw invalid();
  // 原样写回当前值不算重新选择,来源暂时离线也不该挡住对其他项的修改。
  if (current && sameFollowModel(current, { route: route })) return current;

  var readCatalog = async function (path) {
    try {
      var res = await fetch(path);
      var data = res && res.ok !== false ? await res.json() : null;
      return data && Array.isArray(data.models) ? data : null;
    } catch (e) { return null; }
  };
  var groupKnown = false;
  if (group) {
    var local = await readCatalog('/agent-models');
    if (!local) throw agentSettingError('MODEL_CATALOG_UNAVAILABLE', t('agentSettingsModelUnverified'));
    groupKnown = Array.isArray(local.modelGroups) && local.modelGroups.some(function (g) { return g && g.id === group; });
    // src: 是选择器给合并来源的内部编号,不在路由列表里,只能靠下面的具体模型核对。
    if (!groupKnown && group.indexOf('src:') !== 0) {
      throw agentSettingError('MODEL_GROUP_NOT_FOUND', t('agentSettingsGroupMissing', { group: group }));
    }
  }
  var catalog = await readCatalog(device ? '/agent-models?agent_device_id=' + encodeURIComponent(device) : '/agent-models');
  if (!catalog && !groupKnown) throw agentSettingError('MODEL_CATALOG_UNAVAILABLE', t('agentSettingsModelUnverified'));
  var hit = catalog && catalog.models.find(function (m) {
    return m && m.id === route.model && m.providerId === route.providerId && (m.agent === undefined || m.agent === kind);
  });
  if (!hit && !groupKnown) {
    throw agentSettingError('MODEL_NOT_OFFERED', t('agentSettingsModelMissing', { model: route.model, provider: route.providerId }));
  }
  if (hit && !route.effort && typeof hit.defaultEffort === 'string') route.effort = hit.defaultEffort;
  if (hit && route.effort && Array.isArray(hit.efforts) && hit.efforts.length && hit.efforts.indexOf(route.effort) < 0) {
    throw agentSettingError('SETTING_VALUE_INVALID', t('agentSettingsInvalid', { fields: field + '.effort (' + hit.efforts.join('|') + ')' }));
  }
  return resolveFollowModelValue(route);
}

/** 只收本项声明过的字段;repos 的值为 null 表示清掉该仓库的全部单独设置。 */
function agentSettingPatchShape(value, defaultFields, repoFields) {
  var bad = function (fields) { return agentSettingError('SETTING_VALUE_INVALID', t('agentSettingsInvalid', { fields: fields })); };
  var only = function (record, allowed) { return Object.keys(record).every(function (k) { return allowed.indexOf(k) >= 0; }); };
  if (!isPlainRecord(value) || !only(value, ['defaults', 'repos']) || !Object.keys(value).length) throw bad('value ({defaults?, repos?})');
  var defaults = value.defaults === undefined ? {} : value.defaults;
  if (!isPlainRecord(defaults) || !only(defaults, defaultFields)) throw bad('defaults {' + defaultFields.join(', ') + '}');
  var rawRepos = value.repos === undefined ? {} : value.repos;
  if (!isPlainRecord(rawRepos)) throw bad('repos {"group/project": {...}}');
  var repos = {};
  Object.keys(rawRepos).forEach(function (name) {
    var repo = name.trim().toLowerCase();
    var fields = rawRepos[name];
    if (!PR_REPO_RE.test(repo) || hasOwnKey(repos, repo)) throw bad('repos {"group/project": {...}}');
    if (fields !== null && (!isPlainRecord(fields) || !only(fields, repoFields))) throw bad('repos["' + repo + '"] {' + repoFields.join(', ') + '}');
    repos[repo] = fields;
  });
  return { defaults: defaults, repos: repos };
}

function agentBool(value, field) {
  if (typeof value !== 'boolean') throw agentSettingError('SETTING_VALUE_INVALID', t('agentSettingsInvalid', { fields: field + ' (boolean)' }));
  return value;
}

function dropRepoOverride(next, repo, key) {
  var ov = next.repoOverrides && next.repoOverrides[repo];
  if (!ov) return;
  delete ov[key];
  if (Object.keys(ov).length === 0) delete next.repoOverrides[repo];
}

/** 在 /kv 事务里再核对一次版本并推进写入序号。 */
function agentRevisionGuard(section, read, revision) {
  return function (kv) {
    var count = agentRevisionCount(kv[section]);
    if (agentSettingRevision(read(kv), count) !== revision) throw agentSettingError('SETTING_REVISION_CHANGED', t('agentSettingsChanged'));
    kv[section] = Object.assign({}, isPlainRecord(kv[section]) ? kv[section] : {}, { agentRevision: count + 1 });
  };
}

/** 先把整份补丁核对完,再一次写入;任何一项不合法都不会只改一半。 */
async function agentMrSettingsPlan(value, settings) {
  var changes = [];
  var modelScopes = [];
  var fields = Object.keys(AGENT_MR_BOOLS).concat(['follow_model']);
  var patch = agentSettingPatchShape(value, fields, fields);
  var scopes = [''].concat(Object.keys(patch.repos));
  for (var i = 0; i < scopes.length; i++) {
    await (async function (repo) {
      var src = repo ? patch.repos[repo] : patch.defaults;
      var label = repo ? 'repos["' + repo + '"].' : 'defaults.';
      var prev = (repo && settings.repoOverrides[repo]) || {};
      if (src === null) {
        if (hasOwnKey(prev, 'followModel')) modelScopes.push(repo);
        changes.push(function (next) { delete next.repoOverrides[repo]; });
        return;
      }
      var put = function (key, v) {
        changes.push(function (next) {
          if (!repo) next[key] = v;
          else if (v === AGENT_INHERIT) dropRepoOverride(next, repo, key);
          else setRepoOverrideKey(next, repo, key, v);
        });
      };
      Object.keys(AGENT_MR_BOOLS).forEach(function (field) {
        if (!hasOwnKey(src, field)) return;
        put(AGENT_MR_BOOLS[field], repo && src[field] === AGENT_INHERIT ? AGENT_INHERIT : agentBool(src[field], label + field));
      });
      if (!hasOwnKey(src, 'follow_model')) return;
      var current = hasOwnKey(prev, 'followModel') ? prev.followModel : settings.followModel;
      var model = repo && src.follow_model === AGENT_INHERIT ? AGENT_INHERIT : await agentModelRoute(src.follow_model, current, label + 'follow_model');
      put('followModel', model);
      if (model && model !== AGENT_INHERIT) changes.push(function (next) { next.lastFollowModel = model; });
      if (repo || !sameFollowModel(model, settings.followModel)) modelScopes.push(repo);
    })(scopes[i]);
  }
  return { apply: function (next) { changes.forEach(function (change) { change(next); }); }, modelScopes: modelScopes };
}

function readAgentMrSettings(kv) {
  return agentMrSettingsValue(prSettingsFrom(kv));
}

function agentMrSnapshot(kv) {
  var value = readAgentMrSettings(kv);
  return { value: value, revision: agentSettingRevision(value, agentRevisionCount(kv.prCard)) };
}

async function readAgentSetting(args) {
  await ensureLocale();
  if (!args || args.key !== 'mr_follow') return fail(t('agentSettingsInvalid', { fields: 'key (mr_follow)' }));
  return enqueuePr(async function () {
    try { return { ok: true, result: agentMrSnapshot(await readKv()) }; }
    catch (e) { return fail(t('prSettingsReadFailed')); }
  });
}

async function updateAgentSetting(args) {
  await ensureLocale();
  var a = isPlainRecord(args) ? args : {};
  if (a.key !== 'mr_follow') return fail(t('agentSettingsInvalid', { fields: 'key (mr_follow)' }));
  if (typeof a.revision !== 'string' || !a.revision) return fail(t('agentSettingsInvalid', { fields: 'revision' }));
  return enqueuePr(async function () {
    var kv;
    try { kv = await readKv(); } catch (e) { return fail(t('prSettingsReadFailed')); }
    var committed = null;
    var guard = agentRevisionGuard('prCard', readAgentMrSettings, a.revision);
    try {
      if (agentMrSnapshot(kv).revision !== a.revision) throw agentSettingError('SETTING_REVISION_CHANGED', t('agentSettingsChanged'));
      var plan = await agentMrSettingsPlan(a.value, prSettingsFrom(kv));
      var saved = await writePrSettings(plan.apply, function (fresh) { guard(fresh); committed = fresh; });
      if (plan.modelScopes.length) {
        var onlyRepo = plan.modelScopes.length === 1 ? plan.modelScopes[0] : '';
        await syncLiveFollowModelSchedules(null, saved, onlyRepo ? { repo: onlyRepo } : {});
      }
    } catch (e) {
      if (e && e.agentCode) return { ok: true, result: { ok: false, errorCode: e.agentCode, message: e.message } };
      return fail(t('prSettingFailed'));
    }
    return { ok: true, result: Object.assign({ ok: true }, agentMrSnapshot(committed)) };
  });
}

async function pickSettingsPageFollowModel(m) {
  await ensureLocale();
  var scope = m.scope === 'repo' ? 'repo' : 'global';
  var repo = typeof m.repo === 'string' ? m.repo.trim() : '';
  if (scope === 'repo' && !PR_REPO_RE.test(repo)) return { ok: false, message: t('prNeedRepo') };
  if (typeof cindy.pickModel !== 'function') {
    return { ok: false, message: t('prFollowModelFailed', { detail: 'UNAVAILABLE' }) };
  }
  var initialParsed = m.initial ? prFollowModelFrom({ route: m.initial }) : null;
  var initial = initialParsed ? initialParsed.route : null;
  if (!initial) {
    var currentSettings = await readPrSettings();
    if (!currentSettings.unreadable) {
      var currentModel = scope === 'repo'
        ? (currentSettings.repoOverrides && currentSettings.repoOverrides[repo.toLowerCase()] &&
          Object.prototype.hasOwnProperty.call(currentSettings.repoOverrides[repo.toLowerCase()], 'followModel')
          ? currentSettings.repoOverrides[repo.toLowerCase()].followModel
          : currentSettings.followModel)
        : currentSettings.followModel;
      initial = currentModel && currentModel.route ? currentModel.route : null;
    }
  }
  var mobilePageId = typeof m.mobilePageId === 'string' && m.mobilePageId ? m.mobilePageId : '';
  var reqOpts = Object.assign(
    { allowRemote: true },
    initial ? { initial: initial } : {},
    mobilePageId ? { mobilePageId: mobilePageId } : {}
  );
  var picked = await cindy.pickModel(reqOpts);
  if (picked && !picked.ok && picked.errorCode === 'INVALID_REQUEST' && !(initial && initial.agentDeviceId)) {
    // Legacy Desktop hosts whose cindy.pickModel predates allowRemote reject the unknown key;
    // retry without allowRemote only when initial is local (never strip initial.agentDeviceId).
    var legacyOpts = Object.assign(
      initial ? { initial: initial } : {},
      mobilePageId ? { mobilePageId: mobilePageId } : {}
    );
    picked = await cindy.pickModel(legacyOpts);
  }
  if (!picked || picked.ok !== true) {
    if (picked && picked.errorCode === 'CANCELLED') return { ok: true, cancelled: true };
    var detail = String((picked && (picked.message || picked.errorCode)) || 'UNAVAILABLE').slice(0, 120);
    return { ok: false, message: t('prFollowModelFailed', { detail: detail }) };
  }
  return applySettingsPageUpdate({
    op: 'set',
    scope: scope,
    repo: repo,
    key: 'followModel',
    value: picked.cleared === true ? null : picked.route,
  });
}


/* ── 设置页测试连接(BroadcastChannel;settings.js 先 /wake 再广播) ── */

var bc = new BroadcastChannel('cindy-gitlab');
var seenTestReqs = {};

bc.onmessage = function (ev) {
  var m = ev && ev.data;
  if (m && m.type === 'pr-settings-ping') {
    bc.postMessage({ type: 'pr-settings-ready', reqId: m.reqId });
    return;
  }
  if (m && m.type === 'pr-settings-update' && m.reqId) {
    void applySettingsPageUpdate(m).then(function (r) {
      bc.postMessage({
        type: 'pr-settings-updated', reqId: m.reqId, ok: Boolean(r && r.ok),
        settings: r && r.settings, message: r && r.message,
      });
    }, function (err) {
      bc.postMessage({
        type: 'pr-settings-updated', reqId: m.reqId, ok: false,
        message: String(err && err.message || err),
      });
    });
    return;
  }
  if (m && m.type === 'pr-settings-pick-model' && m.reqId) {
    void pickSettingsPageFollowModel(m).then(function (r) {
      bc.postMessage({
        type: 'pr-settings-updated', reqId: m.reqId, ok: Boolean(r && r.ok),
        cancelled: Boolean(r && r.cancelled),
        settings: r && r.settings, message: r && r.message,
      });
    }, function (err) {
      bc.postMessage({
        type: 'pr-settings-updated', reqId: m.reqId, ok: false,
        message: String(err && err.message || err),
      });
    });
    return;
  }
  if (!m || m.type !== 'test-connection' || !m.reqId) return;
  if (seenTestReqs[m.reqId]) return;
  // 去重表只为吸收 settings 页的重发风暴,超量直接清零重来(常驻期不泄漏)。
  if (Object.keys(seenTestReqs).length > 200) seenTestReqs = {};
  seenTestReqs[m.reqId] = 1;
  void (async function () {
    // 按 connectionId 找连接(settings 页每行的「测试」带 id;缺省走默认连接)。
    var inst = await resolveInstance(m.connectionId ? { instance: m.connectionId } : {});
    if (inst.err) {
      bc.postMessage({ type: 'test-connection-result', reqId: m.reqId, ok: false, message: inst.err });
      void cindy.send({ type: 'notify', text: 'GitLab 连接测试失败:' + String(inst.err).slice(0, 150), tone: 'error' });
      return;
    }
    var r = await api({ url: 'https://' + inst.host + '/api/v4/user' });
    if (r.err) {
      bc.postMessage({ type: 'test-connection-result', reqId: m.reqId, ok: false, message: r.err });
      // 结果同时走系统提示(notify 槽,主机画壳带身份头):失败也报,tone 区分。
      // 限速 5 秒内的重复点击会被主机拒(ok:false),页面内 status 仍在,不补救。
      void cindy.send({ type: 'notify', text: 'GitLab 连接测试失败:' + String(r.err).slice(0, 150), tone: 'error' });
      return;
    }
    var username = (r.data && r.data.username) || '';
    try {
      // 按连接 id 缓存测试成功的用户名,供设置页每行展示 @username。
      var kv = await (await fetch('/kv')).json();
      kv = kv && typeof kv === 'object' ? kv : {};
      var users = kv.connectedUsers && typeof kv.connectedUsers === 'object' ? kv.connectedUsers : {};
      users[inst.id] = username;
      kv.connectedUsers = users;
      await fetch('/kv', { method: 'PUT', body: JSON.stringify(kv) });
    } catch (e) {
      /* 缓存写失败不影响测试结果 */
    }
    bc.postMessage({
      type: 'test-connection-result', reqId: m.reqId, ok: true,
      username: username, name: (r.data && r.data.name) || '', host: inst.host,
    });
    void cindy.send({ type: 'notify', text: '连接成功:@' + username + '(' + inst.host + ')', tone: 'success' });
  })();
};

/* ── 自动化事件(routineEvents) ─────────────────────────────────────────
 *
 * GitLab 没有推送给本机的通道,这里按自动化的订阅轮询。订阅(只有事件类型与
 * 「只看」条件)启动时向宿主取一次(routine-request subscriptions),之后用户改
 * 自动化时宿主主动推送(routine-subscriptions),插件不再反复询问;没有订阅时
 * 不轮询。只去盯被选中的对象——
 * - 条件里有 project + iid:只读这一个 MR / Issue(含流水线状态);
 * - 只有 project:先读一次项目动态,有新动态才读有更新的 MR / Issue 和流水线;
 *   动态不记录的改动(改标题、标签,重跑流水线等)每 5 分钟完整核对一次补上;
 * - 都没有:读与连接账号相关的 MR / Issue(我创建的、指派给我的、请我审阅的)。
 * 第一次看到的对象只记基线不发事件;之后按状态变化、新提交、新评论等发布事件。
 * 匹配和要不要处理仍由宿主与自动化决定,这里不替用户丢弃(包括自己发的评论,
 * 用 fromSelf 标出)。电脑休眠或插件停止期间的变化不补发。
 * 旧宿主不认识 subscriptions 时整段不运行。
 */

var EVENTS_POLL_MS = 60 * 1000;
/** 整个项目:每隔几个周期不看项目动态、完整核对一次。 */
var EVENTS_SWEEP_EVERY = 5;
/** 还没出结果的流水线状态:有这样的流水线时每个周期都看流水线。 */
var EVENTS_PIPELINE_ACTIVE = { created: 1, waiting_for_resource: 1, preparing: 1, pending: 1, running: 1 };
/** 每个周期最多发布多少条(宿主单插件 60 次/分钟),剩下的留到下个周期。 */
var EVENTS_PUBLISH_PER_CYCLE = 40;
var EVENTS_MAX_TARGETS = 50;
var EVENTS_MAX_CHANGED_PER_TARGET = 20;
var EVENTS_SNAPSHOT_LIMIT = 5000;
/** 流水线只在出结果时发事件(排队、运行中不发,避免一次流水线叫醒多轮)。 */
var EVENTS_PIPELINE_DONE = { success: 1, failed: 1, canceled: 1, skipped: 1 };
var EVENTS_PIPELINE_LOOKUPS = 10;
var EVENTS_LIST_PER_PAGE = 50;
var EVENTS_NOTES_PER_PAGE = 100;
var EVENTS_MAX_PAGES = 20;
var EVENTS_MAX_NOTE_PAGES = 1000;
var EVENTS_PENDING_LIMIT = 500;

var eventsState = {
  stopped: false, timer: null, running: false, status: null,
  snapshots: {}, cursors: {}, pending: [], users: {},
  subscriptions: null, wake: false, cycle: 0,
  activity: {}, pipelinesActive: {}, rechecked: {}, targetBacklog: {},
};

function eventsTimeMs(iso) {
  var t = iso ? Date.parse(iso) : NaN;
  return isFinite(t) ? t : 0;
}

function eventsTextHash(text) {
  var s = typeof text === 'string' ? text : '';
  var h = 0;
  for (var i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0;
  return s.length + ':' + h;
}

function eventsGetSnap(cursorKey, itemId) {
  var map = eventsState.snapshots[cursorKey];
  return map ? (map.get(String(itemId)) || null) : null;
}

function eventsRemember(cursorKey, itemId, snap, protectFromMs) {
  var map = eventsState.snapshots[cursorKey];
  if (!map) { map = new Map(); eventsState.snapshots[cursorKey] = map; }
  var id = String(itemId);
  if (map.has(id)) map.delete(id);
  map.set(id, snap);
  if (map.size > EVENTS_SNAPSHOT_LIMIT) {
    var floor = typeof protectFromMs === 'number' ? protectFromMs : 0;
    for (var it = map.entries(), st = it.next(); !st.done && map.size > EVENTS_SNAPSHOT_LIMIT; st = it.next()) {
      var v = st.value[1];
      if (v && (v.notesIncomplete || v.pending || eventsTimeMs(v.updatedAt) >= floor)) continue;
      map.delete(st.value[0]);
    }
  }
}

/** 订阅 → 要盯的对象。只认 equals 条件里的 host / project / iid / kind。 */
function eventsTargetsFrom(subscriptions) {
  var byKey = {};
  var list = [];
  for (var i = 0; i < subscriptions.length; i++) {
    var sub = subscriptions[i] || {};
    var eq = {};
    var filters = Array.isArray(sub.filters) ? sub.filters : [];
    for (var j = 0; j < filters.length; j++) {
      var f = filters[j];
      if (f && f.operator === 'equals' && (f.field === 'host' || f.field === 'project' || f.field === 'iid' || f.field === 'kind')) {
        eq[f.field] = String(f.value).trim().toLowerCase();
      }
    }
    var events = Array.isArray(sub.events) ? sub.events : [];
    var pipelines = Boolean(eq.project) && (!events.length || events.indexOf('merge_request.pipeline') >= 0);
    var kinds = {};
    if (eq.kind === 'mr' || eq.kind === 'issue') kinds[eq.kind] = true;
    else if (events.length) {
      for (var k = 0; k < events.length; k++) {
        var ev = String(events[k]);
        if (ev === 'merge_request.pipeline' && !eq.project) continue;
        if (ev.indexOf('merge_request.') === 0) kinds.mr = true;
        else if (ev.indexOf('issue.') === 0) kinds.issue = true;
      }
    } else { kinds.mr = true; kinds.issue = true; }
    if (!kinds.mr && !kinds.issue) continue;
    var iid = eq.project && /^[1-9][0-9]{0,9}$/.test(eq.iid || '') ? eq.iid : '';
    var key = (eq.host || '*') + '|' + (eq.project || '@me') + '|' + iid;
    var target = byKey[key];
    if (!target) {
      if (list.length >= EVENTS_MAX_TARGETS) continue;
      target = { key: key, host: eq.host || '', project: eq.project || '', iid: iid, kinds: {}, pipelines: false };
      byKey[key] = target;
      list.push(target);
    }
    if (kinds.mr) target.kinds.mr = true;
    if (kinds.issue) target.kinds.issue = true;
    if (kinds.mr && pipelines && target.project) target.pipelines = true;
  }
  return list;
}

async function eventsConnections() {
  var list = await (await fetch('/connections')).json();
  for (var i = 0; Array.isArray(list) && i < list.length; i++) {
    if (list[i] && list[i].key === CONNECTION_KEY && Array.isArray(list[i].connections)) return list[i].connections;
  }
  return [];
}

function eventsConnectionsFor(target, conns) {
  if (target.host) return conns.filter(function (c) { return c.host === target.host; });
  if (!target.project) return conns;
  for (var i = 0; i < conns.length; i++) if (conns[i].isDefault) return [conns[i]];
  return conns.length === 1 ? [conns[0]] : [];
}

async function eventsMe(conn) {
  if (eventsState.users[conn.id]) return eventsState.users[conn.id];
  var r = await api({ url: 'https://' + conn.host + '/api/v4/user' });
  if (r.err) { if (/HTTP 40[134]/.test(r.err)) return null; throw new Error(r.err); }
  if (!r.data || !r.data.username) return null;
  eventsState.users[conn.id] = { id: r.data.id, username: String(r.data.username) };
  return eventsState.users[conn.id];
}

function eventsPendingHas(id) {
  for (var i = 0; i < eventsState.pending.length; i++) if (eventsState.pending[i].id === id) return true;
  return false;
}

function eventsTryQueue(event) {
  if (eventsPendingHas(event.id)) return true;
  if (eventsState.pending.length >= EVENTS_PENDING_LIMIT) return false;
  eventsState.pending.push(event);
  return true;
}

function eventsCanQueueAll(events) {
  var needed = 0;
  var seen = {};
  for (var i = 0; i < events.length; i++) {
    var id = events[i].id;
    if (!seen[id] && !eventsPendingHas(id)) { seen[id] = 1; needed++; }
  }
  return eventsState.pending.length + needed <= EVENTS_PENDING_LIMIT;
}

function eventsBase(conn, kind, item, me) {
  var project = String((item.references && item.references.full ? item.references.full.replace(/[!#][0-9]+$/, '') : '') ||
    (item.web_url ? item.web_url.replace(/^https?:\/\/[^/]+\//, '').replace(/\/-\/.*$/, '') : '')).toLowerCase();
  var data = { host: conn.host, project: project, iid: Number(item.iid), kind: kind, state: String(item.state || ''), url: String(item.web_url || '') };
  if (item.author && item.author.username) {
    data.author = String(item.author.username);
    if (me) data.authorIsSelf = data.author === me.username;
  }
  if (Array.isArray(item.labels) && item.labels.length) data.labels = item.labels.join(',').slice(0, 500);
  if (kind === 'mr') {
    if (item.source_branch) data.sourceBranch = String(item.source_branch);
    if (item.target_branch) data.targetBranch = String(item.target_branch);
    if (item.sha) data.sha = String(item.sha);
    data.draft = Boolean(item.draft || item.work_in_progress);
  }
  return data;
}

function eventsRef(data) { return data.project + (data.kind === 'mr' ? '!' : '#') + data.iid; }

function eventsBuildEvent(type, idSuffix, verb, item, data, extra, occurredAt) {
  var payload = Object.assign({}, data, extra || {});
  var title = String(item.title || '').slice(0, 120);
  return {
    id: data.host + '/' + eventsRef(data) + ':' + idSuffix,
    type: (data.kind === 'mr' ? 'merge_request.' : 'issue.') + type,
    occurredAt: occurredAt || Date.now(),
    subject: (eventsRef(data) + ' ' + verb + (title ? ':' + title : '')).slice(0, 200),
    data: payload,
  };
}

function eventsItemUnchanged(prev, item) {
  if (!prev || prev.notesIncomplete || prev.updatedAt !== String(item.updated_at || '')) return false;
  if (item.head_pipeline && prev.pipeline !== String(item.head_pipeline.id) + ':' + String(item.head_pipeline.status)) return false;
  return true;
}

function eventsNoteWatermark(prev, baselineAt) {
  if (!prev) return { at: baselineAt, ids: null };
  if (typeof prev.noteAt === 'number') return { at: prev.noteAt, ids: Array.isArray(prev.noteIds) ? prev.noteIds : null };
  return { at: eventsTimeMs(prev.updatedAt), ids: null };
}

function eventsGetCursor(cursorKey, cycleStart) {
  if (!Object.prototype.hasOwnProperty.call(eventsState.cursors, cursorKey)) {
    return { firstRun: true, baselineAt: cycleStart, resumeAt: cycleStart, pages: null, verify: false };
  }
  var cur = eventsState.cursors[cursorKey];
  if (typeof cur === 'number') return { firstRun: false, baselineAt: cur, resumeAt: cur, pages: null, verify: false };
  return { firstRun: false, baselineAt: cur.baselineAt, resumeAt: cur.resumeAt, pages: cur.pages || null, verify: Boolean(cur.verify) };
}

function eventsSetCursor(cursorKey, baselineAt, resumeAt, pages, verify) {
  eventsState.cursors[cursorKey] = { baselineAt: baselineAt, resumeAt: resumeAt, pages: pages || null, verify: Boolean(verify) };
}

function eventsPeopleKey(list, single, ids) {
  var arr = Array.isArray(list) ? list : (single ? [single] : []);
  var out = [];
  for (var i = 0; i < arr.length; i++) if (arr[i]) out.push(String(arr[i].username || arr[i].id || arr[i]));
  if (!out.length && Array.isArray(ids)) for (var j = 0; j < ids.length; j++) out.push(String(ids[j]));
  return out.sort().join(',');
}

var EVENTS_DIFF_FIELDS = [
  ['sha', 'commits'], ['title', 'title'], ['desc', 'description'], ['labels', 'labels'],
  ['draft', 'draft'], ['targetBranch', 'targetBranch'], ['assignees', 'assignees'],
  ['reviewers', 'reviewers'], ['milestone', 'milestone'], ['flags', 'options'],
];

/** 一个对象的变化 → 待入队事件(不含评论)。prev 为空时结合 baselineAt 与系统记录还原基线后的首次更新。 */
function eventsDiff(conn, kind, item, me, prev, baselineAt, notesInfo) {
  var data = eventsBase(conn, kind, item, me);
  var updatedAt = eventsTimeMs(item.updated_at);
  var snap = {
    state: data.state,
    updatedAt: String(item.updated_at || ''),
    sha: data.sha || '',
    title: String(item.title || ''),
    desc: eventsTextHash(item.description),
    labels: Array.isArray(item.labels) ? item.labels.slice().sort().join(',') : '',
    draft: Boolean(data.draft),
    targetBranch: data.targetBranch || '',
    assignees: eventsPeopleKey(item.assignees, item.assignee, item.assignee_ids),
    reviewers: kind === 'mr' ? eventsPeopleKey(item.reviewers, null, item.reviewer_ids) : '',
    milestone: item.milestone ? String(item.milestone.id || item.milestone.iid || item.milestone.title || '') : String(item.milestone_id || ''),
    flags: [item.squash, item.discussion_locked, item.force_remove_source_branch, item.confidential, item.due_date]
      .map(function (v) { return v === undefined || v === null ? '' : String(v); }).join('|'),
    notes: Number(item.user_notes_count) || 0,
    pipeline: item.head_pipeline ? String(item.head_pipeline.id) + ':' + String(item.head_pipeline.status) : (prev ? prev.pipeline : ''),
    noteAt: prev && typeof prev.noteAt === 'number' ? prev.noteAt : updatedAt,
    noteIds: prev && Array.isArray(prev.noteIds) ? prev.noteIds.slice() : null,
    notesIncomplete: false,
  };
  var staged = [];
  var emit = function (type, idSuffix, verb, extra, occurredAt) {
    staged.push(eventsBuildEvent(type, idSuffix, verb, item, data, extra, occurredAt));
  };
  var actor = function (who) {
    var extra = {};
    if (who && who.username) { extra.actor = String(who.username); if (me) extra.fromSelf = extra.actor === me.username; }
    return extra;
  };
  if (!prev) {
    var opened = eventsTimeMs(item.created_at) >= baselineAt;
    if (opened) emit('opened', 'opened', '新建', actor(item.author), eventsTimeMs(item.created_at));
    var stateHandled = false;
    if (data.state === 'merged' && eventsTimeMs(item.merged_at) >= baselineAt) {
      emit('merged', 'merged', '已合并', actor(item.merged_by || item.merge_user), eventsTimeMs(item.merged_at));
      stateHandled = true;
    } else if (data.state === 'closed' && eventsTimeMs(item.closed_at) >= baselineAt) {
      emit('closed', 'closed:' + item.closed_at, '已关闭', actor(item.closed_by), eventsTimeMs(item.closed_at));
      stateHandled = true;
    } else if (!opened && data.state === 'opened' && notesInfo && notesInfo.reopenedAt >= baselineAt) {
      emit('reopened', 'reopened:' + item.updated_at, '重新打开', {}, notesInfo.reopenedAt);
      stateHandled = true;
    }
    if (!opened && !stateHandled && updatedAt >= baselineAt) {
      var pipeFinished = kind === 'mr' && item.head_pipeline && EVENTS_PIPELINE_DONE[String(item.head_pipeline.status)] &&
        eventsTimeMs(item.head_pipeline.updated_at || item.head_pipeline.finished_at || '') >= baselineAt;
      if (pipeFinished) {
        emit('pipeline', 'pipeline:' + snap.pipeline, '流水线' + String(item.head_pipeline.status), { pipelineId: Number(item.head_pipeline.id), pipelineStatus: String(item.head_pipeline.status) }, updatedAt);
      }
      if (!notesInfo || notesInfo.actionableCount === 0 || notesInfo.hasSystemChange) {
        emit('updated', 'updated:' + item.updated_at, '有更新', {}, updatedAt);
      }
    }
    return { snap: snap, events: staged };
  }
  if (prev.state !== data.state) {
    if (data.state === 'merged') emit('merged', 'merged', '已合并', actor(item.merged_by || item.merge_user), eventsTimeMs(item.merged_at) || updatedAt);
    else if (data.state === 'closed') emit('closed', 'closed:' + (item.closed_at || item.updated_at), '已关闭', actor(item.closed_by), eventsTimeMs(item.closed_at) || updatedAt);
    else if (data.state === 'opened' && prev.state === 'closed') emit('reopened', 'reopened:' + item.updated_at, '重新打开', {}, updatedAt);
  } else {
    var changes = [];
    for (var df = 0; df < EVENTS_DIFF_FIELDS.length; df++) {
      if (prev[EVENTS_DIFF_FIELDS[df][0]] !== snap[EVENTS_DIFF_FIELDS[df][0]]) changes.push(EVENTS_DIFF_FIELDS[df][1]);
    }
    if (changes.length || (prev.updatedAt !== snap.updatedAt && notesInfo && notesInfo.hasSystemChange)) {
      emit('updated', 'updated:' + item.updated_at, prev.sha !== snap.sha ? '有新提交' : '有更新', changes.length ? { changes: changes.join(',') } : {}, updatedAt);
    }
  }
  if (kind === 'mr' && snap.pipeline && snap.pipeline !== prev.pipeline && item.head_pipeline && EVENTS_PIPELINE_DONE[String(item.head_pipeline.status)]) {
    emit('pipeline', 'pipeline:' + snap.pipeline, '流水线' + String(item.head_pipeline.status), { pipelineId: Number(item.head_pipeline.id), pipelineStatus: String(item.head_pipeline.status) }, updatedAt);
  }
  return { snap: snap, events: staged };
}

/** 持续翻页读取 watermark 之后的全部评论记录(绝不中途静默截断);请求或分页异常直接抛出以保留重试位点。 */
async function eventsNotes(conn, kind, item, me, watermark) {
  var data = eventsBase(conn, kind, item, me);
  var seg = kind === 'mr' ? 'merge_requests' : 'issues';
  var collected = [];
  var reopenedAt = 0;
  var hasSystemChange = false;
  var prevTailKey = '';
  for (var page = 1; page <= EVENTS_MAX_NOTE_PAGES; page++) {
    var notesUrl = 'https://' + conn.host + '/api/v4/projects/' + encodeURIComponent(item.project_id) + '/' + seg + '/' + item.iid + '/notes';
    var r = await api({ url: notesUrl + qs({ sort: 'desc', order_by: 'created_at', per_page: EVENTS_NOTES_PER_PAGE, page: page }) });
    if (r.err || !Array.isArray(r.data)) throw new Error(r.err || '读取评论失败');
    if (!r.data.length) break;
    var tail = r.data[r.data.length - 1];
    var tailKey = tail ? String(tail.id) + ':' + String(tail.created_at) : '';
    if (page > 1 && tailKey && tailKey === prevTailKey) break;
    prevTailKey = tailKey;
    var reachedWatermark = false;
    for (var i = 0; i < r.data.length; i++) {
      var raw = r.data[i];
      if (!raw) continue;
      var rawAt = eventsTimeMs(raw.created_at);
      var rawId = Number(raw.id) || 0;
      if (rawAt < watermark.at || (watermark.ids === null && rawAt <= watermark.at)) { reachedWatermark = true; break; }
      if (rawAt === watermark.at && watermark.ids && watermark.ids.indexOf(rawId) >= 0) continue;
      collected.push({ note: raw, at: rawAt, id: rawId });
    }
    if (reachedWatermark || r.data.length < EVENTS_NOTES_PER_PAGE) break;
    if (page === EVENTS_MAX_NOTE_PAGES) throw new Error('评论分页超出单轮上限');
  }
  var entries = [];
  var actionableCount = 0;
  var mkNote = function (id, type, at, subject, extra) {
    return { id: conn.host + ':note:' + id, type: type, occurredAt: at, subject: subject.slice(0, 200), data: Object.assign({}, data, extra) };
  };
  for (var j = collected.length - 1; j >= 0; j--) {
    var note = collected[j].note;
    var at = collected[j].at;
    var id = collected[j].id;
    var author = note.author && note.author.username ? String(note.author.username) : '';
    var extra = { noteId: id, actor: author };
    if (me) extra.fromSelf = author === me.username;
    if (note.system) {
      var sysBody = String(note.body || '');
      if (kind === 'mr' && /^approved this merge request/i.test(sysBody)) {
        actionableCount++;
        entries.push({ at: at, id: id, event: mkNote(note.id, 'merge_request.approved', at, eventsRef(data) + ' 已批准(' + author + ')', extra) });
      } else {
        if (/^reopened\b/i.test(sysBody) && (!reopenedAt || at > reopenedAt)) reopenedAt = at;
        else if (!/^(reopened|closed|merged|mentioned in)\b/i.test(sysBody)) hasSystemChange = true;
        entries.push({ at: at, id: id, event: null });
      }
    } else {
      actionableCount++;
      extra.body = String(note.body || '').slice(0, 1000);
      var prefix = (kind === 'mr' ? 'merge_request.' : 'issue.') + 'comment';
      entries.push({ at: at, id: id, event: mkNote(note.id, prefix, at, eventsRef(data) + ' 新评论(' + author + '):' + String(note.body || '').replace(/\s+/g, ' '), extra) });
    }
  }
  return { entries: entries, actionableCount: actionableCount, reopenedAt: reopenedAt, hasSystemChange: hasSystemChange };
}

/** 处理单个对象:返回 true 表示全部事件已入队并提交完整快照,返回 false 表示待发队列已满、保留续读位点。 */
async function eventsHandle(conn, kind, item, me, baselineAt, cursorKey, protectFromMs) {
  var prev = eventsGetSnap(cursorKey, item.id);
  if (eventsItemUnchanged(prev, item)) return true;
  var resumingNotesOnly = Boolean(prev && prev.notesIncomplete && prev.updatedAt === String(item.updated_at || '') &&
    !(item.head_pipeline && prev.pipeline !== String(item.head_pipeline.id) + ':' + String(item.head_pipeline.status)));
  var shouldReadNotes = !prev ? eventsTimeMs(item.updated_at) >= baselineAt : (Boolean(prev.notesIncomplete) || prev.updatedAt !== String(item.updated_at || ''));
  var watermark = eventsNoteWatermark(prev, baselineAt);
  var notesInfo = shouldReadNotes ? await eventsNotes(conn, kind, item, me, watermark) : null;
  var diff = resumingNotesOnly ? { snap: Object.assign({}, prev, { notesIncomplete: false }), events: [] } : eventsDiff(conn, kind, item, me, prev, baselineAt, notesInfo);
  if (!eventsCanQueueAll(diff.events)) return false;
  for (var i = 0; i < diff.events.length; i++) eventsTryQueue(diff.events[i]);

  var noteAt = watermark.at;
  var noteIds = watermark.ids ? watermark.ids.slice() : null;
  var notesIncomplete = false;
  for (var j = 0; notesInfo && j < notesInfo.entries.length; j++) {
    var entry = notesInfo.entries[j];
    if (entry.event && !eventsTryQueue(entry.event)) { notesIncomplete = true; break; }
    // 同一毫秒内保留全部已处理评论 ID(无截断);一旦推进到更新的时间戳即自然重置为单元素数组。
    if (noteIds === null || entry.at > noteAt) { noteAt = entry.at; noteIds = entry.id ? [entry.id] : []; }
    else if (entry.at === noteAt && entry.id && noteIds.indexOf(entry.id) < 0) noteIds.push(entry.id);
  }
  diff.snap.noteAt = noteAt;
  diff.snap.noteIds = noteIds;
  diff.snap.notesIncomplete = notesIncomplete;
  eventsRemember(cursorKey, item.id, diff.snap, protectFromMs);
  return !notesIncomplete;
}

async function eventsList(url) {
  var r = await api({ url: url });
  if (r.err) throw new Error(r.err);
  return Array.isArray(r.data) ? r.data : [];
}

function eventsTargetStreams(base, target, kind, me) {
  var seg = kind === 'mr' ? 'merge_requests' : 'issues';
  if (target.project) return [{ url: base + '/projects/' + encodeURIComponent(target.project) + '/' + seg, params: { scope: 'all' } }];
  var list = [{ url: base + '/' + seg, params: { scope: 'created_by_me' } }, { url: base + '/' + seg, params: { scope: 'assigned_to_me' } }];
  if (kind === 'mr' && me) list.push({ url: base + '/' + seg, params: { scope: 'all', reviewer_username: me.username } });
  return list;
}

/** 一个对象(project + iid)或一组对象(项目 / 与我相关)。返回是否仍有未处理完的对象留待下一轮继续。 */
async function eventsPollTarget(target, conn, me) {
  var base = 'https://' + conn.host + '/api/v4';
  var kinds = (target.kinds.mr ? ['mr'] : []).concat(target.kinds.issue ? ['issue'] : []);
  var anyRemaining = false;
  for (var i = 0; i < kinds.length; i++) {
    var kind = kinds[i];
    var seg = kind === 'mr' ? 'merge_requests' : 'issues';
    var cursorKey = conn.host + '|' + target.key + '|' + kind;
    var cycleStart = Date.now();
    var cur = eventsGetCursor(cursorKey, cycleStart);
    var protectFromMs = cur.resumeAt - 1000;
    if (target.iid) {
      var one = await api({ url: base + '/projects/' + encodeURIComponent(target.project) + '/' + seg + '/' + target.iid });
      if (one.err) {
        if (/HTTP 404|不存在/.test(one.err)) { eventsSetCursor(cursorKey, cur.baselineAt, cycleStart); continue; }
        throw new Error(one.err);
      }
      if (cur.firstRun) {
        eventsRemember(cursorKey, one.data.id, eventsDiff(conn, kind, one.data, me, null, Infinity, null).snap, protectFromMs);
        eventsSetCursor(cursorKey, cur.baselineAt, cycleStart);
      } else if (await eventsHandle(conn, kind, one.data, me, cur.baselineAt, cursorKey, protectFromMs)) {
        eventsSetCursor(cursorKey, cur.baselineAt, cycleStart);
      } else {
        anyRemaining = true;
      }
      continue;
    }
    var streams = eventsTargetStreams(base, target, kind, me);
    var seen = {};
    var items = [];
    if (cur.firstRun) {
      for (var is = 0; is < streams.length; is++) {
        var initPage = await eventsList(streams[is].url + qs(Object.assign({}, streams[is].params, { order_by: 'updated_at', sort: 'desc', per_page: EVENTS_LIST_PER_PAGE })));
        for (var ip = 0; ip < initPage.length; ip++) {
          if (initPage[ip] && initPage[ip].id !== undefined && !seen[initPage[ip].id]) { seen[initPage[ip].id] = 1; items.push(initPage[ip]); }
        }
      }
      for (var b = 0; b < items.length; b++) {
        eventsRemember(cursorKey, items[b].id, eventsDiff(conn, kind, items[b], me, null, Infinity, null).snap, protectFromMs);
      }
      eventsSetCursor(cursorKey, cur.baselineAt, cycleStart);
      continue;
    }
    var after = new Date(protectFromMs).toISOString();
    var stoppedEarly = false;
    var scopeCutoff = Infinity;
    var nextPages = {};
    var usedPageOffset = false;
    for (var s = 0; s < streams.length; s++) {
      var startPage = (cur.pages && cur.pages[s]) || 1;
      if (startPage > 1) usedPageOffset = true;
      var streamChanged = 0;
      var firstChangedPage = 0;
      var hitStreamCap = false;
      for (var offset = 0; offset < EVENTS_MAX_PAGES; offset++) {
        var sp = startPage + offset;
        var sPage = await eventsList(streams[s].url + qs(Object.assign({}, streams[s].params, { updated_after: after, order_by: 'updated_at', sort: 'asc', per_page: EVENTS_LIST_PER_PAGE, page: sp })));
        for (var p = 0; p < sPage.length; p++) {
          var cand = sPage[p];
          if (!cand || cand.id === undefined) continue;
          if (!eventsItemUnchanged(eventsGetSnap(cursorKey, cand.id), cand)) {
            if (!firstChangedPage) firstChangedPage = sp;
            streamChanged++;
          }
          if (!seen[cand.id]) { seen[cand.id] = 1; items.push(cand); }
        }
        if (sPage.length < EVENTS_LIST_PER_PAGE) break;
        if (streams.length === 1 && streamChanged > EVENTS_MAX_CHANGED_PER_TARGET) { stoppedEarly = true; hitStreamCap = true; break; }
        if (offset === EVENTS_MAX_PAGES - 1) {
          stoppedEarly = true;
          hitStreamCap = true;
          var tailAt = eventsTimeMs(sPage[sPage.length - 1] && sPage[sPage.length - 1].updated_at);
          if (tailAt && tailAt < scopeCutoff) scopeCutoff = tailAt;
        }
      }
      if (firstChangedPage) nextPages[s] = firstChangedPage;
      else if (hitStreamCap) nextPages[s] = startPage + Math.floor(EVENTS_MAX_PAGES / 2);
    }
    if (streams.length > 1) items.sort(function (a, b) { return eventsTimeMs(a.updated_at) - eventsTimeMs(b.updated_at); });
    var handled = 0;
    var lastHandledAt = cur.resumeAt;
    for (var n = 0; n < items.length; n++) {
      var item = items[n];
      if (eventsTimeMs(item.updated_at) > scopeCutoff) { stoppedEarly = true; break; }
      if (eventsItemUnchanged(eventsGetSnap(cursorKey, item.id), item)) continue;
      if (handled >= EVENTS_MAX_CHANGED_PER_TARGET || eventsState.pending.length >= EVENTS_PENDING_LIMIT) { stoppedEarly = true; break; }
      handled++;
      if (!(await eventsHandle(conn, kind, item, me, cur.baselineAt, cursorKey, protectFromMs))) { stoppedEarly = true; break; }
      var itemAt = eventsTimeMs(item.updated_at);
      if (itemAt > lastHandledAt) lastHandledAt = itemAt;
    }
    if (stoppedEarly) {
      var nextResume = (!usedPageOffset && lastHandledAt > cur.resumeAt) ? lastHandledAt : cur.resumeAt;
      var keepVerify = cur.verify && handled === 0 && nextResume === cur.resumeAt;
      eventsSetCursor(cursorKey, cur.baselineAt, nextResume, nextResume > cur.resumeAt ? null : nextPages, keepVerify);
      anyRemaining = true;
    } else if (usedPageOffset && (!cur.verify || handled > 0)) {
      eventsSetCursor(cursorKey, cur.baselineAt, cur.resumeAt, null, true);
      anyRemaining = true;
    } else {
      eventsSetCursor(cursorKey, cur.baselineAt, cycleStart);
    }
  }
  return anyRemaining;
}

/** 整个项目:读有更新的流水线,出结果的找到对应 MR 后发「流水线」事件。返回是否仍有未查完的流水线。 */
async function eventsPollPipelines(target, conn, me) {
  var base = 'https://' + conn.host + '/api/v4/projects/' + encodeURIComponent(target.project);
  var cursorKey = conn.host + '|' + target.key + '|pipelines';
  var cycleStart = Date.now();
  var cur = eventsGetCursor(cursorKey, cycleStart);
  var protectFromMs = cur.resumeAt - 1000;
  if (cur.firstRun) {
    var initPipes = await eventsList(base + '/pipelines' + qs({ order_by: 'updated_at', sort: 'desc', per_page: EVENTS_LIST_PER_PAGE }));
    var initActive = false;
    for (var ip = 0; ip < initPipes.length; ip++) {
      if (!initPipes[ip] || initPipes[ip].id === undefined) continue;
      var s0 = String(initPipes[ip].status || '');
      if (EVENTS_PIPELINE_ACTIVE[s0]) initActive = true;
      eventsRemember(cursorKey, initPipes[ip].id, { status: s0, updatedAt: String(initPipes[ip].updated_at || '') }, protectFromMs);
    }
    eventsState.pipelinesActive[cursorKey] = initActive;
    eventsSetCursor(cursorKey, cur.baselineAt, cycleStart);
    return false;
  }
  var after = new Date(protectFromMs).toISOString();
  var startPage = (cur.pages && cur.pages[0]) || 1;
  var rechecked = eventsState.rechecked[cursorKey] || (eventsState.rechecked[cursorKey] = {});
  var unrecheckedLeft = 0, lookups = 0, recheckLookups = 0, firstPendingPage = 0;
  var active = false, stoppedEarly = false, hasUnconfirmed = false, hitPageCap = false;
  var unconfirmedMinAt = Infinity, lastHandledAt = cur.resumeAt;
  var markUnconfirmed = function (at) {
    hasUnconfirmed = true;
    var uAt = at || cur.resumeAt;
    if (uAt < unconfirmedMinAt) unconfirmedMinAt = uAt;
  };
  for (var offset = 0; offset < EVENTS_MAX_PAGES; offset++) {
    var page = startPage + offset;
    var pipelines = await eventsList(base + '/pipelines' + qs({ updated_after: after, order_by: 'updated_at', sort: 'asc', per_page: EVENTS_LIST_PER_PAGE, page: page }));
    for (var i = 0; i < pipelines.length; i++) {
      var p = pipelines[i];
      if (!p || p.id === undefined) continue;
      var status = String(p.status || '');
      var prev = eventsGetSnap(cursorKey, p.id);
      var pAt = eventsTimeMs(p.updated_at);
      if (EVENTS_PIPELINE_ACTIVE[status]) {
        active = true;
        eventsRemember(cursorKey, p.id, { status: status, updatedAt: String(p.updated_at || '') }, protectFromMs);
        if (pAt > lastHandledAt) lastHandledAt = pAt;
        continue;
      }
      if ((prev && prev.status === status && !prev.pending) || !EVENTS_PIPELINE_DONE[status] || (!prev && pAt < cur.baselineAt)) {
        if (!prev || prev.status !== status) eventsRemember(cursorKey, p.id, { status: status, updatedAt: String(p.updated_at || '') }, protectFromMs);
        if (pAt > lastHandledAt) lastHandledAt = pAt;
        continue;
      }
      var isRecheck = Boolean(prev && prev.status === status && prev.pending);
      if (isRecheck && rechecked[p.id]) { markUnconfirmed(pAt); continue; }
      if (!firstPendingPage) firstPendingPage = page;
      if (eventsState.pending.length >= EVENTS_PENDING_LIMIT || (!isRecheck && lookups >= EVENTS_PIPELINE_LOOKUPS)) { stoppedEarly = true; break; }
      if (isRecheck && recheckLookups >= EVENTS_PIPELINE_LOOKUPS) { unrecheckedLeft++; markUnconfirmed(pAt); continue; }
      if (isRecheck) { recheckLookups++; rechecked[p.id] = 1; } else lookups++;
      var deliveredIids = (isRecheck && prev.iids) ? Object.assign({}, prev.iids) : {};
      var matchedMrs = [];
      var uncertain = false;
      var m = /^refs\/merge-requests\/([0-9]+)\//.exec(String(p.ref || ''));
      if (m) {
        var one = await api({ url: base + '/merge_requests/' + m[1] });
        if (one.err && !/HTTP 404|不存在/.test(one.err)) throw new Error(one.err);
        if (!one.err && one.data && one.data.iid !== undefined) matchedMrs.push(one.data);
      } else if (p.ref) {
        var pBranch = String(p.ref);
        var pSha = String(p.sha || '').trim();
        if (!pSha) {
          uncertain = true;
        } else {
          for (var mp = 1; mp <= EVENTS_MAX_PAGES; mp++) {
            var found = await eventsList(base + '/merge_requests' + qs({ source_branch: pBranch, state: 'opened', per_page: 100, page: mp }));
            for (var fi = 0; fi < found.length; fi++) {
              var cand = found[fi];
              if (!cand || cand.iid === undefined) continue;
              var candBranch = cand.source_branch !== undefined ? String(cand.source_branch) : '';
              if (candBranch && candBranch !== pBranch) continue;
              var candSha = String(cand.sha || '').trim();
              if (candSha && candSha !== pSha) continue;
              var targetProj = cand.target_project_id !== undefined ? cand.target_project_id : cand.project_id;
              if (cand.source_project_id !== undefined && targetProj !== undefined && String(cand.source_project_id) !== String(targetProj)) continue;
              if (!candBranch || !candSha || cand.source_project_id === undefined || targetProj === undefined) { uncertain = true; continue; }
              matchedMrs.push(cand);
            }
            if (found.length < 100) break;
            if (mp === EVENTS_MAX_PAGES) uncertain = true;
          }
        }
      }
      var queueBlocked = false;
      for (var mi = 0; mi < matchedMrs.length; mi++) {
        var mrItem = matchedMrs[mi];
        if (deliveredIids[mrItem.iid]) continue;
        var data = eventsBase(conn, 'mr', mrItem, me);
        var pipeEvent = eventsBuildEvent('pipeline', 'pipeline:' + p.id + ':' + status, '流水线' + status, mrItem, data, { pipelineId: Number(p.id), pipelineStatus: status }, pAt || cycleStart);
        if (!eventsTryQueue(pipeEvent)) { queueBlocked = true; break; }
        deliveredIids[mrItem.iid] = 1;
      }
      eventsRemember(cursorKey, p.id, { status: status, updatedAt: String(p.updated_at || ''), pending: queueBlocked || uncertain, iids: deliveredIids }, protectFromMs);
      if (queueBlocked) { stoppedEarly = true; break; }
      if (uncertain) { markUnconfirmed(pAt); continue; }
      if (pAt > lastHandledAt) lastHandledAt = pAt;
    }
    if (stoppedEarly || pipelines.length < EVENTS_LIST_PER_PAGE) break;
    if (offset === EVENTS_MAX_PAGES - 1) { stoppedEarly = true; hitPageCap = true; }
  }
  var rotationReset = false;
  if (!stoppedEarly && !hitPageCap && unrecheckedLeft === 0 && Object.keys(rechecked).length > 0) {
    eventsState.rechecked[cursorKey] = {};
    rotationReset = true;
  }
  var incomplete = stoppedEarly || hasUnconfirmed;
  eventsState.pipelinesActive[cursorKey] = incomplete ? true : active;
  if (incomplete) {
    var nextPipeResume = (startPage === 1 && lastHandledAt > cur.resumeAt) ? lastHandledAt : cur.resumeAt;
    if (unconfirmedMinAt < nextPipeResume) nextPipeResume = unconfirmedMinAt < cur.resumeAt ? cur.resumeAt : unconfirmedMinAt;
    var nextPipePage = rotationReset ? 1 : (firstPendingPage || (hitPageCap ? startPage + Math.floor(EVENTS_MAX_PAGES / 2) : startPage));
    var keepPipeVerify = cur.verify && lookups === 0 && recheckLookups === 0 && !rotationReset && nextPipeResume === cur.resumeAt;
    eventsSetCursor(cursorKey, cur.baselineAt, nextPipeResume, (nextPipeResume > cur.resumeAt || nextPipePage <= 1) ? null : { 0: nextPipePage }, keepPipeVerify);
    return true;
  }
  if (startPage > 1 && (!cur.verify || lookups > 0 || recheckLookups > 0 || rotationReset)) {
    eventsSetCursor(cursorKey, cur.baselineAt, cur.resumeAt, null, true);
    eventsState.pipelinesActive[cursorKey] = true;
    return true;
  }
  eventsSetCursor(cursorKey, cur.baselineAt, cycleStart);
  return false;
}

/** 项目动态最新一条有没有变;仅在整轮处理完且无积压时提交新动态 ID,避免中途报错或限额截断后不再续跑。 */
async function eventsProjectProbe(target, conn) {
  var key = conn.host + '|' + target.key;
  var r = await api({ url: 'https://' + conn.host + '/api/v4/projects/' + encodeURIComponent(target.project) + '/events' + qs({ per_page: 1 }) });
  if (r.err) throw new Error(r.err);
  var top = Array.isArray(r.data) && r.data[0] ? String(r.data[0].id) : '';
  var known = Object.prototype.hasOwnProperty.call(eventsState.activity, key);
  return {
    changed: !known || eventsState.activity[key] !== top,
    commit: function () { eventsState.activity[key] = top; },
  };
}

async function eventsReport(status) {
  if (eventsState.status === status) return;
  var r = await cindy.send({ type: 'routine-request', action: 'status', status: status });
  if (r && r.ok) eventsState.status = status;
}

async function eventsFlush(budget) {
  while (eventsState.pending.length && budget.left > 0) {
    var r = await cindy.send({ type: 'routine-request', action: 'publish', event: eventsState.pending[0] });
    if (!r || !r.ok) return false; // 保留投递 ID,下个周期重试
    eventsState.pending.shift();
    budget.left--;
  }
  return true;
}

/**
 * 一个轮询周期;返回下次间隔。null:宿主不支持订阅,停止;'idle':没有订阅,
 * 等宿主推送新订阅再开始。
 */
async function eventsCycle() {
  var budget = { left: EVENTS_PUBLISH_PER_CYCLE };
  if (eventsState.subscriptions === null) {
    var res = await cindy.send({ type: 'routine-request', action: 'subscriptions' });
    if (!res || !res.ok) {
      if (res && /Unknown routine operation|not declared/.test(String(res.message || ''))) return null;
      return EVENTS_POLL_MS;
    }
    // 宿主在这之后推送的订阅更新,优先于这次取到的(异步期间可能已经到了)。
    if (eventsState.subscriptions === null) eventsState.subscriptions = Array.isArray(res.subscriptions) ? res.subscriptions : [];
  }
  var targets = eventsTargetsFrom(eventsState.subscriptions);
  if (!targets.length) {
    await eventsFlush(budget);
    return eventsState.pending.length ? EVENTS_POLL_MS : 'idle';
  }
  if (eventsState.pending.length) {
    var flushed = await eventsFlush(budget);
    if (!flushed || eventsState.pending.length >= EVENTS_PENDING_LIMIT) {
      if (!flushed) await eventsReport('error');
      return EVENTS_POLL_MS;
    }
  }
  var sweep = eventsState.cycle++ % EVENTS_SWEEP_EVERY === 0;
  var conns = await eventsConnections();
  if (!conns.length) {
    await eventsReport('disconnected');
    return EVENTS_POLL_MS;
  }
  var failed = 0;
  var attempted = 0;
  for (var i = 0; i < targets.length; i++) {
    var picked = eventsConnectionsFor(targets[i], conns);
    for (var j = 0; j < picked.length; j++) {
      attempted++;
      try {
        var me = await eventsMe(picked[j]);
        var target = targets[i];
        var whole = Boolean(target.project && !target.iid);
        var probe = whole ? await eventsProjectProbe(target, picked[j]) : { changed: true, commit: null };
        var backlogKey = picked[j].host + '|' + target.key;
        var targetHasMore = false;
        if (probe.changed || sweep || eventsState.targetBacklog[backlogKey]) {
          targetHasMore = await eventsPollTarget(target, picked[j], me);
          eventsState.targetBacklog[backlogKey] = targetHasMore;
        }
        var pipelineKey = picked[j].host + '|' + target.key + '|pipelines';
        var pipeHasMore = false;
        if (whole && target.pipelines && (probe.changed || sweep || eventsState.pipelinesActive[pipelineKey])) {
          pipeHasMore = await eventsPollPipelines(target, picked[j], me);
        }
        if (probe.commit && !targetHasMore && !pipeHasMore) probe.commit();
      } catch (e) {
        failed++;
      }
    }
  }
  var flushOk = await eventsFlush(budget);
  await eventsReport(attempted === 0 ? 'disconnected' : (failed > 0 || !flushOk) ? 'error' : 'listening');
  return EVENTS_POLL_MS;
}

function eventsSchedule(delay) {
  if (eventsState.stopped) return;
  if (eventsState.timer) clearTimeout(eventsState.timer);
  eventsState.timer = setTimeout(function () {
    eventsState.timer = null;
    if (eventsState.running) { eventsState.wake = true; return; }
    eventsState.running = true;
    eventsState.wake = false;
    var done = function (next) {
      eventsState.running = false;
      if (next === null) { eventsState.stopped = true; return; }
      // 运行期间宿主推来了新订阅:马上按新订阅再跑一轮。
      if (eventsState.wake) return eventsSchedule(0);
      if (next !== 'idle') eventsSchedule(next);
    };
    eventsCycle().then(done, function () { done(EVENTS_POLL_MS); });
  }, delay);
  if (eventsState.timer && typeof eventsState.timer.unref === 'function') eventsState.timer.unref();
}

/** 宿主推送的订阅(用户新建、修改、暂停或删除了相关自动化)。 */
function eventsSubscriptionsChanged(subscriptions) {
  eventsState.subscriptions = subscriptions;
  if (eventsState.running) eventsState.wake = true;
  else eventsSchedule(0);
}

if (typeof cindy !== 'undefined' && cindy && typeof cindy.send === 'function' && typeof setTimeout === 'function') eventsSchedule(3000);


/* ── 派单 ──────────────────────────────────────────────────────────── */

cindy.onHostMessage(async function (msg) {
  if (msg && msg.type === 'host-context-changed') {
    hostLocale = normalizeLocale(msg.context && msg.context.locale);
    return;
  }
  if (msg && msg.type === 'event' && msg.name === 'card-action') {
    try {
      await ensureLocale();
      await enqueuePr(function () { return runCardClick(msg, function () { return prCardAction(msg); }); });
    } catch (e) {
      // 出错时 runCardClick 已回 rejected(新版宿主提示这次没执行);旧版宿主由超时兜底收口。
    }
    return;
  }
  if (msg && msg.type === 'routine-subscriptions' && Array.isArray(msg.subscriptions)) {
    eventsSubscriptionsChanged(msg.subscriptions);
    return;
  }
  if (!msg || msg.type !== 'tool-call') return;
  try {
    if (msg.tool === 'mr_card' || msg.tool === 'mr_follow_settings') await ensureLocale();
    var r;
    if (msg.tool === 'list_tools') {
      r = listTools(msg.args || {});
    } else if (msg.tool === 'call_tool') {
      r = await callTool(msg.args || {}, msg.callId);
    } else if (msg.tool === 'mr_follow_settings') {
      var settings = await readPrSettings();
      r = settings.unreadable
        ? fail(t('prSettingsReadFailed'))
        : { ok: true, result: { settings: prSettingsForAgent(settings, settings.autoFollow) } };
    } else if (msg.tool === 'read_settings') {
      r = await readAgentSetting(msg.args || {});
    } else if (msg.tool === 'update_settings') {
      r = await updateAgentSetting(msg.args || {});
    } else if (msg.tool === 'mr_card') {
      r = await enqueuePr(function () { return prCardTool(msg.args || {}, msg.callId); });
    } else {
      r = fail('未知工具:' + msg.tool);
    }
    if (r.ok) {
      cindy.send({ type: 'tool-result', callId: msg.callId, ok: true, result: r.result });
    } else {
      cindy.send({ type: 'tool-result', callId: msg.callId, ok: false, message: r.message });
    }
  } catch (err) {
    cindy.send({
      type: 'tool-result',
      callId: msg.callId,
      ok: false,
      message: 'GitLab 工具执行失败:' + (err && err.message ? err.message : String(err)),
    });
  }
});
