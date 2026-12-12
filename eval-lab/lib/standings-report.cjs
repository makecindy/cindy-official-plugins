const {aggregate,configTags,formatTokens,formatMetric}=require('../standings.js');
const EvalCharts=require('../charts.js');
const EvalShareCard=require('../share-card.js');
const esc=x=>String(x??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
module.exports=function(rows,options){
 if(!Array.isArray(options.questions)||options.questions.length>1000||!['latest','average'].includes(options.mode))throw Error('Invalid standings options');
 const locale=options.locale??'zh-CN',{translate}=require('../i18n.js'),t=(text,params)=>translate(locale,text,params);
 const groups=aggregate(rows,options.questions,options.mode),mode=t(options.mode==='average'?'历次平均':'最新成绩');
 const providers=new Map(),sourceKey=g=>JSON.stringify([g.provider,g.agentDeviceId||'']);
 for(const g of groups)if(!providers.has(sourceKey(g)))providers.set(sourceKey(g),providers.size+1);
 const source=g=>t('来源')+' '+providers.get(sourceKey(g));
 const eff=g=>g.executedEfforts?.length?g.effort+' → '+g.executedEfforts.join('/'):g.effort;
 const fmtDur=s=>{if(!Number.isFinite(s)||s<0)return t('未知');const r=Math.round(s);if(r<60)return r+' s';const m=Math.floor(r/60),sec=r%60;if(m<60)return `${m}m ${sec}s`;return `${Math.floor(m/60)}h ${m%60}m`;};
 const toneOf=n=>n==null?'tone-neutral':n>=0.8?'tone-high':n>=0.4?'tone-mid':'tone-low';
 const entries=EvalCharts.enrichRows(groups,{label:g=>g.model,effort:eff,tags:(g,mixedPerm)=>[...(g.fast==='ultrafast'?['Ultrafast']:g.fast===true?['Fast']:[]),...(mixedPerm&&g.permissionMode?[t(g.permissionMode==='bypassPermissions'?'完全权限':'Auto 审批')]:[])]});
 const entriesByKey=new Map(entries.map(entry=>[entry.key,entry]));
 const completeEntries=entries.filter(e=>e.complete);
 const autoCollapse=EvalCharts.shouldAutoCollapseEfforts(entries);
 const costScatterBase=EvalCharts.visibleEntriesForScatter(entries,autoCollapse,[],{axis:'cost'});
 const timeScatterBase=EvalCharts.visibleEntriesForScatter(entries,autoCollapse,[],{axis:'time'});
 const costScatter=costScatterBase.filter(e=>e.avgCostUSD!=null).length>=2?costScatterBase:entries;
 const timeScatter=timeScatterBase.filter(e=>e.avgDurationSeconds!=null).length>=2?timeScatterBase:entries;
 const hasCostPareto=entries.filter(e=>e.avgCostUSD!=null).length>=2;
 const hasTimePareto=entries.filter(e=>e.avgDurationSeconds!=null).length>=2;
 const costPareto=hasCostPareto?EvalCharts.renderParetoSectionHTML(costScatter,'cost',{t,collapsedHiddenCount:Math.max(0,entries.length-costScatter.length)}):{html:'',frontierKeys:new Set()};
 const timePareto=hasTimePareto?EvalCharts.renderParetoSectionHTML(timeScatter,'time',{t,collapsedHiddenCount:Math.max(0,entries.length-timeScatter.length)}):{html:'',frontierKeys:new Set()};
 const barTrioHtml=entries.length?EvalCharts.renderHorizontalComparisonHTML(entries,{t,uid:'exp',staticTabs:true,collapseEfforts:autoCollapse}):'';
 // KPI strip
 let kpiHtml='';
 if(groups.length){
  const top=groups[0],topPct=top.required?(top.total/top.required*100).toFixed(1)+'%':'0%',completeCount=groups.filter(x=>x.complete).length;
  const speedPool=(completeEntries.length?completeEntries:entries).filter(e=>e.avgDurationSeconds!=null).sort((a,b)=>a.avgDurationSeconds-b.avgDurationSeconds);
  const costPool=(completeEntries.length?completeEntries:entries).filter(e=>e.avgCostUSD!=null).sort((a,b)=>a.avgCostUSD-b.avgCostUSD);
  const fastest=speedPool[0],cheapest=costPool[0];
  const card2=fastest
   ?`<div class="kpi-card"><div class="kpi-label">${esc(t('最快单题耗时'))}</div><div class="kpi-value">${esc(EvalCharts.fmtDurationShort(fastest.avgDurationSeconds))} <span class="muted">/ ${esc(t('题'))}</span></div><div class="kpi-sub">${esc(fastest.name)} · ${fastest.scorePct.toFixed(1)}%</div></div>`
   :`<div class="kpi-card"><div class="kpi-label">${esc(t('参评配置'))}</div><div class="kpi-value">${groups.length}</div><div class="kpi-sub">${esc(completeCount?t('{count} 组已测齐',{count:completeCount}):t('尚无完整测齐配置'))}</div></div>`;
  const card3=cheapest
   ?`<div class="kpi-card"><div class="kpi-label">${esc(t('最低单题费用'))}</div><div class="kpi-value">${esc(EvalCharts.fmtCostShort(cheapest.avgCostUSD))} <span class="muted">/ ${esc(t('题'))}</span></div><div class="kpi-sub">${esc(cheapest.name)} · ${cheapest.scorePct.toFixed(1)}%</div></div>`
   :`<div class="kpi-card"><div class="kpi-label">${esc(t('最高分耗时 / 费用'))}</div><div class="kpi-value">${esc(top.totalDurationSeconds==null?t('未知'):fmtDur(top.totalDurationSeconds))}</div><div class="kpi-sub">${esc(top.totalTokens==null?t('未知'):formatTokens(top.totalTokens)+' tokens')} · ${esc(top.costUSD==null?t('未知'):'$'+top.costUSD.toFixed(2))}</div></div>`;
  kpiHtml=`<div class="kpi-strip"><div class="kpi-card"><div class="kpi-label">${esc(t('当前最高分'))}</div><div class="kpi-value">${top.total.toFixed(2)} <span class="muted">/ ${top.required} · ${topPct}</span></div><div class="kpi-sub">${esc([top.model,eff(top)].filter(Boolean).join(' · '))}</div></div>${card2}${card3}<div class="kpi-card"><div class="kpi-label">${esc(t('题库与参评规模'))}</div><div class="kpi-value">${options.questions.length} ${esc(t('道题'))} <span class="muted">· ${groups.length} ${esc(t('组'))}</span></div><div class="kpi-sub">${esc(completeCount?t('{count} 组已测齐',{count:completeCount}):t('尚无完整测齐配置'))} · ${esc(mode)}</div></div></div>`;
 }
 // Ranked leaderboard table (Source N occurrence #1)
 const tableRows=groups.map((g,i)=>{
  const pct=g.required?Math.min(100,Math.max(0,g.total/g.required*100)):0,ratio=g.required?g.total/g.required:0,tone=toneOf(g.answered?ratio:null);
  const rankBadge=g.complete?`<span class="rank${i===0?' rank-1':''}">${i+1}</span>`:`<span class="rank">—</span>`;
  const fBadge=costPareto.frontierKeys.has(g.key)?`<span class="pill tone-high">★ ${esc(t('性价比前沿'))}</span>`:timePareto.frontierKeys.has(g.key)?`<span class="pill tone-info">★ ${esc(t('速度前沿'))}</span>`:'';
  const {avgDurationSeconds:avgDur,avgCostUSD:avgCost}=entriesByKey.get(g.key)||{};
  const timeCell=avgDur==null?(g.totalDurationSeconds==null?t('未知'):esc(fmtDur(g.totalDurationSeconds))):`<strong>${esc(EvalCharts.fmtDurationShort(avgDur))}/${esc(t('题'))}</strong><small>${esc(fmtDur(g.totalDurationSeconds))}</small>`;
  const costCell=g.costUSD==null?t('未知'):(avgCost!=null?`<strong>${esc(EvalCharts.fmtCostShort(avgCost))}/${esc(t('题'))}</strong><small>${esc(EvalCharts.fmtCostTotal(g.costUSD))}</small>`:esc(EvalCharts.fmtCostTotal(g.costUSD)));
  return `<tr><td class="col-rank">${rankBadge}</td><td><div class="model-cell"><strong>${esc(g.model)}</strong> · ${esc([eff(g),...configTags(g,t)].join(' · '))} ${fBadge}</div><small>${esc(g.harness)} · ${esc(source(g))}${g.interruptedCount?' · '+esc(t('含应用重启中断')):''}</small></td><td class="col-score"><div class="score-inline"><strong>${g.total.toFixed(2)}${g.complete?' / '+g.required:''}</strong><span class="pill ${tone}">${pct.toFixed(0)}%</span></div><div class="score-bar"><span class="score-fill ${tone}" style="width:${pct.toFixed(1)}%"></span></div>${g.complete?'':'<small>'+esc(t('已得分 · 待补测'))+'</small>'}</td><td class="num">${g.answered} / ${g.required}</td><td class="num">${timeCell}</td><td class="num">${g.totalTokens==null?t('未知'):esc(formatTokens(g.totalTokens))}</td><td class="num">${costCell}</td></tr>`;
 }).join('');
 // Per-question comparison matrix (no Source N repeated here)
 let matrixHtml='';
 if(groups.length>=2&&options.questions.length>=2){
  const bestByQ=options.questions.map((_,qi)=>{const sc=groups.map(g=>g.details[qi]?.score).filter(s=>s!=null);return sc.length?Math.max(...sc):null;});
  matrixHtml=`<section class="sec"><h2>${esc(t('多模型逐题对比'))}</h2><div class="card scroll"><table class="matrix"><thead><tr><th class="idx">#</th><th>${esc(t('题目'))}</th>${groups.map((g,gi)=>`<th class="mcol"><strong>${g.complete?'#'+(gi+1)+' ':''}${esc(g.model)}</strong><small>${esc([eff(g),...configTags(g,t)].join(' · '))}</small><span class="mtot">${g.total.toFixed(2)} / ${g.required}</span></th>`).join('')}</tr></thead><tbody>${options.questions.map((q,qi)=>`<tr><td class="idx">${qi+1}</td><td class="qtitle">${esc(q.title||q.questionId)}<small>${esc(q.revision||'')}</small></td>${groups.map(g=>{const d=g.details[qi],s=d?.score,tone=toneOf(s),isBest=s!=null&&bestByQ[qi]!=null&&s===bestByQ[qi]&&s>0,m0=d?.metrics?.[0]?formatMetric(d.metrics[0],t('未过门禁')):'';return `<td class="mcell${isBest?' is-best':''}"><span class="pill ${tone}">${s==null?esc(t(d?.recentBlocked?'受阻':'待补测')):s.toFixed(2)}</span>${m0?`<small class="mmetric">${esc(m0)}</small>`:''}</td>`;}).join('')}</tr>`).join('')}</tbody></table></div></section>`;
 }
 // Per-model collapsible details (Source N occurrence #2)
 const detailsHtml=groups.length?`<section class="sec"><h2>${esc(t('各配置逐题明细'))}</h2><div class="card details-card">${groups.map(g=>`<details><summary>${esc(g.model)} · ${esc(eff(g))} · ${esc(g.harness)} · ${esc(source(g))} · ${esc(t('各题成绩'))}</summary><ul>${g.details.map(d=>`<li>${esc(d.question.title||d.question.questionId)}${locale==='zh-CN'?'：':': '}${d.score==null?esc(t('待补测')):d.score.toFixed(2)+' / 1'}${d.durationSeconds!=null?' · '+esc(fmtDur(d.durationSeconds)):''}${d.recentBlocked?esc(t('（最近一次环境受阻）')):''}${d.interrupted?' · '+esc(t('含应用重启中断')):''} · ${d.records.length} ${esc(t('份记录'))}${d.metrics?'<small>'+d.metrics.map(m=>esc(formatMetric(m,t('未过门禁')))).join(' · ')+'</small>':''}</li>`).join('')}</ul></details>`).join('')}</div></section>`:'';
 const css=`
:root{--bg:#f8f8f6;--paper:#fff;--text:#262626;--muted:#737373;--line:#d7d7d4;--hover:#e9e9e6;--good-fg:#15803d;--good-bg:rgba(21,128,61,.12);--warn-fg:#b45309;--warn-bg:rgba(180,83,9,.13);--bad-fg:#b42318;--bad-bg:rgba(180,35,24,.11);--info-fg:#2563eb;--info-bg:rgba(37,99,235,.12)}
@media(prefers-color-scheme:dark){:root{--bg:#1f1f1e;--paper:#2a2a28;--text:#f0f0ee;--muted:#a3a3a0;--line:#3d3d3a;--hover:#383835;--good-fg:#4ade80;--warn-fg:#fbbf24;--bad-fg:#f87171;--info-fg:#60a5fa}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--text);font:14px/1.6 Inter,-apple-system,BlinkMacSystemFont,"Segoe UI",system-ui,sans-serif}
main{max-width:1120px;margin:0 auto;padding:36px 24px 56px}
header{margin-bottom:20px}h1{font-size:26px;letter-spacing:-.5px;margin:0 0 6px}h2{font-size:17px;font-weight:650;margin:0 0 12px}
p{margin:0 0 6px;color:var(--muted)}small{display:block;color:var(--muted);font-size:12px}
.muted{color:var(--muted);font-weight:400;font-size:13px}.sec{margin-top:24px}
.card{background:var(--paper);border:1px solid var(--line);border-radius:14px;overflow:hidden}
.scroll{overflow-x:auto}
.kpi-strip{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:10px;margin:16px 0 20px}
.kpi-card{background:var(--paper);border:1px solid var(--line);border-radius:12px;padding:14px 16px;min-width:0}
.kpi-label{font-size:11px;color:var(--muted);font-weight:500;margin-bottom:4px}
.kpi-value{font-size:20px;font-weight:700;letter-spacing:-.4px;font-variant-numeric:tabular-nums;line-height:1.25}
.kpi-sub{font-size:12px;color:var(--muted);margin-top:3px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
table{width:100%;border-collapse:collapse;font-size:13px}
th{padding:12px 14px;text-align:left;font-size:12px;font-weight:600;color:var(--muted);background:var(--bg);border-bottom:1px solid var(--line);white-space:nowrap}
td{padding:12px 14px;border-bottom:1px solid var(--line);vertical-align:middle}
tbody tr:last-child td{border-bottom:0}
.col-rank{width:46px;text-align:center}.col-score{min-width:155px}.num{text-align:right;white-space:nowrap;font-variant-numeric:tabular-nums}
.rank{display:inline-grid;place-items:center;width:26px;height:26px;border-radius:8px;background:var(--hover);color:var(--muted);font-size:12px;font-weight:700}
.rank.rank-1{background:var(--text);color:var(--bg)}
.model-cell{display:flex;align-items:center;gap:6px;flex-wrap:wrap}
.score-inline{display:flex;align-items:center;gap:8px;font-variant-numeric:tabular-nums}
.score-inline strong{font-size:16px;font-weight:700}
.score-bar{height:6px;border-radius:999px;background:var(--hover);overflow:hidden;margin-top:6px;max-width:140px}
.score-fill{display:block;height:100%;border-radius:999px;background:var(--text)}
.score-fill.tone-high{background:var(--good-fg)}.score-fill.tone-mid{background:var(--warn-fg)}.score-fill.tone-low{background:var(--bad-fg)}
.pill{display:inline-flex;align-items:center;font-size:11px;line-height:18px;padding:1px 8px;border-radius:999px;font-weight:600;white-space:nowrap}
.pill.tone-high{background:var(--good-bg);color:var(--good-fg)}.pill.tone-mid{background:var(--warn-bg);color:var(--warn-fg)}.pill.tone-low{background:var(--bad-bg);color:var(--bad-fg)}.pill.tone-info{background:var(--info-bg);color:var(--info-fg)}.pill.tone-neutral{background:var(--hover);color:var(--muted)}
.matrix th.idx,.matrix td.idx{width:36px;text-align:center;color:var(--muted)}
.matrix .qtitle{font-weight:500;min-width:210px}
.matrix .mcol{text-align:center;min-width:128px}.matrix .mcol strong{display:block;color:var(--text)}.matrix .mtot{display:block;margin-top:3px;color:var(--text);font-weight:700;font-variant-numeric:tabular-nums}
.matrix .mcell{text-align:center}.matrix .mcell.is-best{background:var(--good-bg)}.matrix .mmetric{font-size:11px;margin-top:4px;max-width:155px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;margin-left:auto;margin-right:auto}
.details-card{padding:0 18px}
.details-card details{border-bottom:1px solid var(--line);padding:14px 0}.details-card details:last-child{border-bottom:0}
.details-card summary{cursor:pointer;font-weight:600;font-size:13px}
ul{margin:10px 0 2px;padding-left:20px}li{margin:6px 0;font-size:13px}
.foot-note{margin-top:24px;font-size:12px;line-height:1.6}
.brand-kicker{display:flex;align-items:center;gap:10px;margin-bottom:12px;color:var(--text)}
.brand-kicker .cindy-wordmark{display:block;flex:none}
.brand-sep{width:1px;height:16px;background:var(--line)}
.brand-mod{font-size:13px;font-weight:600;color:var(--muted)}
.brand-foot{display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;margin-top:26px;padding-top:16px;border-top:1px solid var(--line);font-size:12px;color:var(--muted)}
.brand-foot-left{display:inline-flex;align-items:center;gap:10px;color:var(--text);font-weight:600}
@media(max-width:860px){.kpi-strip{grid-template-columns:repeat(2,minmax(0,1fr))}}
@media(max-width:560px){main{padding:24px 14px 40px}.kpi-strip{grid-template-columns:1fr}}
${EvalCharts.SHARED_CSS}`;
 const wordmarkHead=EvalShareCard.renderCindyWordmarkSVG({height:20,fill:'currentColor'});
 const wordmarkFoot=EvalShareCard.renderCindyWordmarkSVG({height:15,fill:'currentColor'});
 return `<!doctype html><html lang="${locale==='zh-CN'?'zh-CN':'en'}"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'"><title>${esc(options.title)} · ${esc(t('模型成绩'))}</title><style>${css}</style><main><header><div class="brand-kicker">${wordmarkHead}<span class="brand-sep" aria-hidden="true"></span><span class="brand-mod">${esc(t('评测工坊'))}</span></div><h1>${esc(options.title)}</h1><p>${esc(mode)} · ${esc(t('每题 1 分'))} · ${options.questions.length} ${esc(t('道题'))}</p><p>${esc(options.mode==='average'?t('每题先取有效作答平均分，再合计。'):t('每题取最近一次有效成绩，补测自动合并。'))} ${esc(t('环境失败不计分；不同题目版本不混算。未测齐的配置单独排列。'))}</p></header>${kpiHtml}${barTrioHtml}${costPareto.html}${timePareto.html}<section class="sec"><h2>${esc(t('综合排行榜'))}</h2><div class="card scroll"><table><thead><tr><th class="col-rank">#</th><th>${esc(t('模型 / 强度'))}</th><th>${esc(t('总成绩'))}</th><th class="num">${esc(t('已测题数'))}</th><th class="num">${esc(t('单题 / 总耗时'))}</th><th class="num">${esc(t('Token 用量'))}</th><th class="num">${esc(t('费用 USD'))}</th></tr></thead><tbody>${tableRows}</tbody></table></div></section>${matrixHtml}${detailsHtml}<footer class="brand-foot"><span class="brand-foot-left">${wordmarkFoot}<span>· ${esc(t('由 Cindy 评测工坊本地实测并生成'))}</span></span><span>${esc(t('按量账号计实际账单，订阅与插件账号按官方公开 API 牌价折算等价 USD；任一费用缺失则显示未知，不记零。结果来自本地评测，非第三方认证。报告不包含聊天、源码、文件路径或账号凭证。'))}</span></footer></main></html>`;
};
