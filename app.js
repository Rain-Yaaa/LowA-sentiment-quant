/* AI投研助手 — 前端应用
 * 行情：东方财富公开 JSONP 接口；持久化与 AI：WorkBuddy Cloud Service
 */
'use strict';

/* ---------------- 配置与 SDK ---------------- */
/* 本地配置从 config.js 读取；config.js 不纳入版本库。
 * 克隆仓库后请复制 config.example.js 为 config.js，并填入自己的云服务配置。
 */
const PUBLIC_CONFIG = Object.assign({
  endpoint: '',
  oauthRelayBaseUrl: 'https://www.workbuddy.cn/v2/as/genie-baas/oauth',
  publishableKey: ''
}, window.APP_CONFIG || {});
if (!PUBLIC_CONFIG.endpoint || !PUBLIC_CONFIG.publishableKey) {
  console.warn('[AI投研助手] 缺少云服务配置：请复制 config.example.js 为 config.js 并填写 endpoint / publishableKey。');
}
const cloud = WorkBuddyCloud.createWorkBuddyCloud({
  endpoint: PUBLIC_CONFIG.endpoint,
  oauthRelayBaseUrl: PUBLIC_CONFIG.oauthRelayBaseUrl,
  publishableKey: PUBLIC_CONFIG.publishableKey
});

const DISCLAIMER = '以上内容基于公开数据和量化分析，仅供参考，不构成投资建议。行情来自腾讯/东方财富公开接口，K线成交额在腾讯源下为估算值，资金流为按单笔大小划分的统计代理指标；龙虎榜席位来自东方财富公开披露，游资别名为市场惯称而非官方认定。市场有风险，投资需谨慎。任何投资决策应结合个人风险承受能力、资金状况和投资目标独立判断，必要时咨询持牌专业机构。过往表现不预示未来收益。';
const SYSTEM_PROMPT = '你是A股盘面研究助手。只能使用用户提供的行情、资金流、交易与情报数据做分析，不得编造数据或事件。输出用中文，包含：结论、依据、风险/反例、后续观察变量。不给出确定性涨跌预测，不使用"必涨/必跌"。末尾提醒用户自行决策。';
const REVIEW_PROMPT = '你是A股盘中情绪复盘助手。只能使用用户提供的数据，不得编造价格、消息或资金数据。按以下六段输出中文复盘：①当日结论与情绪定性（偏多/中性/偏空及理由）；②盘中情绪演变（按时间顺序描述，指出拐点）；③关键节点解读（逐个说明价格/量能含义，区分事实与推断）；④量价与资金配合（_missing数据要注明"数据不可用"）；⑤明日观察变量与风险反例；⑥免责声明。不使用"必涨/必跌"，不给出目标价和确定性预测。';

const DEFAULT_SETTINGS = { alertPct: 4, volRatio: 2, flowThreshold: 5000, refreshSec: 30, autoSnapshot: true, assistantAuto: true, assistantInterval: 15, intelAuto: true, intelInterval: 3 };
const ASSISTANT_PROMPT = '你是AI投研助手的自动助理。只依据用户提供的数据做实时进展分析，不得编造数据或事件。输出中文，依次写四段：①盘面进展；②自选股动态（逐只简述涨跌、量能与资金代理，点出异动）；③风险与反例；④下一步观察变量。每段不超过3句话，总字数控制在500字内。不给出确定性涨跌预测与目标价，结尾提醒自行决策。';

/* ---------------- 状态 ---------------- */
const S = {
  session: null,
  watchlist: [], trades: [], news: [], settings: { ...DEFAULT_SETTINGS },
  quoteMap: {}, indexQuotes: [],
  klineByCode: {}, flowByCode: {}, flowFetchedAt: {}, lastTradingDate: '',
  selectedCode: null,
  intradayPoints: [], intradayEvents: [], orderBook: null, tickDetails: [], reviews: [], reviewText: '', reviewCode: null, reviewDate: '',
  model: null, conversationId: null, chatHistory: [], controller: null,
  summaryText: '', globalMarket: null, globalUSLive: null,
  intelUpdates: [], intelTimer: null, intelLastAt: 0, intelNextAt: 0, intelBusy: false, intelRuns: 0, intelLastNew: 0, intelErr: '',
  assistantReports: [], assistantBusy: false, assistantTimer: null, assistantNextAt: 0, assistantCtrl: null,
  klineModalCode: null, klineModalName: '',
  lhbRecords: [], lhbSeats: [], lhbCode: null, lhbExpanded: {}, lhbSyncing: false,
  sectors: [], sectorCode: null, sectorStocks: [], sectorExpanded: {}, sectorLoaded: false,
  dailyLhb: [], dailyLhbSeats: {}, dailyLhbExpanded: {}, dailyLhbLoaded: false,
  sentStock: null, sentData: null,
  lastSnapshotAt: 0, lastIntradayAt: 0, refreshTimer: null, charts: {},
  picks: [], pickNear: [], picksMeta: null, pickBusy: false, pickTimer: null, pickErr: '',
  bt: {
    rows: [], meta: null, busy: false, err: '', cache: {},
    auto: true, intervalMin: 1, scope: 'watchlist', touchPct: 0.25, stopPct: 1, rr: 2,
    timer: null, clockTimer: null, lastAt: 0, nextAt: 0
  }
};

/* ---------------- 工具 ---------------- */
const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));
const num = (v, d = 0) => { const n = Number(v); return isFinite(n) ? n : d; };
const fmt = (v, digits = 2) => (v === null || v === undefined || v === '' ? '--' : num(v).toLocaleString('zh-CN', { minimumFractionDigits: digits, maximumFractionDigits: digits }));
const fmtPct = (v) => (v === null || v === undefined || v === '' ? '--' : (num(v) > 0 ? '+' : '') + fmt(v, 2) + '%');
const sgn = (v) => num(v) > 0 ? 'up' : num(v) < 0 ? 'down' : 'flat';
const esc = (s) => String(s === null || s === undefined ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const money = (v) => { const a = Math.abs(num(v)); if (a >= 1e8) return fmt(v / 1e8, 2) + '亿'; if (a >= 1e4) return fmt(v / 1e4, 0) + '万'; return fmt(v, 0); };
/* 交易收益金额：保留两位小数，不缩写成「万」，避免盈亏精度丢失 */
const amt = (v) => (v === null || v === undefined || v === '' || !isFinite(Number(v))) ? '--' : fmt(v, 2) + '元';

let toastTimer = null;
function toast(msg) {
  const box = $('#toast');
  box.textContent = msg;
  box.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => box.classList.add('hidden'), 3200);
}
function hint(sel, msg, ok) {
  const e = $(sel);
  if (!e) return;
  e.textContent = msg;
  e.className = 'hint' + (ok === true ? ' ok' : ok === false ? ' err' : '');
}
function bjNow() { return new Date(Date.now() + 8 * 3600 * 1000); }
function bjDate() { return bjNow().toISOString().slice(0, 10); }
function marketStatus() {
  const d = bjNow(), day = d.getUTCDay(), t = d.getUTCHours() * 60 + d.getUTCMinutes();
  if (day === 0 || day === 6) return { label: '休市', cls: 'pill-gray', trading: false };
  if (t >= 570 && t < 690) return { label: '盘中 · 早盘', cls: 'pill-open', trading: true };
  if (t >= 780 && t < 900) return { label: '盘中 · 午盘', cls: 'pill-open', trading: true };
  if (t >= 540 && t < 570) return { label: '盘前竞价', cls: 'pill-pre', trading: false };
  if (t >= 900 && t < 1080) return { label: '盘后', cls: 'pill-after', trading: false };
  return { label: '休市', cls: 'pill-gray', trading: false };
}
function secid(code) { code = String(code).trim(); return (code[0] === '6' || code[0] === '9' ? '1.' : '0.') + code; }
function tcId(x) {
  const s = String(x).trim();
  if (/^\d\.\d{6}$/.test(s)) { const p = s.split('.'); return (p[0] === '1' ? 'sh' : p[0] === '0' ? 'sz' : 'bj') + p[1]; }
  if (/^\d{6}$/.test(s)) return (s[0] === '6' || s[0] === '9' ? 'sh' : s[0] === '8' || s[0] === '4' ? 'bj' : 'sz') + s;
  return s;
}
function loadScript(url, charset, timeout = 9000) {
  return new Promise((resolve, reject) => {
    const s = document.createElement('script');
    if (charset) s.charset = charset;
    let done = false;
    const cleanup = () => { clearTimeout(t); if (s.parentNode) s.parentNode.removeChild(s); };
    const t = setTimeout(() => { if (done) return; done = true; cleanup(); reject(new Error('行情接口超时')); }, timeout);
    s.onload = () => { if (done) return; done = true; clearTimeout(t); s.remove(); resolve(); };
    s.onerror = () => { if (done) return; done = true; cleanup(); reject(new Error('行情接口请求失败')); };
    s.src = url;
    document.head.appendChild(s);
  });
}
function jsonpOne(url, cbParam, timeout) {
  return new Promise((resolve, reject) => {
    const key = '__ashare_' + Math.random().toString(36).slice(2, 11);
    const s = document.createElement('script');
    let done = false;
    const cleanup = () => {
      clearTimeout(timer);
      try { delete window[key]; } catch (e) { window[key] = undefined; }
      if (s.parentNode) s.parentNode.removeChild(s);
    };
    const timer = setTimeout(() => { if (done) return; done = true; cleanup(); reject(new Error('行情接口超时')); }, timeout);
    window[key] = (res) => { if (done) return; done = true; cleanup(); resolve(res); };
    s.onerror = () => { if (done) return; done = true; cleanup(); reject(new Error('行情接口请求失败')); };
    s.src = url + (url.indexOf('?') >= 0 ? '&' : '?') + cbParam + '=' + key;
    document.head.appendChild(s);
  });
}
async function jsonp(urlOrUrls, cbParam = 'cb', timeout = 9000) {
  const urls = Array.isArray(urlOrUrls) ? urlOrUrls : [urlOrUrls];
  let last;
  for (const url of urls) {
    try { return await jsonpOne(url, cbParam, timeout); } catch (e) { last = e; }
  }
  throw last || new Error('行情接口请求失败');
}

/* ---------------- 行情接口：腾讯主链路 + 东方财富备用 ---------------- */
function fromTencentQuote(v) {
  const a = String(v || '').split('~');
  if (a.length < 44) return null;
  const id = tcId(a[2] || '');
  return {
    f12: a[2], f14: a[1], f13: id.slice(0, 2) === 'sh' ? 1 : 0,
    f2: num(a[3], null), f18: num(a[4], null), f17: num(a[5], null),
    f5: num(a[36], null), f6: num(a[37], 0) * 10000, f8: num(a[38], null),
    f3: num(a[32], null), f4: num(a[31], null), f15: num(a[33], null),
    f16: num(a[34], null), f7: num(a[43], null)
  };
}
async function fetchRawQuotes(secids) {
  if (!secids.length) return [];
  const ids = secids.map(tcId);
  try {
    await loadScript('https://qt.gtimg.cn/q=' + ids.join(','), 'gb18030');
    const out = ids.map((id) => fromTencentQuote(window['v_' + id])).filter(Boolean);
    if (out.length) return out;
  } catch (e) { /* 切换备用源 */ }
  const fields = 'f2,f3,f4,f5,f6,f7,f8,f12,f13,f14,f15,f16,f17,f18';
  const path = '/api/qt/ulist.np/get?fltt=2&invt=2&secids=' + secids.join(',') + '&fields=' + fields;
  const res = await jsonp(['https://push2.eastmoney.com' + path, 'https://63.push2.eastmoney.com' + path, 'https://82.push2.eastmoney.com' + path]);
  const diff = ((res || {}).data || {}).diff || [];
  return Array.isArray(diff) ? diff : [diff];
}
const fetchQuotes = (codes) => fetchRawQuotes(codes.map(secid));

function parseTcKlines(arr) {
  return arr.map((x, i) => {
    const o = num(x[1]), c = num(x[2]), h = num(x[3]), l = num(x[4]), v = num(x[5]);
    const prev = i > 0 ? num(arr[i - 1][2], c) : c;
    return {
      date: x[0], open: o, close: c, high: h, low: l, volume: v,
      amount: Math.round(v * 100 * (o + c + h + l) / 4),
      amplitude: prev ? +((h - l) / prev * 100).toFixed(2) : 0,
      pct: prev ? +((c / prev - 1) * 100).toFixed(2) : 0,
      change: +(c - prev).toFixed(2), turnover: null
    };
  });
}
async function fetchKline(code, limit = 120) {
  const id = tcId(code);
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 8000);
  try {
    const r = await fetch('https://web.ifzq.gtimg.cn/appstock/app/fqkline/get?param=' + id + ',day,,,' + limit + ',qfq', { cache: 'no-store', signal: ctl.signal });
    if (!r.ok) throw new Error('K线请求失败');
    const j = await r.json();
    const d = (((j || {}).data || {})[id] || {});
    const arr = d.qfqday || d.day || [];
    if (arr.length) return parseTcKlines(arr);
  } catch (e) { /* 切换备用源 */ }
  finally { clearTimeout(timer); }
  const path = '/api/qt/stock/kline/get?secid=' + secid(code) +
    '&klt=101&fqt=1&lmt=' + limit + '&end=20500101&fields1=f1,f2,f3,f4,f5,f6&fields2=f51,f52,f53,f54,f55,f56,f57,f58,f59,f60,f61';
  const res = await jsonp(['https://push2his.eastmoney.com' + path, 'https://63.push2his.eastmoney.com' + path, 'https://7.push2his.eastmoney.com' + path]);
  return (((res || {}).data || {}).klines) || [];
}
// 资金流：优先用历史日线端点（实测多镜像稳定），保留多镜像轮换 + 短超时重试。
// 注意：fflow/daykline/get 与 fflow/kline/get 字段顺序一致（f51..f56 = 日期/主力/小/中/大/超大单）。
const FLOW_HOSTS = [
  'https://push2his.eastmoney.com',
  'https://63.push2his.eastmoney.com',
  'https://push2.eastmoney.com',
  'https://7.push2his.eastmoney.com'
];
function flowPath(code, limit) {
  return '/api/qt/stock/fflow/daykline/get?secid=' + secid(code) +
    '&fields1=f1,f2,f3,f7&fields2=f51,f52,f53,f54,f55,f56,f57&klt=101&lmt=' + limit;
}
async function fetchFlow(code, limit = 120) {
  const path = flowPath(code, limit);
  const urls = FLOW_HOSTS.map((h) => h + path);
  let last;
  // 两轮：第一轮逐镜像，第二轮对首个镜像再试一次（应对间歇性断连）
  for (let round = 0; round < 2; round++) {
    const order = round === 0 ? urls : [urls[0], urls[1]];
    for (const url of order) {
      try {
        const res = await jsonp(url, 'cb', 5000);
        const klines = (((res || {}).data || {}).klines) || [];
        if (klines.length) return klines;
        last = new Error('资金流返回为空');
      } catch (e) { last = e; }
    }
  }
  throw last || new Error('资金流接口暂不可用');
}
function parseK(line) {
  const a = String(line).split(',');
  return { date: a[0], open: +a[1], close: +a[2], high: +a[3], low: +a[4], volume: +a[5], amount: +a[6], amplitude: +a[7], pct: +a[8], change: +a[9], turnover: +a[10] };
}
const asK = (x) => (typeof x === 'string' ? parseK(x) : x);
const asF = (x) => (typeof x === 'string' ? parseF(x) : x);
function parseF(line) {
  const a = String(line).split(',');
  return { date: a[0], main: +a[1], small: +a[2], medium: +a[3], large: +a[4], superLarge: +a[5] };
}
// 从已落库的 daily_quotes 读取历史资金流，作为接口失败时的可靠回退。
// daily_quotes 由 backfillOne / snapshotQuotes 写入，含 main_net 等字段。
let flowDbCache = {}; // code -> [{date,main,small,medium,large,superLarge}]
async function loadFlowDbCache() {
  try {
    const rows = await dbSelect('daily_quotes');
    const byCode = {};
    rows.forEach((r) => {
      if (!r || !r.code) return;
      (byCode[r.code] || (byCode[r.code] = [])).push(r);
    });
    Object.keys(byCode).forEach((code) => {
      byCode[code].sort((a, b) => String(a.trade_date).localeCompare(String(b.trade_date)));
      byCode[code] = byCode[code]
        .filter((r) => (r.main_net !== null && r.main_net !== undefined && isFinite(r.main_net)) ||
                       isFinite(r.super_large_net) || isFinite(r.large_net))
        .map((r) => {
          const hasMain = r.main_net !== null && r.main_net !== undefined && isFinite(r.main_net);
          const large = num(r.large_net, 0), superLarge = num(r.super_large_net, 0);
          // 主力净额缺失时，用大单+超大单近似还原
          const main = hasMain ? num(r.main_net, 0) : (large + superLarge);
          return {
            date: r.trade_date, main, small: num(r.small_net, 0),
            medium: num(r.medium_net, 0), large, superLarge
          };
        });
    });
    flowDbCache = byCode;
  } catch (e) { /* 数据库不可用时保持空回退 */ }
}
function flowFromDb(code) { return (flowDbCache[code] || []).slice(); }

/* ---------------- 云数据 ---------------- */
async function dbSelect(table) {
  const r = await cloud.database.from(table).select('*');
  if (r.error) throw r.error;
  return r.data || [];
}
async function dbUpsert(table, rows, onConflict) {
  if (!rows.length) return;
  const r = await cloud.database.from(table).upsert(rows, { onConflict });
  if (r.error) throw r.error;
  return r.data;
}
async function loadAll() {
  const [watchlist, trades, news, settings, events, reports, lhbRecs, lhbSeats] = await Promise.all([
    dbSelect('watchlist'), dbSelect('trades'), dbSelect('news_sentiment'), dbSelect('user_settings'),
    dbSelect('intraday_events'), dbSelect('ai_reports'), dbSelect('lhb_records'), dbSelect('lhb_seats')
  ]);
  // 历史资金流回退数据（不阻塞主流程）
  loadFlowDbCache().catch(() => {});
  S.watchlist = watchlist;
  S.trades = trades;
  S.news = news;
  S.intradayEvents = events;
  S.reviews = reports.filter((x) => x.kind === 'daily_review');
  S.assistantReports = reports.filter((x) => x.kind === 'assistant_auto');
  const gmReports = reports.filter((x) => x.kind === 'global_market').sort((a, b) => String(b.report_date || '').localeCompare(String(a.report_date || '')));
  S.globalMarket = gmReports.length ? parseGlobalReport(gmReports[0].content) : null;
  const todayPre = reports.filter((x) => x.kind === 'premarket' && x.report_date === bjDate()).sort((a, b) => (b.id || 0) - (a.id || 0))[0];
  if (todayPre && todayPre.content) {
    S.summaryText = todayPre.content;
    $('#summaryText').textContent = todayPre.content + '\n\n' + DISCLAIMER;
    $('#summaryMeta').textContent = '盘前基准 + 盘中进展 · ' + bjDate();
    $('#summaryCard').classList.remove('hidden');
  }
  S.intelUpdates = reports.filter((x) => x.kind === 'intel_update' && x.report_date === bjDate())
    .map((x) => ({ ...parseIntelUpdate(x.content), _code: x.code }))
    .sort((a, b) => String(a.slot || '').localeCompare(String(b.slot || '')));
  S.lhbRecords = lhbRecs;
  S.lhbSeats = lhbSeats;
  const prefs = settings.find((x) => x.key === 'prefs');
  S.settings = { ...DEFAULT_SETTINGS, ...(prefs ? prefs.value || {} : {}) };
  fillSelects();
  renderWatchlist();
  renderTrades();
  renderNews();
  renderSentimentViz();
  renderLhbView();
  renderSettings();
  renderReview();
  renderAssistantControls();
  renderAssistantLog();
  renderGlobalMarket();
  renderGlobalIntraday();
  renderIntelTimeline();
  renderIntelStatus();
  fetchGlobalUSLive().then((v) => { if (v) { S.globalUSLive = v; renderGlobalMarket(); } }).catch(() => {});
  $('#chatDisclaimer').textContent = DISCLAIMER;
}

async function getLastTradingDate() {
  try {
    const k = await fetchKline('000001', 1);
    S.lastTradingDate = k.length ? asK(k[0]).date : bjDate();
  } catch (e) { S.lastTradingDate = bjDate(); }
  return S.lastTradingDate;
}
async function backfillOne(code) {
  const [kl, fl] = await Promise.all([
    fetchKline(code, 120),
    fetchFlow(code, 120).catch(() => [])
  ]);
  if (!kl.length) throw new Error('未获取到历史行情');
  const fmap = {};
  fl.forEach((line) => { const f = parseF(line); fmap[f.date] = f; });
  const rows = kl.map((line) => {
    const k = asK(line), f = fmap[k.date] || {};
    return {
      code, trade_date: k.date, open: k.open, high: k.high, low: k.low, close: k.close,
      volume: k.volume, amount: k.amount, pct: k.pct, amplitude: k.amplitude, turnover: k.turnover,
      main_net: isFinite(f.main) ? f.main : null, super_large_net: isFinite(f.superLarge) ? f.superLarge : null,
      large_net: isFinite(f.large) ? f.large : null, medium_net: isFinite(f.medium) ? f.medium : null,
      small_net: isFinite(f.small) ? f.small : null
    };
  });
  for (let i = 0; i < rows.length; i += 40) await dbUpsert('daily_quotes', rows.slice(i, i + 40), 'owner_id,code,trade_date');
  return rows.length;
}
async function snapshotQuotes() {
  const codes = S.watchlist.map((w) => w.code);
  if (!codes.length) return;
  const qs = await fetchQuotes(codes);
  const date = S.lastTradingDate || await getLastTradingDate();
  const qmap = {};
  qs.forEach((q) => { qmap[q.f12] = q; });
  const flows = await Promise.all(codes.map((c) => fetchFlow(c, 2).catch(() => [])));
  const rows = codes.map((code, i) => {
    const q = qmap[code] || {}, f = flows[i].length ? parseF(flows[i][flows[i].length - 1]) : {};
    return {
      code, trade_date: date,
      open: isFinite(q.f17) ? q.f17 : null, high: isFinite(q.f15) ? q.f15 : null,
      low: isFinite(q.f16) ? q.f16 : null, close: isFinite(q.f2) ? q.f2 : null,
      volume: isFinite(q.f5) ? q.f5 : null, amount: isFinite(q.f6) ? q.f6 : null,
      pct: isFinite(q.f3) ? q.f3 : null, amplitude: isFinite(q.f7) ? q.f7 : null,
      turnover: isFinite(q.f8) ? q.f8 : null,
      main_net: isFinite(f.main) ? f.main : null, super_large_net: isFinite(f.superLarge) ? f.superLarge : null,
      large_net: isFinite(f.large) ? f.large : null, medium_net: isFinite(f.medium) ? f.medium : null,
      small_net: isFinite(f.small) ? f.small : null
    };
  });
  await dbUpsert('daily_quotes', rows, 'owner_id,code,trade_date');
  S.lastSnapshotAt = Date.now();
}

/* ---------------- 认证：密码登录 / 注册 / 找回 / 验证码登录 ---------------- */
let pendingOtp = null;
let pendingSignupOtp = null;
let pendingReset = null;
const emailOk = (v) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v);
function setLoginMsg(text, ok) {
  const el = $('#loginMsg');
  el.textContent = text || '';
  el.style.color = ok === true ? 'var(--down)' : ok === false ? 'var(--up)' : '';
}
function authFailText(error, fallback) {
  const kind = error && error.kind;
  if (kind === 'network') return '网络连接失败，请稍后重试';
  if (kind === 'backend-unavailable') return '服务暂不可用，请稍后重试';
  if (kind === 'unauthenticated' || kind === 'invalid_grant') return fallback;
  return (error && error.message) || fallback;
}
function showAuthPane(name) {
  ['password', 'otp', 'signup', 'reset'].forEach((n) => {
    const el = $('#auth' + n.charAt(0).toUpperCase() + n.slice(1) + 'Pane');
    if (el) el.classList.toggle('hidden', n !== name);
  });
  $$('.login-tab').forEach((b) => b.classList.toggle('active', b.dataset.authPane === name));
  setLoginMsg('');
}
async function finishLogin(session) {
  $$('#loginView input[type="password"], #loginView input[autocomplete="one-time-code"]').forEach((el) => { el.value = ''; });
  const s = session || (await cloud.auth.getSession()).data;
  if (!s) throw new Error('登录未完成，请重试');
  await enterApp(s);
}
const busy = (btn, on) => { if (btn) btn.disabled = !!on; };

$$('.login-tab').forEach((b) => b.addEventListener('click', () => showAuthPane(b.dataset.authPane)));
$('#showSignupBtn').addEventListener('click', () => { $('#signupEmail').value = $('#pwdEmail').value.trim(); showAuthPane('signup'); });
$('#showResetBtn').addEventListener('click', () => { $('#resetEmail').value = $('#pwdEmail').value.trim(); showAuthPane('reset'); });
$('#signupBackBtn').addEventListener('click', () => showAuthPane('password'));
$('#resetBackBtn').addEventListener('click', () => showAuthPane('password'));
showAuthPane('password');

/* 密码登录：账号为邮箱 */
$('#pwdLoginBtn').addEventListener('click', async () => {
  const email = $('#pwdEmail').value.trim(), password = $('#pwdPassword').value;
  if (!emailOk(email)) { setLoginMsg('请输入有效的邮箱地址', false); return; }
  if (!password) { setLoginMsg('请输入密码', false); return; }
  const btn = $('#pwdLoginBtn');
  busy(btn, true); setLoginMsg('正在登录…');
  try {
    const { data: session, error } = await cloud.auth.signInWithPassword({ email, password });
    if (error) { setLoginMsg(authFailText(error, '账号或密码不正确，请重试'), false); return; }
    await finishLogin(session);
    setLoginMsg('', true);
  } catch (e) { setLoginMsg('登录失败：' + (e.message || '请稍后重试'), false); }
  finally { busy(btn, false); }
});

/* 注册：先邮箱验证码验证，再设置密码 */
$('#signupSendBtn').addEventListener('click', async () => {
  const email = $('#signupEmail').value.trim();
  if (!emailOk(email)) { setLoginMsg('请输入有效的邮箱地址', false); return; }
  const btn = $('#signupSendBtn');
  busy(btn, true); setLoginMsg('正在发送验证码…');
  try {
    const sent = await cloud.auth.sendOtp({ email });
    if (sent.error) { setLoginMsg(authFailText(sent.error, '验证码发送失败'), false); return; }
    pendingSignupOtp = { email, verificationId: sent.data.verificationId, isExistingUser: sent.data.isExistingUser };
    setLoginMsg('验证码已发送，请查收邮箱', true);
  } catch (e) { setLoginMsg('验证码发送失败：' + (e.message || '请稍后重试'), false); }
  finally { busy(btn, false); }
});
$('#signupEmail').addEventListener('input', () => { pendingSignupOtp = null; });
$('#signupBtn').addEventListener('click', async () => {
  const email = $('#signupEmail').value.trim(), token = $('#signupCode').value.trim();
  const password = $('#signupPassword').value, confirm = $('#signupPassword2').value;
  if (!pendingSignupOtp || pendingSignupOtp.email !== email) { setLoginMsg('请先获取当前邮箱的验证码', false); return; }
  if (!token) { setLoginMsg('请输入验证码', false); return; }
  if (password.length < 8) { setLoginMsg('密码至少需要 8 位', false); return; }
  if (password !== confirm) { setLoginMsg('两次输入的密码不一致', false); return; }
  if (pendingSignupOtp.isExistingUser) { setLoginMsg('该邮箱可直接登录或找回密码，请返回登录', false); return; }
  const btn = $('#signupBtn');
  busy(btn, true); setLoginMsg('正在创建账号…');
  try {
    const done = await cloud.auth.verifyOtp({
      email: pendingSignupOtp.email, verificationId: pendingSignupOtp.verificationId,
      isExistingUser: pendingSignupOtp.isExistingUser, token, password
    });
    if (done.error) { setLoginMsg(authFailText(done.error, '注册失败，请检查验证码'), false); return; }
    pendingSignupOtp = null;
    await finishLogin(null);
  } catch (e) { setLoginMsg('注册失败：' + (e.message || '请稍后重试'), false); }
  finally { busy(btn, false); }
});

/* 找回密码：邮件验证码 + 新密码，成功后 SDK 自动登录 */
$('#resetSendBtn').addEventListener('click', async () => {
  const email = $('#resetEmail').value.trim();
  if (!emailOk(email)) { setLoginMsg('请输入有效的邮箱地址', false); return; }
  const btn = $('#resetSendBtn');
  busy(btn, true); setLoginMsg('正在发送重置验证码…');
  try {
    const started = await cloud.auth.resetPasswordForEmail(email);
    if (started.error) { setLoginMsg(authFailText(started.error, '验证码发送失败'), false); return; }
    if (!started.data || typeof started.data.updateUser !== 'function') { setLoginMsg('当前服务暂不支持密码找回，请稍后重试', false); return; }
    pendingReset = { email, updateUser: started.data.updateUser.bind(started.data) };
    setLoginMsg('重置验证码已发送，请查收邮箱', true);
  } catch (e) { setLoginMsg('验证码发送失败：' + (e.message || '请稍后重试'), false); }
  finally { busy(btn, false); }
});
$('#resetEmail').addEventListener('input', () => { pendingReset = null; });
$('#resetSubmitBtn').addEventListener('click', async () => {
  const email = $('#resetEmail').value.trim(), token = $('#resetCode').value.trim();
  const password = $('#resetPassword').value, confirm = $('#resetPassword2').value;
  if (!pendingReset || pendingReset.email !== email) { setLoginMsg('请先获取当前邮箱的重置验证码', false); return; }
  if (!token) { setLoginMsg('请输入验证码', false); return; }
  if (password.length < 8) { setLoginMsg('新密码至少需要 8 位', false); return; }
  if (password !== confirm) { setLoginMsg('两次输入的新密码不一致', false); return; }
  const btn = $('#resetSubmitBtn');
  busy(btn, true); setLoginMsg('正在重置密码…');
  try {
    const done = await pendingReset.updateUser({ nonce: token, password });
    if (done.error) { setLoginMsg(authFailText(done.error, '重置失败，请检查验证码'), false); return; }
    pendingReset = null;
    await finishLogin(null);
    setLoginMsg('密码已重置并登录', true);
  } catch (e) { setLoginMsg('重置失败：' + (e.message || '请稍后重试'), false); }
  finally { busy(btn, false); }
});

/* 验证码登录（保留，兼容此前无密码注册的账号） */
$('#sendCodeBtn').addEventListener('click', async () => {
  const email = $('#loginEmail').value.trim();
  if (!emailOk(email)) { setLoginMsg('请输入有效的邮箱地址', false); return; }
  const btn = $('#sendCodeBtn');
  busy(btn, true); setLoginMsg('正在发送验证码…');
  try {
    const sent = await cloud.auth.sendOtp({ email });
    if (sent.error) { setLoginMsg(authFailText(sent.error, '验证码发送失败'), false); return; }
    pendingOtp = { email, verificationId: sent.data.verificationId, isExistingUser: sent.data.isExistingUser };
    setLoginMsg('验证码已发送，请查收邮箱', true);
  } catch (e) { setLoginMsg('验证码发送失败：' + (e.message || '请稍后重试'), false); }
  finally { busy(btn, false); }
});
$('#loginEmail').addEventListener('input', () => { pendingOtp = null; setLoginMsg(''); });
$('#loginBtn').addEventListener('click', async () => {
  const email = $('#loginEmail').value.trim(), token = $('#loginCode').value.trim();
  if (!pendingOtp || pendingOtp.email !== email) { setLoginMsg('请先获取当前邮箱的验证码', false); return; }
  if (!token) { setLoginMsg('请输入验证码', false); return; }
  const btn = $('#loginBtn');
  busy(btn, true); setLoginMsg('正在登录…');
  try {
    const done = await cloud.auth.verifyOtp({ email: pendingOtp.email, verificationId: pendingOtp.verificationId, isExistingUser: pendingOtp.isExistingUser, token });
    if (done.error) { setLoginMsg(authFailText(done.error, '验证码错误'), false); return; }
    pendingOtp = null;
    await finishLogin(null);
  } catch (e) { setLoginMsg('登录失败：' + (e.message || '请稍后重试'), false); }
  finally { busy(btn, false); }
});
$('#logoutBtn').addEventListener('click', async () => {
  await cloud.auth.signOut();
  clearInterval(S.refreshTimer);
  clearTimeout(S.assistantTimer);
  clearTimeout(S.intelTimer);
  clearTimeout(S.pickTimer);
  clearTimeout(S.bt.timer);
  clearInterval(S.bt.clockTimer);
  if (S.assistantCtrl) S.assistantCtrl.abort();
  $('#appView').classList.add('hidden');
  $('#loginView').classList.remove('hidden');
});

async function enterApp(session) {
  if (!session) return;
  S.session = session;
  $('#loginView').classList.add('hidden');
  $('#appView').classList.remove('hidden');
  const u = session.user || {};
  $('#userLabel').textContent = u.email || u.name || '已登录';
  try {
    await loadAll();
    await getLastTradingDate();
    if ($('#dailyLhbDate') && !$('#dailyLhbDate').value) $('#dailyLhbDate').value = S.lastTradingDate || bjDate();
    // 预加载板块（不阻塞主流程）
    loadSectors().catch(() => {});
    await refreshMarket();
    clearInterval(S.refreshTimer);
    S.refreshTimer = setInterval(refreshMarket, Math.max(10, num(S.settings.refreshSec, 30)) * 1000);
    scheduleAssistant();
    scheduleIntel();
    // 个股精选：登录即跑一次，之后交易时段每 5 分钟自动重算
    runStockPicks().catch(() => {});
    schedulePicks();
    // 买入时机：登录即检测一次（含盘后回放），之后交易时段按间隔自动重算
    runBuyTiming(false).catch(() => {});
    scheduleBt();
  } catch (e) {
    toast('数据加载失败：' + (e.message || '请检查网络或重新登录'));
  }
}

/* ---------------- 盘面刷新 ---------------- */
async function refreshMarket() {
  const st = marketStatus();
  $('#marketStatus').textContent = st.label;
  $('#marketStatus').className = 'pill ' + st.cls;
  $('#clock').textContent = bjNow().toISOString().slice(11, 19) + ' 北京时间 · ' + bjDate();
  try {
    const idx = await fetchRawQuotes(['1.000001', '0.399001', '0.399006', '1.000688']);
    S.indexQuotes = idx;
    renderIndices();
  } catch (e) { /* 指数失败不影响自选股 */ }

  try {
    const codes = S.watchlist.map((w) => w.code);
    const qs = codes.length ? await fetchQuotes(codes) : [];
    S.quoteMap = {};
    qs.forEach((q) => { S.quoteMap[q.f12] = q; });
    renderWatchlist();
    renderPositions();
    renderAlerts();
    if (!S.refreshAllBusy) $('#refreshInfo').textContent = '更新 ' + bjNow().toISOString().slice(11, 19);
    // 全量刷新期间由编排器统一执行快照与分时，避免重复请求
    if (!S.refreshAllBusy && st.trading && S.settings.autoSnapshot && Date.now() - S.lastSnapshotAt > 60000) {
      snapshotQuotes().catch(() => {});
    }
    if (!S.refreshAllBusy && st.trading && S.reviewCode && Date.now() - S.lastIntradayAt > 60000) {
      refreshIntraday().catch(() => {});
    }
  } catch (e) {
    if (!S.refreshAllBusy) $('#refreshInfo').textContent = '行情刷新失败';
  }
}

/* ---------------- 一键刷新全系统 ---------------- */
let refreshAllBusy = false;

function withTimeout(p, ms) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (!settled) { settled = true; reject(new Error('超过 ' + Math.round(ms / 1000) + ' 秒，已跳过')); }
    }, ms);
    Promise.resolve(p).then(
      (v) => { if (!settled) { settled = true; clearTimeout(timer); resolve(v); } },
      (e) => { if (!settled) { settled = true; clearTimeout(timer); reject(e); } }
    );
  });
}

// 所有视图统一重绘（幂等），确保并发刷新后各页面数据一致
function refreshRenderAll() {
  const safe = (fn) => { try { fn(); } catch (e) { /* 单个视图失败不影响其它视图 */ } };
  safe(() => { renderIndices(); renderWatchlist(); renderPositions(); renderAlerts(); });
  safe(() => { renderTrades(); renderExitTable(); fillTradePick(); updateTradePreview(); renderBuyTiming(); });
  safe(() => { renderNews(); renderSentimentViz(); renderSummaryViz(); renderIntradaySentiment(); renderSingleSentimentBoard(); });
  safe(() => { renderFlowView(); renderExitTable(); });
  safe(() => { renderLhbView(); renderDailyLhb(); });
  safe(() => { renderSectorList(); renderSectorStocks(); renderStockPicks(); });
  safe(() => { renderReview(); renderOrderBook(); renderTickList(); });
  safe(() => { renderGlobalMarket(); renderAssistantControls(); renderAssistantStatus(); renderAssistantLog(); });
  safe(() => { Object.values(S.charts).forEach((c) => { if (c && c.resize) c.resize(); }); });
}

function refreshProgress(done, total, current) {
  const info = $('#refreshInfo');
  if (info) info.textContent = '刷新中 ' + done + '/' + total + ' · ' + current;
  const bar = $('#refreshProgress i');
  if (bar) bar.style.width = (total ? Math.min(100, Math.round(done / total * 100)) : 0) + '%';
}

function renderRefreshReport(results, meta) {
  const box = $('#refreshReportList');
  if (!box) return;
  $('#refreshReportMeta').textContent = meta;
  box.innerHTML = results.map((r) =>
    '<div class="rr-row ' + (r.ok ? '' : 'fail') + '">' +
    '<span class="rr-dot"></span><span class="rr-name">' + esc(r.label) + '</span>' +
    '<span class="rr-note" title="' + esc(r.note) + '">' + esc(r.note) + '</span>' +
    '<span class="rr-time">' + (r.ms / 1000).toFixed(1) + 's</span></div>'
  ).join('') + '<div class="rr-sum">' + esc(meta) +
    ' · 绿色为成功，橙色为异常或超时（不影响其它模块）。点击顶部状态文字可再次查看。</div>';
  $('#refreshReport').classList.remove('hidden');
}

async function refreshAll(mode = 'all') {
  if (refreshAllBusy) { toast('正在刷新中，请稍候'); return; }
  if (!S.session) { toast('请先登录后再刷新'); return; }
  const btn = $('#refreshBtn');
  const info = $('#refreshInfo');
  const bar = $('#refreshProgress i');
  const btnText = btn ? btn.innerHTML : '';
  const modeLabel = { all: '全量刷新', ai: '含 AI 研判', deep: '深度刷新', quotes: '仅刷新行情' }[mode] || '全量刷新';

  // 轻量模式：只刷指数与自选股行情
  if (mode === 'quotes') {
    refreshAllBusy = true;
    S.refreshAllBusy = true;
    if (btn) btn.disabled = true;
    if (info) info.textContent = '正在刷新行情…';
    try {
      await refreshMarket();
      if (info) info.textContent = '行情已刷新 ' + bjNow().toISOString().slice(11, 19);
      toast('行情已刷新');
    } catch (e) {
      if (info) info.textContent = '行情刷新失败';
      toast('行情刷新失败：' + (e.message || '请稍后重试'));
    } finally {
      S.refreshAllBusy = false;
      refreshAllBusy = false;
      if (btn) btn.disabled = false;
    }
    return;
  }

  const withAI = mode === 'ai';
  const deep = mode === 'deep';
  let total = 15;
  const results = [];
  const started = Date.now();
  // 记录当前选择与录入草稿，避免 loadAll() 重建下拉框后界面跳回默认值
  const KEEP_SELECTORS = ['#flowStockSelect', '#lhbStockSelect', '#sentStockSelect', '#reviewStockSelect', '#aiStockSelect',
    '#sectorType', '#sectorSort', '#sectorSearch', '#dailyLhbDate', '#dailyLhbSort', '#dailyLhbFilter',
    '#newsFilter', '#lhbLimit', '#lhbFilter', '#pickNorthMode', '#tradeFilterCode', '#tradeFilterSide', '#tradeFilterKey',
    '#reviewDate', '#tradeSide', '#tradeCode', '#tradePrice', '#tradeQty', '#tradeFee', '#tradeTime', '#tradeNote',
    '#btScope', '#btTouchPct', '#btStopPct', '#btRR', '#btInterval'];
  const savedSelects = {};
  KEEP_SELECTORS.forEach((sel) => { const el = $(sel); if (el) savedSelects[sel] = el.value; });
  refreshAllBusy = true;
  S.refreshAllBusy = true;
  if (btn) { btn.disabled = true; btn.textContent = '刷新中…'; }
  refreshProgress(0, total, '本地档案');

  try {
    // 阶段一：先串行重载数据库档案，其余任务依赖 S.watchlist / S.trades / S.news
    const a0 = Date.now();
    let aOk = true, aNote = '';
    try {
      await withTimeout((async () => { await loadAll(); await getLastTradingDate(); })(), 20000);
      aNote = S.watchlist.length + ' 只自选股 · ' + S.trades.length + ' 笔交易 · ' + S.news.length + ' 条情报';
    } catch (e) { aOk = false; aNote = e.message || '档案加载失败'; }
    results.push({ label: '本地档案（数据库）', ok: aOk, note: aNote, ms: Date.now() - a0, idx: 0 });
    refreshProgress(1, total, '本地档案');

    // 阶段二：并发刷新各数据模块，单项超时/失败不阻断其它模块
    const first = (S.watchlist[0] || {}).code || '';
    const flowCode = S.selectedCode || first;
    const lhbCode = S.lhbCode || first;
    const sentCode = S.sentStock || first;
    const reviewCode = S.reviewCode || ($('#reviewStockSelect') || {}).value || first;
    const trading = marketStatus().trading;
    if (sentCode) S.sentStock = sentCode;
    if (reviewCode) S.reviewCode = reviewCode;

    const tasks = [
      {
        label: '指数与自选行情', timeout: 15000,
        run: () => refreshMarket(),
        verify: () => ({ ok: !S.watchlist.length || Object.keys(S.quoteMap).length > 0, note: Object.keys(S.quoteMap).length + ' 只实时行情' })
      },
      {
        label: '板块与成分股', timeout: 20000,
        run: async () => { await loadSectors(); if (S.sectorCode) await openSector(S.sectorCode); },
        verify: () => ({ ok: S.sectorLoaded && S.sectors.length > 0, note: S.sectors.length + ' 个板块' + (S.sectorCode ? ' · 成分股已更新' : '') })
      },
      {
        label: '个股精选', timeout: 75000,
        run: async () => { if (!S.pickBusy) await runStockPicks(); },
        verify: () => ({ ok: !S.pickErr, note: S.pickErr ? S.pickErr : (S.picks.length + ' 只入选 · ' + (S.picksMeta ? S.picksMeta.hot.map((h) => h.name).join(' / ') : '热门板块待扫描')) })
      },
      {
        label: '资金与离场', timeout: 20000,
        run: async () => {
          await loadFlowDbCache().catch(() => {});
          if (flowCode) await loadFlow(flowCode, { force: true, silent: true });
          renderExitTable();
        },
        verify: () => ({ ok: !flowCode || (S.flowByCode[flowCode] || []).length > 0, note: flowCode ? ((S.flowByCode[flowCode] || []).length + ' 日资金流 · 离场表已重算') : '暂无自选股' })
      },
      {
        label: '当日龙虎榜', timeout: 20000,
        run: () => loadDailyLhb(),
        verify: () => ({ ok: S.dailyLhbLoaded, note: S.dailyLhb.length + ' 条上榜记录' })
      },
      {
        label: '营业部与游资', timeout: deep ? 40000 : 15000,
        run: async () => { if (deep && lhbCode) await syncLhb(lhbCode, 20); else await loadLhbData(); },
        verify: () => ({ ok: true, note: (deep && lhbCode ? '已同步 · ' : '') + S.lhbRecords.length + ' 条记录 / ' + S.lhbSeats.length + ' 个席位' })
      },
      {
        label: '外部盘总结', timeout: 20000,
        run: () => refreshGlobalMarketCore(),
        verify: () => ({ ok: true, note: S.globalUSLive && S.globalUSLive.length ? '美股实时已更新' : (S.globalMarket ? '归档已重载' : '等待 08:35 盘前采集') })
      },
      {
        label: '单股情绪看板', timeout: 20000,
        run: async () => { if (sentCode) await loadSingleSentiment(); renderSingleSentimentBoard(); },
        verify: () => ({ ok: true, note: sentCode ? ((S.sentData && S.sentData.points ? S.sentData.points.length : 0) + ' 个分时点 · 图表已重绘') : '暂无自选股' })
      },
      {
        label: '分时与复盘', timeout: 20000,
        run: async () => { if (reviewCode) await refreshIntraday(); else renderReview(); },
        verify: () => ({ ok: true, note: S.intradayPoints.length + ' 个分时点 / ' + S.intradayEvents.length + ' 个关键节点' })
      },
      {
        label: '盘前情报与图表', timeout: 25000,
        run: async () => {
          const r = await refreshIntelCore();
          S.intelLastAt = Date.now();
          S.intelRuns += 1;
          S.intelLastNew = r.newCount;
          S.intelErr = '';
          renderIntelStatus();
        },
        verify: () => ({ ok: true, note: S.news.length + ' 条情报 / ' + S.intelUpdates.length + ' 条盘中进展 · 图表已重绘' })
      },
      {
        label: '交易与收益', timeout: 10000,
        run: async () => { renderTrades(); renderExitTable(); fillTradePick(); updateTradePreview(); },
        verify: () => ({ ok: true, note: S.trades.length + ' 笔交易 · 收益已重算' })
      },
      {
        label: '买入时机监控', timeout: 30000,
        run: async () => { if (!S.bt.busy) await runBuyTiming(false); else renderBuyTiming(); },
        verify: () => ({ ok: !S.bt.err, note: S.bt.err ? S.bt.err : (S.bt.rows.length + ' 只已检测 · ' + (S.bt.meta ? S.bt.meta.triggered : 0) + ' 只触发 · ' + ((S.bt.meta && S.bt.meta.window) ? S.bt.meta.window.label : '--')) })
      },
      {
        label: deep ? '历史库回溯' : '历史库快照', timeout: deep ? 60000 : 20000,
        run: async () => {
          if (deep) await backfillAll();
          else if (trading && S.watchlist.length) await snapshotQuotes();
          else await loadFlowDbCache();
        },
        verify: () => ({ ok: true, note: deep ? '全部自选股已回溯' : (trading ? '今日快照已写入历史库' : '休市 · 已重载资金缓存') })
      },
      {
        label: withAI ? 'AI 助理研判' : 'AI 助理状态', timeout: withAI ? 60000 : 8000,
        run: async () => {
          if (withAI) await runAssistantAnalysis(true);
          else { renderAssistantControls(); renderAssistantStatus(); renderAssistantLog(); }
        },
        verify: () => ({ ok: true, note: withAI ? '已生成本轮自动汇报' : S.assistantReports.length + ' 份历史汇报（自动调度保持不变）' })
      }
    ];
    total = 1 + tasks.length;

    let done = 1;
    await Promise.all(tasks.map(async (t, i) => {
      const t0 = Date.now();
      let ok = true, note = '';
      try {
        await withTimeout(Promise.resolve().then(() => t.run()), t.timeout);
        if (t.verify) {
          const v = t.verify();
          if (v && v.ok === false) { ok = false; note = v.note || '数据未就绪'; }
          else note = (v && v.note) || '';
        }
      } catch (e) { ok = false; note = e.message || '刷新失败'; }
      results.push({ label: t.label, ok, note, ms: Date.now() - t0, idx: i + 1 });
      done += 1;
      refreshProgress(done, total, t.label);
    }));

    // 阶段三：恢复用户选择，再统一重绘全部视图，消除并发写入带来的显示差异
    Object.keys(savedSelects).forEach((sel) => {
      const el = $(sel);
      if (!el || el.value === savedSelects[sel]) return;
      if (el.tagName === 'SELECT' && !Array.from(el.options).some((o) => o.value === savedSelects[sel])) return;
      el.value = savedSelects[sel];
    });
    refreshRenderAll();
  } finally {
    S.refreshAllBusy = false;
    refreshAllBusy = false;
    if (btn) { btn.disabled = false; btn.innerHTML = btnText; }
  }

  const secs = ((Date.now() - started) / 1000).toFixed(1);
  const stamp = bjNow().toISOString().slice(11, 19);
  const fail = results.filter((r) => !r.ok);
  const head = (fail.length
    ? '完成 ' + (results.length - fail.length) + '/' + results.length
    : modeLabel + '完成 ' + results.length + '/' + results.length) + ' · ' + secs + 's · ' + stamp;
  if (info) info.textContent = head;
  if (bar) { bar.style.width = '100%'; setTimeout(() => { bar.style.width = '0%'; }, 1400); }
  results.sort((a, b) => a.idx - b.idx);
  renderRefreshReport(results, head);
  const failNames = fail.map((f) => f.label).join('、');
  toast(fail.length
    ? '刷新完成，' + fail.length + ' 项异常：' + (failNames.length > 36 ? failNames.slice(0, 36) + '…' : failNames) + '（明细见右上面板）'
    : modeLabel + '完成 · 共 ' + results.length + ' 项 · 用时 ' + secs + 's');
}

function renderIndices() {
  const box = $('#indexCards');
  if (!S.indexQuotes.length) { box.innerHTML = '<div class="muted">指数数据暂不可用</div>'; return; }
  box.innerHTML = S.indexQuotes.map((q) => {
    const pct = num(q.f3), cls = sgn(pct);
    return '<div class="index-card"><div class="index-name">' + esc(q.f14) + '</div>' +
      '<div class="index-price ' + cls + '">' + fmt(q.f2) + '</div>' +
      '<div class="index-delta ' + cls + '">' + fmt(q.f4) + ' · ' + fmtPct(pct) + '</div>' +
      '<div class="index-amount">成交 ' + esc(money(q.f6)) + '元</div></div>';
  }).join('');
}

function volumeRatio(code) {
  const arr = S.klineByCode[code] || [];
  if (arr.length < 6) return null;
  const last = arr[arr.length - 1], prev = arr.slice(-6, -1);
  const avg = prev.reduce((s, x) => s + x.volume, 0) / prev.length;
  return avg > 0 ? last.volume / avg : null;
}
function lastMainNet(code) {
  const arr = S.flowByCode[code] || [];
  return arr.length ? arr[arr.length - 1].main : null;
}
function findRow(code) { return S.watchlist.find((w) => w.code === code); }

function renderAlerts() {
  const alerts = [];
  S.watchlist.forEach((w) => {
    const q = S.quoteMap[w.code];
    if (!q) return;
    const pct = num(q.f3), name = w.name || q.f14 || w.code;
    if (Math.abs(pct) >= num(w.alert_pct, S.settings.alertPct)) alerts.push(name + ' 日内' + fmtPct(pct) + '，超过 ' + fmt(w.alert_pct, 1) + '% 阈值');
    const vr = volumeRatio(w.code);
    if (vr && vr >= num(w.alert_volume_ratio, S.settings.volRatio)) alerts.push(name + ' 成交量约为 5 日均量的 ' + fmt(vr, 2) + ' 倍');
    const mn = lastMainNet(w.code);
    if (mn !== null && Math.abs(mn) >= num(S.settings.flowThreshold, 5000) * 10000) alerts.push(name + ' 大单净' + (mn > 0 ? '流入' : '流出') + ' ' + esc(money(Math.abs(mn))) + '元');
    if (w.target_price && num(q.f2) >= num(w.target_price)) alerts.push(name + ' 现价已达设定目标价 ' + fmt(w.target_price));
    if (w.stop_price && num(q.f2) <= num(w.stop_price)) alerts.push(name + ' 现价已触及设定止损价 ' + fmt(w.stop_price));
  });
  const banner = $('#alertBanner'), count = $('#alertCount');
  if (alerts.length) {
    banner.innerHTML = '<b>异动提醒</b> · ' + alerts.map(esc).join('　|　');
    banner.classList.remove('hidden');
    count.textContent = alerts.length + ' 条提醒';
    count.className = 'alert-count has';
  } else {
    banner.classList.add('hidden');
    count.textContent = '无异动';
    count.className = 'alert-count';
  }
}

function renderWatchlist() {
  const codes = S.watchlist.map((w) => w.code);
  // 总览表
  $('#overviewTable').innerHTML = '<thead><tr><th>股票</th><th>代码</th><th>现价</th><th>涨跌幅</th><th>振幅</th><th>大单净额</th><th>量比(5日)</th></tr></thead><tbody>' +
    (codes.length ? codes.map((c) => {
      const w = findRow(c), q = S.quoteMap[c] || {};
      const mn = lastMainNet(c), vr = volumeRatio(c);
      return '<tr><td class="link" data-stock="' + esc(c) + '">' + esc(w.name || q.f14 || c) + '</td><td>' + esc(c) + '</td>' +
        '<td class="' + sgn(q.f3) + '">' + fmt(q.f2) + '</td><td class="' + sgn(q.f3) + '">' + fmtPct(q.f3) + '</td>' +
        '<td>' + fmt(q.f7) + '%</td><td class="' + sgn(mn) + '">' + (mn === null || mn === undefined ? '--' : esc(money(mn))) + '</td>' +
        '<td>' + (vr ? fmt(vr, 2) : '--') + '</td></tr>';
    }).join('') : '<tr><td colspan="7" class="empty">还没有自选股，去「自选股」添加一只吧</td></tr>') + '</tbody>';

  // 管理表
  $('#watchlistTable').innerHTML = '<thead><tr><th>股票</th><th>代码</th><th>异动%</th><th>放量倍数</th><th>成本价</th><th>目标价</th><th>止损价</th><th>备注</th><th>操作</th></tr></thead><tbody>' +
    (S.watchlist.length ? S.watchlist.map((w) =>
      '<tr data-code="' + esc(w.code) + '"><td>' + esc(w.name || w.code) + '</td><td>' + esc(w.code) + '</td>' +
      '<td><input class="mini" data-f="alert_pct" value="' + esc(w.alert_pct) + '" /></td>' +
      '<td><input class="mini" data-f="alert_volume_ratio" value="' + esc(w.alert_volume_ratio) + '" /></td>' +
      '<td><input class="mini" data-f="cost_price" value="' + esc(w.cost_price == null ? '' : w.cost_price) + '" /></td>' +
      '<td><input class="mini" data-f="target_price" value="' + esc(w.target_price == null ? '' : w.target_price) + '" /></td>' +
      '<td><input class="mini" data-f="stop_price" value="' + esc(w.stop_price == null ? '' : w.stop_price) + '" /></td>' +
      '<td><input class="mini" data-f="note" value="' + esc(w.note || '') + '" style="width:120px;text-align:left" /></td>' +
      '<td><button class="row-btn" data-act="save">保存</button><button class="row-btn danger" data-act="del">删除</button></td></tr>'
    ).join('') : '<tr><td colspan="9" class="empty">暂无自选股</td></tr>') + '</tbody>';
}

/* ---------------- K线 / 资金图 ---------------- */
function ensureChart(id) {
  if (!S.charts[id]) {
    const el = document.getElementById(id);
    if (el) el.innerHTML = ''; // 清除空态占位文本
    S.charts[id] = echarts.init(el);
  }
  return S.charts[id];
}
function ma(arr, n) {
  return arr.map((_, i) => i < n - 1 ? null : arr.slice(i - n + 1, i + 1).reduce((a, b) => a + b, 0) / n);
}
function klineOption(arr) {
  const closes = arr.map((x) => x.close);
  const bars = arr.map((x) => [x.open, x.close, x.low, x.high]);
  const colors = arr.map((x) => x.close >= x.open ? '#e04545' : '#12996b');
  return {
    animation: false,
    grid: [{ left: 56, right: 16, top: 16, height: '52%' }, { left: 56, right: 16, top: '70%', height: '15%' }],
    dataZoom: [
      { type: 'inside', xAxisIndex: [0, 1], start: 0, end: 100, zoomOnMouseWheel: true, moveOnMouseMove: true, moveOnMouseWheel: false },
      { type: 'slider', xAxisIndex: [0, 1], start: 0, end: 100, bottom: '4%', height: 16, borderColor: '#d7dee9', fillerColor: 'rgba(37,99,235,.12)', handleStyle: { color: '#2563eb' }, dataBackground: { lineStyle: { color: '#9fb2cb' }, areaStyle: { color: '#e8edf5' } }, textStyle: { color: '#8a96a8', fontSize: 10 } }
    ],
    xAxis: [
      { type: 'category', data: arr.map((x) => x.date), gridIndex: 0, axisLabel: { show: false }, axisLine: { lineStyle: { color: '#d7dee9' } } },
      { type: 'category', data: arr.map((x) => x.date), gridIndex: 1, axisLabel: { color: '#8a96a8', fontSize: 10 }, axisLine: { lineStyle: { color: '#d7dee9' } } }
    ],
    yAxis: [{ scale: true, gridIndex: 0, splitLine: { lineStyle: { color: '#eef1f6' } } }, { scale: true, gridIndex: 1, splitLine: { show: false }, axisLabel: { show: false } }],
    tooltip: { trigger: 'axis', axisPointer: { type: 'cross' } },
    series: [
      { name: 'K线', type: 'candlestick', data: bars, itemStyle: { color: '#e04545', color0: '#12996b', borderColor: '#e04545', borderColor0: '#12996b' } },
      { name: 'MA5', type: 'line', data: ma(closes, 5), smooth: true, showSymbol: false, lineStyle: { width: 1, color: '#e0a020' } },
      { name: 'MA20', type: 'line', data: ma(closes, 20), smooth: true, showSymbol: false, lineStyle: { width: 1, color: '#2563eb' } },
      { name: '成交量', type: 'bar', xAxisIndex: 1, yAxisIndex: 1, data: arr.map((x, i) => ({ value: x.volume, itemStyle: { color: colors[i], opacity: .55 } })) }
    ]
  };
}
function drawKline() {
  const arr = S.klineByCode[S.selectedCode] || [];
  const tools = $('#klineTools');
  if (tools) tools.classList.toggle('hidden', !arr.length);
  if (!arr.length) return;
  ensureChart('klineChart').setOption(klineOption(arr), true);
}
function setKlineZoom(start, end) {
  const ch = S.charts.klineChart;
  if (!ch) return;
  const s = clamp(num(start, 0), 0, 100);
  const e = clamp(num(end, 100), 0, 100);
  const a = Math.min(s, e), b = Math.max(s, e);
  if (b - a < 3) return;
  [0, 1].forEach((i) => ch.dispatchAction({ type: 'dataZoom', dataZoomIndex: i, start: a, end: b }));
}
function klineZoomAction(action) {
  const ch = S.charts.klineChart;
  if (!ch) return;
  const opt = ch.getOption();
  const dz = (opt.dataZoom && opt.dataZoom[0]) || { start: 0, end: 100 };
  const len = ((S.klineByCode[S.selectedCode] || []).length) || 120;
  if (action === 'in' || action === 'out') {
    const center = (num(dz.start, 0) + num(dz.end, 100)) / 2;
    const span = clamp((num(dz.end, 100) - num(dz.start, 0)) * (action === 'in' ? 0.7 : 1.4), 3, 100);
    setKlineZoom(center - span / 2, center + span / 2);
  } else if (action === 'reset') setKlineZoom(0, 100);
  else if (/^\d+$/.test(action)) {
    const days = Math.min(num(action, 20), len);
    setKlineZoom(Math.max(0, 100 - days / len * 100), 100);
  }
}
function drawFlowChart(id) {
  const arr = (S.flowByCode[S.selectedCode] || []).slice(-30);
  const el = document.getElementById(id);
  if (!arr.length) {
    if (S.charts[id]) {
      S.charts[id].clear();
      S.charts[id].setOption({ graphic: { type: 'text', left: 'center', top: 'middle', style: { text: '资金流数据暂不可用，可点击「刷新资金」重试', fill: '#8a96a8', fontSize: 13 } } }, true);
    } else if (el) {
      el.innerHTML = '<div class="muted" style="padding:40px 0;text-align:center">资金流数据暂不可用，可点击「刷新资金」重试</div>';
    }
    return;
  }
  const ch = ensureChart(id);
  ch.setOption({
    animation: false,
    grid: { left: 60, right: 20, top: 30, bottom: 40 },
    legend: { top: 0, textStyle: { color: '#64748b', fontSize: 11 } },
    tooltip: { trigger: 'axis' },
    xAxis: { type: 'category', data: arr.map((x) => x.date.slice(5)), axisLabel: { color: '#8a96a8', fontSize: 10, interval: 4 } },
    yAxis: { type: 'value', name: '亿元', splitLine: { lineStyle: { color: '#eef1f6' } } },
    series: [
      { name: '大单净额(主力代理)', type: 'bar', data: arr.map((x) => +(x.main / 1e8).toFixed(3)), itemStyle: { color: '#e04545' } },
      { name: '中小单净额(散户代理)', type: 'bar', data: arr.map((x) => +((x.small + x.medium) / 1e8).toFixed(3)), itemStyle: { color: '#12996b' } }
    ]
  }, true);
}
// 资金流加载：回退优先、实时补充、失败不清空。返回最终数据数组。
async function loadFlow(code, { silent = false, force = false } = {}) {
  if (!code) return [];
  // 1) 已有内存数据：直接渲染，避免每次切股票都空白
  if (S.flowByCode[code] && S.flowByCode[code].length) {
    renderFlowView();
    // 超过 3 分钟则后台静默更新
    if (!force && Date.now() - num(S.flowFetchedAt[code], 0) < 180000) return S.flowByCode[code];
  } else {
    // 2) 数据库历史回退：先渲染，用户不再看到空白
    const dbFlow = flowFromDb(code);
    if (dbFlow.length) { S.flowByCode[code] = dbFlow; renderFlowView(); }
  }
  // 3) 实时接口补新（失败保留已有数据）
  try {
    const fl = await fetchFlow(code, 120);
    if (fl && fl.length) {
      S.flowByCode[code] = fl.map(parseF);
      S.flowFetchedAt[code] = Date.now();
      if (S.selectedCode === code) { drawFlowChart('flowChart'); renderFlowView(); }
      return S.flowByCode[code];
    }
  } catch (e) {
    if (!silent && !(S.flowByCode[code] || []).length) toast('资金流接口暂不可用，已尝试历史数据');
  }
  return S.flowByCode[code] || [];
}

async function selectStock(code) {
  S.selectedCode = code;
  if (!code) {
    $('#detailBody').classList.add('hidden');
    $('#detailEmpty').classList.remove('hidden');
    const tools = $('#klineTools');
    if (tools) tools.classList.add('hidden');
    return;
  }
  const w = findRow(code);
  $('#detailTitle').textContent = (w ? w.name : code) + ' · ' + code;
  $('#detailMeta').textContent = '近 120 交易日';
  $('#detailEmpty').classList.add('hidden');
  $('#detailBody').classList.remove('hidden');
  // K线与资金流解耦：K线失败不影响资金流展示，反之亦然
  try {
    const kl = await fetchKline(code, 120);
    S.klineByCode[code] = kl.map(asK);
    drawKline();
    renderExitTable();
  } catch (e) { toast('K线获取失败：' + e.message); }
  await loadFlow(code);
}

/* ---------------- K线弹窗（龙虎榜上榜股） ---------------- */
let klineModalSeq = 0;
async function openKlineModal(code, name) {
  code = String(code || '').trim();
  if (!/^\d{6}$/.test(code)) { toast('股票代码无效'); return; }
  const mask = $('#klineModal');
  if (!mask) return;
  S.klineModalCode = code;
  S.klineModalName = name || findRowName(code) || '';
  const title = S.klineModalName + ' · ' + code;
  $('#klineModalTitle').textContent = title;
  $('#klineModalMeta').textContent = '正在加载日线数据…';
  mask.classList.remove('hidden');
  const seq = ++klineModalSeq;
  const days = num($('#klineModalRange').value, 120);
  try {
    let arr = S.klineByCode[code];
    if (!arr || arr.length < days) {
      const kl = await fetchKline(code, Math.max(120, days));
      if (seq !== klineModalSeq) return;
      arr = kl.map(asK);
      S.klineByCode[code] = arr;
    }
    if (seq !== klineModalSeq) return;
    if (!arr.length) { $('#klineModalMeta').textContent = '暂无K线数据'; return; }
    const q = S.quoteMap[code] || {};
    $('#klineModalMeta').textContent = '现价 ' + fmt(q.f2) + ' · 涨跌 ' + fmtPct(q.f3) + ' · ' + arr.length + ' 个交易日 · 可滚轮缩放 / 拖拽平移';
    const ch = ensureChart('klineModalChart');
    requestAnimationFrame(() => { if (seq === klineModalSeq) { ch.resize(); ch.setOption(klineOption(arr), true); } });
  } catch (e) {
    if (seq !== klineModalSeq) return;
    $('#klineModalMeta').textContent = 'K线加载失败：' + (e.message || '行情接口暂不可用');
  }
}
function closeKlineModal() {
  $('#klineModal').classList.add('hidden');
  klineModalSeq++;
}

/* ---------------- 资金与离场 ---------------- */
function renderFlowView() {
  const code = S.selectedCode;
  if (!code) return;
  const fl = S.flowByCode[code] || [], kl = S.klineByCode[code] || [];
  const last = fl[fl.length - 1] || {}, lastK = kl[kl.length - 1] || {};
  const five = fl.slice(-5), fiveSum = five.reduce((s, x) => s + x.main, 0);
  const posDays = five.filter((x) => x.main > 0).length;
  const ratio = lastK.amount > 0 ? last.main / lastK.amount : 0;
  $('#flowStats').innerHTML = [
    ['最新大单净额', (isFinite(last.main) ? esc(money(last.main)) : '--') + '元', sgn(last.main)],
    ['近 5 日累计', (isFinite(fiveSum) ? esc(money(fiveSum)) : '--') + '元', sgn(fiveSum)],
    ['5 日净流入天数', posDays + ' / ' + five.length, ''],
    ['净额/成交额', isFinite(ratio) ? fmt(ratio * 100, 2) + '%' : '--', sgn(ratio)]
  ].map((x) => '<div class="stat"><div class="stat-label">' + x[0] + '</div><div class="stat-value ' + x[2] + '">' + x[1] + '</div></div>').join('');
  drawFlowChart('flowChartBig');

  const sig = [];
  if (posDays >= 3) sig.push(['good', '大单资金连续 ' + posDays + ' 日净流入', '连续性比单日金额更有参考意义，需结合价格是否同步走强。']);
  else if (posDays <= 1 && five.length >= 5) sig.push(['warn', '大单资金近 5 日多数净流出', '关注是否属于阶段性减仓，而非单日波动。']);
  if (isFinite(last.main) && isFinite(lastK.pct) && last.main > 0 && lastK.pct < 0) sig.push(['', '资金与价格背离', '大单净流入但股价下跌，需判断是承接还是对倒，建议等次日确认。']);
  if (isFinite(last.main) && isFinite(lastK.pct) && last.main < 0 && lastK.pct > 0) sig.push(['risk', '价涨但大单净流出', '上涨由中小单推动时持续性通常偏弱，警惕冲高回落。']);
  if (Math.abs(ratio) > 0.08) sig.push(['warn', '净额占成交额偏高（' + fmt(Math.abs(ratio) * 100, 1) + '%）', '比例过高时需排除大宗、调样等被动交易造成的统计偏差。']);
  sig.push(['', '口径提示', '"主力/散户"是按成交单大小划分的统计代理指标，无法识别真实账户身份，不可单独作为买卖依据。']);
  $('#flowSignals').innerHTML = sig.map((s) => '<div class="signal ' + s[0] + '"><b>' + esc(s[1]) + '</b><span>' + esc(s[2]) + '</span></div>').join('');
}

function atr14(kl) {
  if (kl.length < 15) return 0;
  const x = kl.slice(-15), trs = [];
  for (let i = 1; i < x.length; i++) trs.push(Math.max(x[i].high - x[i].low, Math.abs(x[i].high - x[i - 1].close), Math.abs(x[i].low - x[i - 1].close)));
  return trs.reduce((a, b) => a + b, 0) / trs.length;
}
function renderExitTable() {
  const code = S.selectedCode;
  if (!code) return;
  const w = findRow(code) || {}, q = S.quoteMap[code] || {};
  const pos = computeTrades(S.trades).positions[code];
  const cur = num(q.f2, 0);
  const base = pos ? pos.avgCost : (num(w.cost_price) || cur);
  const kl = S.klineByCode[code] || [];
  const high20 = kl.length ? Math.max(...kl.slice(-20).map((x) => x.high)) : base * 1.08;
  const a = atr14(kl);
  const scenarios = [
    ['保守（成本+3%）', base * 1.03, '小幅反弹即减仓，适合弱势或时间成本高的仓位'],
    ['中性（20日高点）', high20, '需趋势与量能配合，接近压力位时关注兑现'],
    ['乐观（现价+2ATR）', cur + 2 * a, '波动区间上沿，需消息或资金持续强化']
  ];
  const qty = pos ? pos.qty : 0;
  $('#exitTable').innerHTML = '<thead><tr><th>情景</th><th>参考离场价</th><th>较成本收益</th><th>较现价空间</th>' + (qty ? '<th>对应盈亏</th>' : '') + '<th>说明</th></tr></thead><tbody>' +
    scenarios.map((s) => {
      const p = s[1];
      return '<tr><td>' + esc(s[0]) + '</td><td>' + fmt(p) + '</td><td class="' + sgn(p - base) + '">' + fmtPct((p / base - 1) * 100) + '</td>' +
        '<td class="' + sgn(p - cur) + '">' + (cur ? fmtPct((p / cur - 1) * 100) : '--') + '</td>' +
        (qty ? '<td class="' + sgn(p - base) + '">' + esc(money((p - base) * qty)) + '</td>' : '') +
        '<td style="text-align:left;white-space:normal;color:#7b879b">' + esc(s[2]) + '</td></tr>';
    }).join('') + '</tbody>';
  if (w.stop_price) {
    $('#exitTable').insertAdjacentHTML('beforeend', '<tfoot><tr><td>设定止损价</td><td>' + fmt(w.stop_price) + '</td><td class="down">' + fmtPct((num(w.stop_price) / base - 1) * 100) + '</td><td>' + (cur ? fmtPct((num(w.stop_price) / cur - 1) * 100) : '--') + '</td>' + (qty ? '<td class="down">' + esc(money((num(w.stop_price) - base) * qty)) + '</td>' : '') + '<td style="text-align:left">跌破需量能确认，避免盘中插针误判</td></tr></tfoot>');
  }
}

/* ---------------- 交易与收益 ---------------- */
function computeTrades(list) {
  const sorted = [...list].sort((a, b) => new Date(a.trade_time).getTime() - new Date(b.trade_time).getTime());
  const lots = {}, rows = [];
  for (const t of sorted) {
    const code = t.code, q = num(t.quantity), p = num(t.price), fee = num(t.fee);
    if (t.side === 'buy') {
      if (!lots[code]) lots[code] = [];
      lots[code].push({ qty: q, price: p, feePer: fee / (q || 1), time: new Date(t.trade_time).getTime() });
      rows.push({ ...t, realized: null, holdDays: null, oversold: false });
    } else {
      let remain = q, cost = 0, buyFee = 0, holdMs = 0, usedQty = 0;
      const sellTime = new Date(t.trade_time).getTime();
      while (remain > 1e-6 && lots[code] && lots[code].length) {
        const lot = lots[code][0], use = Math.min(remain, lot.qty);
        cost += use * lot.price; buyFee += use * lot.feePer;
        holdMs += use * Math.max(0, sellTime - (lot.time || sellTime));
        usedQty += use;
        lot.qty -= use; remain -= use;
        if (lot.qty <= 1e-6) lots[code].shift();
      }
      const oversold = remain > 1e-6;
      rows.push({ ...t, realized: oversold ? null : p * q - fee - cost - buyFee,
        holdDays: usedQty ? holdMs / usedQty / 86400000 : null, oversold });
    }
  }
  const positions = {};
  Object.keys(lots).forEach((code) => {
    const arr = lots[code].filter((x) => x.qty > 1e-6);
    if (!arr.length) return;
    const qty = arr.reduce((s, x) => s + x.qty, 0);
    const total = arr.reduce((s, x) => s + x.qty * x.price + x.qty * x.feePer, 0);
    positions[code] = { qty, avgCost: total / qty, totalCost: total };
  });
  return { rows, positions };
}
/* 收益分析：仅对有 FIFO 配对结果的卖出计入已实现；浮盈依赖实时行情，缺失时不臆造 */
function tradeAnalytics(rows, positions) {
  const sells = rows.filter((r) => r.side === 'sell' && r.realized !== null);
  const wins = sells.filter((r) => r.realized > 0), losses = sells.filter((r) => r.realized < 0);
  const sum = (arr) => arr.reduce((s, r) => s + r.realized, 0);
  const avg = (arr) => arr.length ? sum(arr) / arr.length : null;
  const avgWin = avg(wins), avgLoss = avg(losses);
  const byCode = {};
  sells.forEach((r) => { byCode[r.code] = (byCode[r.code] || 0) + r.realized; });
  let cum = 0;
  const curve = sells.map((r) => { cum += r.realized; return { date: String(r.trade_time).slice(0, 10), value: cum, pnl: r.realized }; });
  let peak = 0, maxDrawdown = 0;
  curve.forEach((pt) => { peak = Math.max(peak, pt.value); maxDrawdown = Math.max(maxDrawdown, peak - pt.value); });
  const invested = rows.filter((r) => r.side === 'buy').reduce((s, r) => s + num(r.price) * num(r.quantity) + num(r.fee), 0);
  let floatTotal = null, mktValue = null, totalCost = 0;
  const codes = Object.keys(positions || {});
  if (codes.length) {
    let f = 0, mv = 0, has = false;
    codes.forEach((c) => {
      const p = positions[c], cur = num((S.quoteMap[c] || {}).f2, 0);
      totalCost += p.totalCost;
      if (cur > 0) { has = true; f += (cur - p.avgCost) * p.qty; mv += cur * p.qty; }
    });
    if (has) { floatTotal = f; mktValue = mv; }
  }
  const holds = sells.filter((r) => r.holdDays !== null);
  return {
    realized: sum(sells), sells: sells.length, wins: wins.length,
    winRate: sells.length ? wins.length / sells.length * 100 : null,
    avgWin, avgLoss,
    plRatio: (avgWin !== null && avgLoss !== null && avgLoss !== 0) ? Math.abs(avgWin / avgLoss) : null,
    maxWin: wins.length ? Math.max.apply(null, wins.map((r) => r.realized)) : null,
    maxLoss: losses.length ? Math.min.apply(null, losses.map((r) => r.realized)) : null,
    avgHoldDays: holds.length ? holds.reduce((s, r) => s + r.holdDays, 0) / holds.length : null,
    maxDrawdown, invested, totalCost, byCode, curve, floatTotal, mktValue,
    fees: rows.reduce((s, r) => s + num(r.fee), 0),
    oversells: rows.filter((r) => r.oversold).length
  };
}
function tradeMetricsHtml(a) {
  const m = (label, val, cls) => '<div class="ta-metric"><div class="ta-metric-label">' + label + '</div><div class="ta-metric-value ' + (cls || '') + '">' + val + '</div></div>';
  const mn = (v) => amt(v);
  return [
    m('平均盈利', a.avgWin === null ? '--' : mn(a.avgWin), 'up'),
    m('平均亏损', a.avgLoss === null ? '--' : mn(a.avgLoss), 'down'),
    m('最大单笔盈利', a.maxWin === null ? '--' : mn(a.maxWin), 'up'),
    m('最大单笔亏损', a.maxLoss === null ? '--' : mn(a.maxLoss), 'down'),
    m('平均持仓天数', a.avgHoldDays === null ? '--' : fmt(a.avgHoldDays, 1) + ' 天'),
    m('累计收益最大回撤', a.sells ? mn(a.maxDrawdown) : '--', a.maxDrawdown > 0 ? 'down' : ''),
    m('累计投入本金', mn(a.invested)),
    m('已实现 / 本金', a.invested > 0 ? fmtPct(a.realized / a.invested * 100) : '--', sgn(a.realized))
  ].join('');
}
function drawTradeCharts(a) {
  const c1 = ensureChart('tradePnlChart');
  if (!a.curve.length) gmEmptyChart(c1, '暂无配对平仓记录');
  else c1.setOption({
    animation: false,
    grid: { left: 66, right: 18, top: 14, bottom: 28 },
    tooltip: { trigger: 'axis', formatter: (p) => { const d = a.curve[p[0].dataIndex]; return d.date + '<br/>累计 <b>' + amt(d.value) + '</b><br/>本笔 ' + (d.pnl > 0 ? '+' : '') + amt(d.pnl); } },
    xAxis: { type: 'category', data: a.curve.map((x) => x.date), axisLabel: { color: '#94a3b8', fontSize: 10 } },
    yAxis: { type: 'value', splitLine: { lineStyle: { color: '#eef2f7' } }, axisLabel: { color: '#94a3b8', fontSize: 10, formatter: (v) => money(v) } },
    series: [{ type: 'line', data: a.curve.map((x) => x.value), smooth: true, showSymbol: a.curve.length <= 20,
      lineStyle: { width: 2, color: '#2563eb' }, itemStyle: { color: '#2563eb' }, areaStyle: { color: 'rgba(37,99,235,.12)' } }]
  }, true);
  const c2 = ensureChart('tradeByCodeChart');
  const entries = Object.keys(a.byCode).map((k) => [k, a.byCode[k]]).sort((x, y) => y[1] - x[1]);
  if (!entries.length) gmEmptyChart(c2, '暂无配对平仓记录');
  else c2.setOption({
    animation: false,
    grid: { left: 84, right: 62, top: 12, bottom: 24 },
    tooltip: { trigger: 'axis', axisPointer: { type: 'shadow' }, formatter: (p) => p[0].name + '：' + (p[0].value > 0 ? '+' : '') + amt(p[0].value) },
    xAxis: { type: 'value', splitLine: { lineStyle: { color: '#eef2f7' } }, axisLabel: { color: '#94a3b8', fontSize: 10, formatter: (v) => money(v) } },
    yAxis: { type: 'category', data: entries.map((e) => findRowName(e[0]) || e[0]), axisLabel: { color: '#526178', fontSize: 11 } },
    series: [{ type: 'bar', barWidth: '48%',
      data: entries.map((e) => ({ value: e[1], itemStyle: { color: e[1] >= 0 ? '#e04545' : '#12996b', borderRadius: 3 } })),
      label: { show: true, position: 'right', fontSize: 10, color: '#526178', formatter: (x) => (x.value > 0 ? '+' : '') + fmt(x.value, 0) } }]
  }, true);
  requestAnimationFrame(() => ['tradePnlChart', 'tradeByCodeChart'].forEach((id) => { const c = S.charts[id]; if (c) c.resize(); }));
}
function renderTrades() {
  const { rows, positions } = computeTrades(S.trades);
  const a = tradeAnalytics(rows, positions);
  const total = a.realized + (a.floatTotal || 0);
  const stat = (label, val, cls, sub) => '<div class="stat"><div class="stat-label">' + label + '</div><div class="stat-value ' + (cls || '') + '">' + val + '</div>' + (sub ? '<div class="stat-sub">' + sub + '</div>' : '') + '</div>';
  const buys = rows.filter((r) => r.side === 'buy').length;
  $('#tradeStats').innerHTML = [
    stat('已实现盈亏', amt(a.realized), sgn(a.realized), a.sells + ' 笔配对平仓'),
    stat('浮动盈亏', a.floatTotal === null ? '--' : amt(a.floatTotal), sgn(a.floatTotal), a.floatTotal === null ? '现价未获取' : '按实时行情'),
    stat('总盈亏', amt(total), sgn(total), a.floatTotal === null ? '仅含已实现' : '已实现 + 浮动'),
    stat('持仓市值', a.mktValue === null ? '--' : amt(a.mktValue), '', Object.keys(positions).length + ' 只持仓'),
    stat('平仓胜率', a.winRate === null ? '--' : fmt(a.winRate, 1) + '%', '', a.wins + ' 盈 / ' + (a.sells - a.wins) + ' 亏'),
    stat('盈亏比', a.plRatio === null ? '--' : fmt(a.plRatio, 2), '', '平均盈利 / 平均亏损'),
    stat('累计费用', amt(a.fees), '', '佣金 / 印花税等'),
    stat('交易笔数', String(rows.length), '', '买 ' + buys + ' / 卖 ' + (rows.length - buys))
  ].join('');
  $('#tradeAnalyticsStats').innerHTML = tradeMetricsHtml(a);
  drawTradeCharts(a);

  const selCode = $('#tradeFilterCode');
  if (selCode) {
    const cur = selCode.value;
    const codes = [...new Set(rows.map((r) => r.code))].sort();
    selCode.innerHTML = '<option value="ALL">全部股票</option>' + codes.map((c) => '<option value="' + esc(c) + '">' + esc(findRowName(c) || c) + ' ' + esc(c) + '</option>').join('');
    selCode.value = (cur === 'ALL' || codes.indexOf(cur) >= 0) ? cur : 'ALL';
  }
  const fc = ($('#tradeFilterCode') || {}).value || 'ALL';
  const fs = ($('#tradeFilterSide') || {}).value || 'ALL';
  const fk = String(($('#tradeFilterKey') || {}).value || '').trim().toLowerCase();
  const shown = rows.filter((r) => (fc === 'ALL' || r.code === fc) && (fs === 'ALL' || r.side === fs) &&
    (!fk || (String(r.code) + ' ' + (r.name || '') + ' ' + (r.note || '')).toLowerCase().indexOf(fk) >= 0));
  const shownPnl = shown.filter((r) => r.realized !== null).reduce((s, r) => s + r.realized, 0);
  $('#tradesTable').innerHTML = '<thead><tr><th>时间</th><th>股票</th><th>方向</th><th>价格</th><th>数量</th><th>费用</th><th>持仓天数</th><th>已实现收益</th><th>备注</th><th></th></tr></thead><tbody>' +
    (shown.length ? [...shown].reverse().map((r) =>
      '<tr><td>' + esc(new Date(r.trade_time).toLocaleString('zh-CN', { hour12: false })) + '</td>' +
      '<td>' + esc(r.name || findRowName(r.code)) + ' ' + esc(r.code) + '</td>' +
      '<td class="' + (r.side === 'buy' ? 'up' : 'down') + '">' + (r.side === 'buy' ? '买入' : '卖出') + '</td>' +
      '<td>' + fmt(r.price) + '</td><td>' + esc(r.quantity) + '</td><td>' + fmt(r.fee) + '</td>' +
      '<td>' + (r.holdDays === null ? '--' : fmt(r.holdDays, 1)) + '</td>' +
      '<td class="' + (r.realized === null ? '' : sgn(r.realized)) + '">' + (r.realized === null ? (r.oversold ? '<span class="tp-warn">超额</span>' : '--') : amt(r.realized)) + '</td>' +
      '<td>' + esc(r.note || '') + '</td><td><button class="row-btn danger" data-deltrade="' + esc(r.id) + '">删除</button></td></tr>'
    ).join('') : '<tr><td colspan="10" class="empty">' + (rows.length ? '没有符合筛选条件的交易' : '暂无交易记录') + '</td></tr>') +
    '</tbody><tfoot><tr><td colspan="7">显示 ' + shown.length + ' / ' + rows.length + ' 笔' + (a.oversells ? ' · 有 ' + a.oversells + ' 笔超额卖出未计入收益' : '') + '</td>' +
    '<td class="' + sgn(shownPnl) + '">' + amt(shownPnl) + '</td><td colspan="2"></td></tr></tfoot>';
  fillTradePick();
  updateTradePreview();
  renderPositions();
}
function findRowName(code) { const w = findRow(code); return w ? w.name : ''; }
function renderPositions() {
  const positions = computeTrades(S.trades).positions;
  const codes = Object.keys(positions);
  let sumCost = 0, sumMv = 0, sumFloat = 0, hasPrice = false;
  const body = codes.length ? codes.map((c) => {
    const p = positions[c], q = S.quoteMap[c] || {}, cur = q.f2;
    const has = cur && num(cur) > 0;
    const mv = has ? num(cur) * p.qty : null;
    const pnl = has ? (num(cur) - p.avgCost) * p.qty : null;
    sumCost += p.totalCost;
    if (has) { hasPrice = true; sumMv += mv; sumFloat += pnl; }
    return '<tr><td>' + esc(findRowName(c) || c) + ' ' + esc(c) + '</td><td>' + fmt(p.qty, 0) + '</td><td>' + fmt(p.avgCost) + '</td>' +
      '<td class="' + sgn(q.f3) + '">' + fmt(cur) + '</td><td>' + (mv === null ? '--' : amt(mv)) + '</td>' +
      '<td class="' + sgn(pnl) + '">' + (pnl === null ? '--' : amt(pnl)) + '</td>' +
      '<td class="' + sgn(pnl) + '">' + (pnl === null ? '--' : fmtPct((num(cur) / p.avgCost - 1) * 100)) + '</td></tr>';
  }).join('') : '<tr><td colspan="7" class="empty">暂无持仓，记录买入后在此查看浮动盈亏</td></tr>';
  const foot = codes.length ? '<tfoot><tr><td>合计</td><td>' + fmt(codes.reduce((s, c) => s + positions[c].qty, 0), 0) + '</td><td>--</td><td>--</td>' +
    '<td>' + (hasPrice ? amt(sumMv) : '--') + '</td>' +
    '<td class="' + sgn(sumFloat) + '">' + (hasPrice ? amt(sumFloat) : '--') + '</td>' +
    '<td class="' + sgn(sumFloat) + '">' + (hasPrice && sumCost > 0 ? fmtPct(sumFloat / sumCost * 100) : '--') + '</td></tr></tfoot>' : '';
  $('#positionTable').innerHTML = '<thead><tr><th>股票</th><th>持股</th><th>成本均价</th><th>现价</th><th>市值</th><th>浮动盈亏</th><th>收益率</th></tr></thead><tbody>' + body + '</tbody>' + foot;
}

/* ---------------- 情报自动更新（盘前基准 + 盘中持续跟踪） ---------------- */
function bjClock(ts, mode = 'time') {
  const s = new Date(ts + 8 * 3600 * 1000).toISOString();
  return mode === 'datetime' ? s.slice(0, 16).replace('T', ' ') : s.slice(11, 19);
}
function parseIntelUpdate(raw) {
  if (!raw || typeof raw !== 'string') return {};
  let s = raw.trim();
  const fence = s.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fence) s = fence[1].trim();
  try {
    const o = JSON.parse(s);
    return (o && typeof o === 'object' && !Array.isArray(o)) ? o : {};
  } catch (e) {
    const a = s.indexOf('{'), b = s.lastIndexOf('}');
    if (a >= 0 && b > a) { try { return JSON.parse(s.slice(a, b + 1)) || {}; } catch (e2) { /* fallthrough */ } }
    return { summary: s.slice(0, 200), slot: '', _parsed: false };
  }
}
function workdaysBetween(from, to) {
  const a = new Date(from + 'T00:00:00Z'), b = new Date(to + 'T00:00:00Z');
  if (isNaN(a.getTime()) || isNaN(b.getTime()) || b <= a) return 0;
  let n = 0;
  for (let t = a.getTime(); t < b.getTime(); t += 86400000) {
    const w = new Date(t).getUTCDay();
    if (w !== 0 && w !== 6) n += 1;
  }
  return n;
}
// 影响窗口随时间推进（按工作日估算，未扣节假日），历史情报不删除
function intelDuration(n) {
  const total = Math.max(0, num(n.duration_days, 0));
  const date = n.published_at ? String(n.published_at).slice(0, 10) : '';
  if (!date || total <= 0) return { total, elapsed: null, left: null, pct: 0, cls: '', label: '预计 ' + total + ' 个交易日' };
  const elapsed = workdaysBetween(date, bjDate());
  const left = Math.max(0, total - elapsed);
  const pct = Math.min(100, Math.round(elapsed / total * 100));
  if (elapsed >= total) return { total, elapsed, left: 0, pct: 100, cls: 'expired', label: '影响窗口已到期 · 预计 ' + total + ' 日 / 已过 ' + elapsed + ' 日' };
  if (left <= 1) return { total, elapsed, left, pct, cls: 'soon', label: '临近到期 · 剩余 ' + left + ' 日（已过 ' + elapsed + '/' + total + '）' };
  return { total, elapsed, left, pct, cls: 'active', label: '进行中 · 已过 ' + elapsed + '/' + total + ' 日 · 剩余 ' + left + ' 日' };
}
function renderSummaryLifecycle() {
  const box = $('#summaryLifecycle');
  if (!box) return;
  const states = (S.news || []).map(intelDuration);
  const withWindow = states.filter((x) => x.elapsed !== null);
  const active = withWindow.filter((x) => x.cls !== 'expired').length;
  const expired = withWindow.filter((x) => x.cls === 'expired').length;
  const pct = withWindow.length ? Math.round(active / withWindow.length * 100) : 0;
  box.innerHTML = '<span>影响窗口推进（按工作日估算，未扣节假日）：<b>' + active + '</b> 条仍在窗口内，<b>' + expired + '</b> 条已到期' +
    (withWindow.length ? '' : ' · 情报暂无可用发布时间') + '</span>' +
    '<span class="lc-track"><i style="width:' + pct + '%"></i></span>';
}
function renderIntelStatus() {
  const state = $('#intelAutoState');
  if (!state) return;
  const auto = !!S.settings.intelAuto;
  const trading = marketStatus().trading;
  let label = '已暂停', cls = 'pill';
  if (S.intelBusy) { label = '更新中…'; cls = 'pill pill-pre'; }
  else if (auto && trading) { label = '盘中自动更新中'; cls = 'pill pill-open'; }
  else if (auto) { label = '休市降频（30 分钟）'; cls = 'pill pill-after'; }
  state.textContent = label;
  state.className = cls;
  const cb = $('#intelAuto'); if (cb) cb.checked = auto;
  const sel = $('#intelInterval'); if (sel) sel.value = String(clamp(num(S.settings.intelInterval, 3), 1, 60));
  const mins = trading ? clamp(num(S.settings.intelInterval, 3), 1, 60) : 30;
  $('#intelAutoMeta').textContent =
    '上次更新 ' + (S.intelLastAt ? bjClock(S.intelLastAt) : '尚未更新') +
    ' · 下次 ' + (auto ? bjClock(S.intelNextAt).slice(0, 5) + '（每 ' + mins + ' 分钟）' : '已暂停') +
    ' · 已自动刷新 ' + S.intelRuns + ' 次' +
    ' · 情报 ' + S.news.length + ' 条 / 盘中进展 ' + S.intelUpdates.length + ' 条' +
    (S.intelLastNew ? ' · 上轮新增 ' + S.intelLastNew + ' 条' : '') +
    (S.intelErr ? ' · 上轮异常：' + S.intelErr : '');
  const hours = [8, 9, 10, 11, 13, 14];
  const done = {};
  if (S.summaryText) done[8] = true;
  (S.intelUpdates || []).forEach((u) => { const h = num(String(u.slot || '').slice(0, 2), -1); if (h >= 0) done[h] = true; });
  const nowH = num(bjNow().toISOString().slice(11, 13), 0);
  $('#intelAutoBars').innerHTML = hours.map((h) => {
    const isDone = !!done[h], isCur = auto && !isDone && nowH === h;
    const cls2 = isDone ? 'done' : isCur ? 'current' : 'pending';
    const txt = isDone ? '已采集' : isCur ? '本时段进行中' : (nowH > h ? '等待下一交易日' : '待采集');
    return '<div class="ia-bar ' + cls2 + '"><b>' + (h === 8 ? '盘前基准' : String(h).padStart(2, '0') + ' 点档') + '</b>' +
      '<span class="ia-bar-state">' + txt + '</span></div>';
  }).join('');
}
function renderIntelTimeline() {
  const box = $('#intelTimeline');
  if (!box) return;
  const items = (S.intelUpdates || []).slice().reverse();
  $('#intelTimelineMeta').textContent = items.length ? (bjDate() + ' · 共 ' + items.length + ' 条盘中进展') : '当日暂无进展';
  if (!items.length) {
    box.innerHTML = '<div class="empty">暂无盘中进展。盘前基准生成后，盘中各时点会自动写入进展记录；休市时段不采集。</div>';
    return;
  }
  box.innerHTML = items.map((u) => {
    const slot = esc(u.slot || (u._code || '').replace('_INTEL_', '') || '--:--');
    const n = num(u.newCount, 0);
    const titles = Array.isArray(u.newTitles) ? u.newTitles.filter(Boolean).slice(0, 5) : [];
    const checks = Array.isArray(u.signalChecks) ? u.signalChecks.slice(0, 4) : [];
    return '<div class="ia-tl-item ' + (n ? '' : 'quiet') + '"><span class="ia-tl-dot"></span><div class="ia-tl-main">' +
      '<div class="ia-tl-time">' + slot + '<span>' + esc(u.asOf || '') + '</span></div>' +
      '<div class="ia-tl-sum">' + esc(u.summary || u.note || '本轮无新增情报') + '</div>' +
      '<div class="ia-tl-tags"><span class="ia-chip ' + (n ? 'new' : '') + '">新增 ' + n + ' 条</span>' +
      (num(u.expired, 0) ? '<span class="ia-chip expired">' + num(u.expired, 0) + ' 条窗口到期</span>' : '') +
      (checks.length ? '<span class="ia-chip">信号核验 ' + checks.length + ' 条</span>' : '') + '</div>' +
      (titles.length ? '<div class="ia-tl-titles">新增：' + titles.map((t) => esc(t)).join('；') + '</div>' : '') +
      (checks.length ? '<div class="ia-checks">' + checks.map((c) => {
        const st = ['observed', 'pending', 'unverified'].includes(c && c.status) ? c.status : 'unverified';
        const lab = { observed: '已触发', pending: '观察中', unverified: '未判定' }[st];
        return '<div class="ia-check ' + st + '"><b>' + lab + '</b><span>' + esc((c && c.text) || '') + (c && c.note ? ' · ' + esc(c.note) : '') + '</span></div>';
      }).join('') + '</div>' : '') +
      '</div></div>';
  }).join('');
}
function renderGlobalIntraday() {
  const box = $('#globalIntraday');
  if (!box) return;
  const d = S.globalMarket || {};
  const checks = Array.isArray(d.signalChecks) ? d.signalChecks : [];
  if (!d.intradayAsOf && !checks.length && !d.intradayNote) {
    box.innerHTML = '<div class="gmi-empty">盘中验证：每个交易日 14 点档自动检索日韩盘中/收盘与可核实信号，写回本卡片；美股实时行情由前端每轮自动刷新。当前尚未生成盘中验证。</div>';
    return;
  }
  box.innerHTML = '<div class="gmi-card"><h4>盘中验证 · ' + esc(d.intradayAsOf || '') + '</h4>' +
    '<p>' + esc(d.intradayNote || '') + '</p>' +
    (checks.length ? '<div class="gmi-checks">' + checks.map((c) => {
      const st = ['observed', 'pending', 'unverified'].includes(c && c.status) ? c.status : 'unverified';
      const lab = { observed: '已触发', pending: '观察中', unverified: '未判定' }[st];
      return '<div class="gmi-check ' + st + '"><b>' + lab + '</b><span>' + esc((c && c.text) || '') + (c && c.note ? ' · ' + esc(c.note) : '') + '</span></div>';
    }).join('') + '</div>' : '') +
    '<p class="muted small" style="margin-top:8px">信号状态由公开信息判定，无法核实时一律标为「未判定」，请结合盘面人工核对。</p></div>';
}
async function refreshIntelCore() {
  const [news, reports] = await Promise.all([dbSelect('news_sentiment'), dbSelect('ai_reports')]);
  const before = S.news.length;
  S.news = news;
  S.reviews = reports.filter((x) => x.kind === 'daily_review');
  S.assistantReports = reports.filter((x) => x.kind === 'assistant_auto');
  const gm = reports.filter((x) => x.kind === 'global_market').sort((a, b) => String(b.report_date || '').localeCompare(String(a.report_date || '')))[0];
  S.globalMarket = gm ? parseGlobalReport(gm.content) : null;
  const today = bjDate();
  const pre = reports.filter((x) => x.kind === 'premarket' && x.report_date === today).sort((a, b) => (b.id || 0) - (a.id || 0))[0];
  if (pre && pre.content) {
    S.summaryText = pre.content;
    $('#summaryText').textContent = pre.content + '\n\n' + DISCLAIMER;
    $('#summaryMeta').textContent = '盘前基准 + 盘中进展 · 更新于 ' + bjClock(Date.now(), 'datetime');
    $('#summaryCard').classList.remove('hidden');
  }
  S.intelUpdates = reports.filter((x) => x.kind === 'intel_update' && x.report_date === today)
    .map((x) => ({ ...parseIntelUpdate(x.content), _code: x.code }))
    .sort((a, b) => String(a.slot || '').localeCompare(String(b.slot || '')));
  renderNews();
  renderSentimentViz();
  renderSummaryViz();
  renderIntradaySentiment();
  renderSingleSentimentBoard();
  renderGlobalMarket();
  renderGlobalIntraday();
  renderIntelTimeline();
  const live = await fetchGlobalUSLive().catch(() => null);
  if (live && live.length) { S.globalUSLive = live; renderGlobalMarket(); }
  return { newCount: Math.max(0, news.length - before), updates: S.intelUpdates.length, news: news.length };
}
async function refreshIntel(manual = false) {
  if (S.intelBusy) { if (manual) toast('情报正在更新中，请稍候'); return null; }
  S.intelBusy = true;
  renderIntelStatus();
  try {
    const r = await withTimeout(refreshIntelCore(), 25000);
    S.intelLastAt = Date.now();
    S.intelRuns += 1;
    S.intelLastNew = r.newCount;
    S.intelErr = '';
    if (manual) toast(r.newCount ? ('情报已更新，新增 ' + r.newCount + ' 条') : '情报已刷新（本轮无新增）');
    return r;
  } catch (e) {
    S.intelErr = e.message || '更新失败';
    if (manual) toast('情报更新失败：' + S.intelErr);
    return null;
  } finally {
    S.intelBusy = false;
    renderIntelStatus();
  }
}
function scheduleIntel() {
  clearTimeout(S.intelTimer);
  S.intelNextAt = 0;
  if (!S.settings.intelAuto) { renderIntelStatus(); return; }
  const trading = marketStatus().trading;
  const mins = trading ? clamp(num(S.settings.intelInterval, 3), 1, 60) : 30;
  S.intelNextAt = Date.now() + mins * 60000;
  S.intelTimer = setTimeout(async () => {
    if (document.visibilityState === 'visible' && S.session) await refreshIntel(false);
    scheduleIntel();
  }, mins * 60000);
  renderIntelStatus();
}
async function persistIntelSettings() {
  const r = await cloud.database.from('user_settings').upsert({ key: 'prefs', value: S.settings }, { onConflict: 'owner_id,key' });
  if (r.error) toast('自动更新设置保存失败：' + r.error.message);
}

/* ---------------- 情报 ---------------- */
function renderNews() {
  const sel = $('#newsFilter'), cur = sel.value;
  sel.innerHTML = '<option value="ALL">全部自选股</option>' + S.watchlist.map((w) => '<option value="' + esc(w.code) + '">' + esc(w.name || w.code) + '</option>').join('');
  sel.value = cur && (cur === 'ALL' || S.watchlist.some((w) => w.code === cur)) ? cur : 'ALL';
  const list = S.news.filter((n) => sel.value === 'ALL' || n.code === sel.value);
  const tagFor = (s) => {
    const v = num(s, 0);
    return v > 20 ? '<span class="tag tag-pos">偏利好 ' + fmt(v, 0) + '</span>' : v < -20 ? '<span class="tag tag-neg">偏利空 ' + fmt(v, 0) + '</span>' : '<span class="tag">中性 ' + fmt(v, 0) + '</span>';
  };
  const levelFor = (l) => l === '强' ? '<span class="tag tag-strong">影响：强</span>' : l === '中' ? '<span class="tag tag-mid">影响：中</span>' : '<span class="tag">影响：' + esc(l || '弱') + '</span>';
  $('#newsList').innerHTML = list.length ? list.map((n) => {
    const dur = intelDuration(n);
    return '<div class="news-item"><div class="news-top">' +
      '<span class="tag">' + esc(findRowName(n.code) || n.code) + '</span>' + tagFor(n.sentiment_score) + levelFor(n.impact_level) +
      '<span class="tag news-dur ' + dur.cls + '" title="' + esc(dur.label) + '">' + esc(dur.label) + '</span></div>' +
      '<div class="news-title">' + (n.url ? '<a href="' + esc(n.url) + '" target="_blank" rel="noopener">' + esc(n.title) + '</a>' : esc(n.title)) + '</div>' +
      '<div class="news-rationale">' + esc(n.rationale || '') + '</div>' +
      (dur.elapsed !== null ? '<div class="dur-track ' + dur.cls + '"><i style="width:' + dur.pct + '%"></i></div>' : '') +
      '<div class="news-meta">' + esc(n.source || '来源未标注') + ' · ' + esc(n.published_at ? new Date(n.published_at).toLocaleString('zh-CN', { hour12: false }) : '时间未标注') + '</div></div>';
  }).join('') : '<div class="empty">情报库暂无记录。盘前生成基准、盘中各时点自动采集新消息并推进影响窗口，无需手动刷新。</div>';

  $('#overviewNews').innerHTML = S.news.length ? S.news.slice(0, 6).map((n) =>
    '<div class="news-mini"><div class="t">' + esc(n.title) + '</div><div class="news-meta">' + esc(findRowName(n.code) || n.code) + ' · ' + esc(n.impact_level || '弱') + '影响 · ' + esc(n.duration_days == null ? '—' : n.duration_days) + '日</div></div>'
  ).join('') : '<div class="empty" style="width:100%">暂无情报，等待盘前自动采集</div>';
}

/* ---------------- 情绪可视化 ---------------- */
const IMPACT_W = { 强: 1.5, 中: 1, 弱: 0.6, 噪音: 0.2 };
const impactWeight = (level) => IMPACT_W[level] || 0.6;
function sentimentVizData() {
  const news = S.news.slice();
  let weighted = 0, totalW = 0;
  const byCode = {}, impact = {}, duration = {};
  news.forEach((n) => {
    const w = impactWeight(n.impact_level);
    weighted += num(n.sentiment_score) * w;
    totalW += w;
    const c = n.code;
    if (!byCode[c]) byCode[c] = { sum: 0, w: 0, count: 0 };
    byCode[c].sum += num(n.sentiment_score) * w;
    byCode[c].w += w;
    byCode[c].count += 1;
    const lv = IMPACT_W[n.impact_level] ? n.impact_level : '弱';
    impact[lv] = (impact[lv] || 0) + 1;
    const d = num(n.duration_days, 0);
    const bucket = d <= 1 ? '1日' : d <= 3 ? '2-3日' : d <= 5 ? '4-5日' : '5日以上';
    duration[bucket] = (duration[bucket] || 0) + 1;
  });
  const overall = totalW ? clamp(Math.round(weighted / totalW), -100, 100) : 0;
  const stocks = Object.keys(byCode).map((code) => ({
    code, name: findRowName(code) || code,
    score: byCode[code].w ? clamp(Math.round(byCode[code].sum / byCode[code].w), -100, 100) : 0,
    count: byCode[code].count
  })).sort((a, b) => a.score - b.score);
  const timeline = news.filter((n) => n.published_at).map((n) => ({
    date: String(n.published_at).slice(0, 10),
    score: num(n.sentiment_score),
    level: n.impact_level || '弱',
    name: findRowName(n.code) || n.code,
    title: n.title
  })).sort((a, b) => a.date < b.date ? -1 : 1);
  return { overall, stocks, impact, duration, timeline, count: news.length };
}
function renderSentimentViz() {
  const d = sentimentVizData();
  const pos = d.overall > 20, neg = d.overall < -20;
  const c1 = ensureChart('sentimentGauge');
  c1.setOption({
    animation: false,
    series: [{
      type: 'gauge', min: -100, max: 100, startAngle: 210, endAngle: -30, radius: '88%', center: ['50%', '58%'],
      axisLine: { lineStyle: { width: 14, color: [[0.5, '#12996b'], [0.75, '#dbe2ea'], [1, '#e04545']] } },
      pointer: { width: 4, length: '62%', itemStyle: { color: '#334155' } },
      axisLabel: { distance: -20, fontSize: 9, color: '#94a3b8' },
      splitLine: { show: false }, axisTick: { show: false },
      detail: { fontSize: 26, offsetCenter: [0, '38%'], formatter: '{value}', color: pos ? '#e04545' : neg ? '#12996b' : '#475569' },
      title: { show: false }, data: [{ value: d.overall }]
    }]
  }, true);

  const levels = ['强', '中', '弱', '噪音'];
  const levelColors = { 强: '#7c3aed', 中: '#2563eb', 弱: '#94a3b8', 噪音: '#d7dee9' };
  const impactItems = {};
  S.news.forEach((n) => {
    const lv = IMPACT_W[n.impact_level] ? n.impact_level : '弱';
    if (!impactItems[lv]) impactItems[lv] = [];
    impactItems[lv].push(n);
  });
  const impactTip = (p) => {
    const lv = p.name || '';
    const list = impactItems[lv] || [];
    const scoreCls = (v) => num(v, 0) > 20 ? 'up' : num(v, 0) < -20 ? 'down' : 'flat';
    const head = '<div class="viz-tip-head"><b>' + esc(lv) + '影响</b><span>' + p.value + ' 条 · ' + fmt(p.percent, 1) + '%</span></div>';
    const rows = list.slice(0, 8).map((n, i) => {
      const rationale = String(n.rationale || '');
      const date = n.published_at ? String(n.published_at).slice(0, 10) : '';
      return '<div class="viz-tip-item">' +
        '<div class="viz-tip-title">' + (i + 1) + '. ' + esc(n.title || '（无标题）') + '</div>' +
        '<div class="viz-tip-meta">' + esc(findRowName(n.code) || n.code || '—') + ' · <span class="' + scoreCls(n.sentiment_score) + '">' +
        (num(n.sentiment_score, 0) > 20 ? '偏利好 ' : num(n.sentiment_score, 0) < -20 ? '偏利空 ' : '中性 ') + fmt(n.sentiment_score, 0) + '</span>' +
        ' · 预计 ' + esc(n.duration_days == null ? '—' : n.duration_days) + ' 日' + (date ? ' · ' + esc(date) : '') + '</div>' +
        (rationale ? '<div class="viz-tip-reason">' + esc(rationale.slice(0, 90)) + (rationale.length > 90 ? '…' : '') + '</div>' : '') +
        '</div>';
    }).join('');
    const more = list.length > 8 ? '<div class="viz-tip-more">另有 ' + (list.length - 8) + ' 条未显示，可在情报列表查看全部</div>' : '';
    return '<div class="viz-tip">' + head + (rows || '<div class="viz-tip-item muted">该分组暂无明细</div>') + more + '</div>';
  };
  const c2 = ensureChart('impactChart');
  c2.setOption({
    animation: false,
    tooltip: {
      trigger: 'item', confine: true, padding: 0,
      backgroundColor: '#fff', borderColor: '#e5e9f0', borderWidth: 1,
      extraCssText: 'box-shadow:0 8px 30px rgba(16,30,54,.16);border-radius:10px;max-width:380px;',
      textStyle: { color: '#172033', fontSize: 12 },
      formatter: impactTip
    },
    legend: { bottom: 0, textStyle: { color: '#64748b', fontSize: 11 } },
    series: [{
      type: 'pie', radius: ['38%', '62%'], center: ['50%', '44%'], avoidLabelOverlap: true,
      itemStyle: { borderColor: '#fff', borderWidth: 2 },
      label: { show: true, formatter: '{b}\n{c}', fontSize: 11, color: '#526178' },
      data: levels.filter((x) => d.impact[x]).map((x) => ({ name: x, value: d.impact[x], itemStyle: { color: levelColors[x] } }))
    }]
  }, true);

  const buckets = ['1日', '2-3日', '4-5日', '5日以上'];
  const c3 = ensureChart('durationChart');
  c3.setOption({
    animation: false,
    grid: { left: 48, right: 14, top: 16, bottom: 26 },
    tooltip: { trigger: 'axis' },
    xAxis: { type: 'category', data: buckets, axisLabel: { color: '#64748b', fontSize: 10 } },
    yAxis: { type: 'value', minInterval: 1, splitLine: { lineStyle: { color: '#eef2f7' } }, axisLabel: { color: '#94a3b8' } },
    series: [{ type: 'bar', barWidth: '46%', data: buckets.map((b) => d.duration[b] || 0), itemStyle: { color: '#2563eb', borderRadius: [4, 4, 0, 0] }, label: { show: true, position: 'top', fontSize: 10, color: '#526178' } }]
  }, true);

  const c4 = ensureChart('stockSentimentChart');
  c4.setOption({
    animation: false,
    grid: { left: 88, right: 26, top: 12, bottom: 24 },
    tooltip: { trigger: 'axis', axisPointer: { type: 'shadow' }, formatter: (p) => p[0].name + '<br/>情绪分：' + p[0].value + '（' + d.stocks[p[0].dataIndex].count + ' 条）' },
    xAxis: { type: 'value', min: -100, max: 100, splitLine: { lineStyle: { color: '#eef2f7' } }, axisLabel: { color: '#94a3b8', fontSize: 10 } },
    yAxis: { type: 'category', data: d.stocks.map((x) => x.name), axisLabel: { color: '#526178', fontSize: 11 } },
    series: [{
      type: 'bar', data: d.stocks.map((x) => ({ value: x.score, itemStyle: { color: x.score >= 0 ? '#e04545' : '#12996b', borderRadius: 3 } })),
      label: { show: true, position: 'right', fontSize: 10, color: '#526178', formatter: (x) => x.value > 0 ? '+' + x.value : x.value }
    }]
  }, true);

  const c5 = ensureChart('newsTimelineChart');
  const dates = Array.from(new Set(d.timeline.map((x) => x.date))).sort();
  c5.setOption({
    animation: false,
    grid: { left: 52, right: 20, top: 16, bottom: 30 },
    tooltip: {
      trigger: 'item',
      formatter: (p) => p.data[3] + '<br/>' + p.data[4] + ' · ' + p.data[2] + '影响<br/>情绪分：' + p.data[1]
    },
    xAxis: { type: 'category', data: dates, boundaryGap: true, axisLabel: { color: '#64748b', fontSize: 10 }, axisLine: { lineStyle: { color: '#d7dee9' } } },
    yAxis: { type: 'value', min: -100, max: 100, name: '情绪分', splitLine: { lineStyle: { color: '#eef2f7' } }, axisLabel: { color: '#94a3b8' } },
    series: [{
      type: 'scatter',
      data: d.timeline.map((x) => [x.date, x.score, impactWeight(x.level) * 9 + 7, x.title, x.name, x.level]),
      symbolSize: (v) => v[2],
      itemStyle: { color: (p) => p.data[1] >= 0 ? '#e04545' : '#12996b', opacity: 0.75 },
      markLine: { silent: true, symbol: 'none', data: [{ yAxis: 0, lineStyle: { color: '#cbd5e1', type: 'dashed' } }] }
    }]
  }, true);
  renderIntradaySentiment();
  renderSingleSentimentBoard();
  renderSummaryViz();
}

/* ---------------- 外部盘总结（美股 / 日股 / 韩股） ---------------- */
function parseGlobalReport(raw) {
  if (!raw || typeof raw !== 'string') return null;
  let s = raw.trim();
  const fence = s.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fence) s = fence[1].trim();
  const valid = (o) => (o && Array.isArray(o.markets)) ? o : null;
  try { return valid(JSON.parse(s)); } catch (e) { /* 继续容错 */ }
  const a = s.indexOf('{'), b = s.lastIndexOf('}');
  if (a >= 0 && b > a) { try { return valid(JSON.parse(s.slice(a, b + 1))); } catch (e2) { /* noop */ } }
  return null;
}
async function fetchGlobalUSLive() {
  try {
    await loadScript('https://qt.gtimg.cn/q=usDJI,usIXIC,usINX', 'gb18030');
    const pick = (id, name) => {
      const a = String(window['v_' + id] || '').split('~');
      if (a.length < 33) return null;
      const close = num(a[3], null), pct = num(a[32], null);
      if (close === null || pct === null) return null;
      return { name: name, close: close, pct: pct, date: String(a[30] || '').slice(0, 16) };
    };
    const out = [pick('usDJI', '道琼斯'), pick('usIXIC', '纳斯达克'), pick('usINX', '标普500')].filter(Boolean);
    return out.length ? out : null;
  } catch (e) { return null; }
}
function gmPct(v) {
  if (v === null || v === undefined || v === '' || !isFinite(Number(v))) return { text: '--', color: '#94a3b8' };
  const n = Number(v);
  return { text: (n > 0 ? '+' : '') + fmt(n, 2) + '%', color: n > 0 ? '#e04545' : n < 0 ? '#12996b' : '#64748b' };
}
/* ---- 外部盘量化：硬指标由真实涨跌幅计算，模型打分单独标注 ---- */
const GM_W = { US: 0.5, JP: 0.25, KR: 0.25 };
const GM_LABEL = { US: '美股', JP: '日股', KR: '韩股' };
function gmClamp(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }
function gmNum(v) { const n = Number(v); return (v === null || v === undefined || v === '' || !isFinite(n)) ? null : n; }
function gmQuant(byCode) {
  const scores = {}, means = {}, counts = {};
  let wAcc = 0, wSum = 0, valid = 0;
  ['US', 'JP', 'KR'].forEach((code) => {
    const m = byCode[code];
    const vals = (m && Array.isArray(m.indices) ? m.indices : []).map((ix) => gmNum(ix && ix.pct)).filter((v) => v !== null);
    counts[code] = vals.length; valid += vals.length;
    const mean = vals.length ? vals.reduce((a, b) => a + b, 0) / vals.length : null;
    means[code] = mean;
    // 单日 ±5% 视为情绪极值，线性映射到 ±100 分
    scores[code] = mean === null ? null : Math.round(gmClamp(mean * 20, -100, 100));
    if (mean !== null) { wAcc += GM_W[code] * mean; wSum += GM_W[code]; }
  });
  const weightedPct = wSum ? wAcc / wSum : null;
  const risk = weightedPct === null ? null : Math.round(gmClamp(weightedPct * 20, -100, 100));
  const sc = ['US', 'JP', 'KR'].map((c) => scores[c]).filter((v) => v !== null);
  const ranked = ['US', 'JP', 'KR'].filter((c) => scores[c] !== null).sort((a, b) => scores[b] - scores[a]);
  return {
    scores: scores, means: means, counts: counts, valid: valid,
    weightedPct: weightedPct, risk: risk,
    completeness: Math.round(gmClamp(valid / 5 * 100, 0, 100)),
    spread: sc.length > 1 ? Math.max.apply(null, sc) - Math.min.apply(null, sc) : null,
    ranked: ranked
  };
}
function gmHlNum(s) {
  return esc(s).replace(/(\d+(?:\.\d+)?\s*(?:%|亿|万|点|个基点|bps|bp|美元|日元|韩元))/g, '<span class="gm-num">$1</span>');
}
function gmHighlightsHtml(data) {
  const list = (data && Array.isArray(data.highlights)) ? data.highlights.filter(Boolean) : [];
  if (!list.length) return '<div class="gm-empty">暂无信息要点，等待 08:35 盘前采集</div>';
  const srcMap = { US: '美股', JP: '日股', KR: '韩股', CROSS: '跨市场' };
  return list.map((h, i) => {
    // 兼容旧归档：纯字符串要点
    if (typeof h === 'string') return '<div class="gm-hl"><span class="gm-hl-n">' + (i + 1) + '</span><span>' + esc(h) + '</span></div>';
    const dir = (h.direction === 'positive' || h.direction === 'negative') ? h.direction : 'neutral';
    const dirText = dir === 'positive' ? '偏利好' : dir === 'negative' ? '偏利空' : '中性';
    const barColor = dir === 'positive' ? '#e04545' : dir === 'negative' ? '#12996b' : '#94a3b8';
    const iv = gmNum(h.impact);
    const impact = gmClamp(iv === null ? 0 : iv, 0, 100);
    return '<div class="gm-hl-card d-' + dir + '">' +
      '<div class="gm-hl-top"><span class="gm-hl-n">' + (i + 1) + '</span>' +
      (h.tag ? '<span class="gm-hl-tag">' + esc(h.tag) + '</span>' : '') +
      '<span class="gm-hl-src">' + esc(srcMap[h.source] || '外部盘') + '</span>' +
      '<span class="gm-hl-dir d-' + dir + '">' + dirText + '</span></div>' +
      '<div class="gm-hl-text">' + gmHlNum(h.text || '') + '</div>' +
      '<div class="gm-hl-meter"><div class="gm-hl-meter-bar"><i style="width:' + impact + '%;background:' + barColor + '"></i></div>' +
      '<span class="gm-hl-impact">强度 ' + Math.round(impact) + '/100</span></div>' +
      (h.signal ? '<div class="gm-hl-signal"><b>验证</b>' + gmHlNum(h.signal) + '</div>' : '') + '</div>';
  }).join('');
}
function renderGlobalQuant(q) {
  const el = $('#globalQuant');
  if (!el) return;
  const tone = (v) => v === null ? '' : v > 12 ? 'q-pos' : v < -12 ? 'q-neg' : '';
  const cls = (v) => v === null ? '' : v > 12 ? 'pos' : v < -12 ? 'neg' : '';
  const riskText = q.risk === null ? '--' : (q.risk > 0 ? '+' : '') + q.risk;
  const riskTag = q.risk === null ? '等待行情' : q.risk >= 40 ? '明显偏多' : q.risk > 12 ? '偏多' : q.risk <= -40 ? '明显避险' : q.risk < -12 ? '偏避险' : '中性';
  const wp = q.weightedPct;
  const wpText = wp === null ? '--' : (wp > 0 ? '+' : '') + fmt(wp, 2) + '%';
  const spreadText = q.spread === null ? '--' : q.spread + ' 分';
  const spreadTag = q.spread === null ? '市场数据不足' : q.spread >= 60 ? '明显分化' : q.spread >= 25 ? '轻度分化' : '方向一致';
  const lead = q.ranked.length ? q.ranked[0] : null;
  const lag = q.ranked.length > 1 ? q.ranked[q.ranked.length - 1] : null;
  const sgn = (v) => (v > 0 ? '+' : '') + v;
  const leadText = lead ? GM_LABEL[lead] + ' ' + sgn(q.scores[lead]) : '--';
  const lagText = lag ? GM_LABEL[lag] + ' ' + sgn(q.scores[lag]) : '--';
  const card = (label, val, vcls, sub, barPct, barColor, qcls) =>
    '<div class="gm-q ' + (qcls || '') + '"><div class="gm-q-label">' + label + '</div>' +
    '<div class="gm-q-val ' + (vcls || '') + '">' + val + '</div>' +
    '<div class="gm-q-sub">' + sub + '</div>' +
    (barPct === null || barPct === undefined ? '' : '<div class="gm-q-bar"><i style="width:' + gmClamp(barPct, 0, 100) + '%;background:' + (barColor || '#2563eb') + '"></i></div>') + '</div>';
  const riskColor = q.risk === null ? '#94a3b8' : q.risk > 12 ? '#e04545' : q.risk < -12 ? '#12996b' : '#94a3b8';
  el.innerHTML =
    card('外围风险偏好分', riskText, cls(q.risk), riskTag + ' · 加权换算 ±100', q.risk === null ? null : (q.risk + 100) / 2, riskColor, tone(q.risk)) +
    card('外围合力涨跌', wpText, wp === null ? '' : wp > 0 ? 'pos' : wp < 0 ? 'neg' : '', '美股50% / 日韩各25%', wp === null ? null : Math.abs(wp) / 5 * 100, wp === null ? '#94a3b8' : wp > 0 ? '#e04545' : '#12996b') +
    card('数据完备度', q.completeness + '%', '', q.valid + ' / 5 个指数有效', q.completeness, '#2563eb') +
    card('市场分化度', spreadText, '', spreadTag + ' · 强弱分差', q.spread === null ? null : q.spread / 2, '#7c3aed') +
    card('最强 / 最弱市场', leadText, lead && q.scores[lead] > 12 ? 'pos' : '', lag ? '最弱 ' + lagText : '仅一个市场有效', null, null);
}
function gmEmptyChart(ch, text) {
  ch.setOption({ animation: false, title: { text: text, left: 'center', top: 'middle', textStyle: { color: '#94a3b8', fontSize: 12, fontWeight: 'normal' } }, xAxis: { show: false }, yAxis: { show: false }, series: [] }, true);
}
function gmDrawGauge(risk) {
  const ch = ensureChart('globalGauge');
  if (risk === null) { gmEmptyChart(ch, '行情数据待采集'); return; }
  ch.setOption({
    animation: false,
    series: [{
      type: 'gauge', min: -100, max: 100, startAngle: 205, endAngle: -25,
      center: ['50%', '56%'], radius: '86%',
      axisLine: { lineStyle: { width: 15, color: [[0.4, '#12996b'], [0.6, '#cbd5e1'], [1, '#e04545']] } },
      pointer: { show: true, length: '58%', width: 5, itemStyle: { color: '#334155' } },
      axisTick: { show: false }, splitLine: { show: false },
      axisLabel: { distance: 18, color: '#94a3b8', fontSize: 10, formatter: (v) => v === -100 ? '避险' : v === 0 ? '中性' : v === 100 ? '偏好' : '' },
      detail: { valueAnimation: false, offsetCenter: [0, '42%'], fontSize: 22, fontWeight: 700,
        color: risk > 12 ? '#e04545' : risk < -12 ? '#12996b' : '#64748b',
        formatter: (v) => (v > 0 ? '+' : '') + Math.round(v) + ' 分' },
      title: { show: false },
      data: [{ value: risk }]
    }]
  }, true);
}
function gmDrawStrength(q) {
  const ch = ensureChart('globalStrengthChart');
  const rows = ['US', 'JP', 'KR'].map((c) => ({ name: GM_LABEL[c], score: q.scores[c] }));
  if (!rows.some((r) => r.score !== null)) { gmEmptyChart(ch, '行情数据待采集'); return; }
  ch.setOption({
    animation: false,
    grid: { left: 56, right: 66, top: 12, bottom: 24 },
    tooltip: { trigger: 'axis', axisPointer: { type: 'shadow' }, formatter: (p) => { const r = rows[p[0].dataIndex]; return r.name + '：' + (r.score === null ? '数据不可用' : (r.score > 0 ? '+' : '') + r.score + ' 分（均涨跌 ' + (q.means[['US', 'JP', 'KR'][p[0].dataIndex]] === null ? '--' : fmt(q.means[['US', 'JP', 'KR'][p[0].dataIndex]], 2) + '%') + '）'); } },
    xAxis: { type: 'value', min: -100, max: 100, splitLine: { lineStyle: { color: '#eef2f7' } }, axisLabel: { color: '#94a3b8', fontSize: 10 } },
    yAxis: { type: 'category', data: rows.map((r) => r.name), axisLabel: { color: '#526178', fontSize: 11 } },
    series: [{
      type: 'bar', barWidth: '46%',
      data: rows.map((r) => ({ value: r.score === null ? 0 : r.score, real: r.score,
        itemStyle: { color: r.score === null ? '#cbd5e1' : r.score >= 0 ? '#e04545' : '#12996b', borderRadius: 3 } })),
      label: { show: true, position: 'right', fontSize: 10, color: '#526178', formatter: (x) => x.data.real === null ? '--' : (x.data.real > 0 ? '+' : '') + x.data.real + ' 分' }
    }]
  }, true);
}
function gmDrawSectors(data) {
  const ch = ensureChart('globalSectorChart');
  const list = (data && Array.isArray(data.sectors)) ? data.sectors.filter((s) => s && s.name != null) : [];
  if (!list.length) { gmEmptyChart(ch, '板块传导打分待盘前采集'); return; }
  const rows = list.map((s) => ({
    name: String(s.name),
    score: gmClamp(gmNum(s.score) === null ? 0 : gmNum(s.score), -100, 100),
    intensity: gmClamp(gmNum(s.intensity) === null ? 0 : gmNum(s.intensity), 0, 100),
    basis: String(s.basis || '')
  }));
  ch.setOption({
    animation: false,
    grid: { left: 82, right: 50, top: 12, bottom: 24 },
    tooltip: { trigger: 'axis', axisPointer: { type: 'shadow' }, formatter: (p) => { const r = rows[p[0].dataIndex]; return esc(r.name) + '<br/>传导分 ' + (r.score > 0 ? '+' : '') + r.score + ' · 强度 ' + r.intensity + '/100' + (r.basis ? '<br/>依据：' + esc(r.basis) : ''); } },
    xAxis: { type: 'value', min: -100, max: 100, splitLine: { lineStyle: { color: '#eef2f7' } }, axisLabel: { color: '#94a3b8', fontSize: 10 } },
    yAxis: { type: 'category', data: rows.map((r) => r.name), axisLabel: { color: '#526178', fontSize: 11 } },
    series: [{
      type: 'bar', barWidth: '48%',
      data: rows.map((r) => ({ value: r.score, itemStyle: { color: r.score >= 0 ? '#e04545' : '#12996b', borderRadius: 3 } })),
      label: { show: true, position: 'right', fontSize: 10, color: '#526178', formatter: (x) => (x.value > 0 ? '+' : '') + x.value }
    }]
  }, true);
}
function renderGlobalMarket() {
  const data = S.globalMarket, live = S.globalUSLive;
  const byCode = {};
  ((data && Array.isArray(data.markets)) ? data.markets : []).forEach((m) => { if (m && m.code) byCode[m.code] = m; });
  if (live && live.length) {
    byCode.US = {
      code: 'US', name: '美股',
      indices: live.map((x) => ({ name: x.name, close: x.close, pct: x.pct })),
      summary: (byCode.US && byCode.US.summary) || '美股三大指数实时行情',
      note: '腾讯实时行情 · ' + (live[0].date || '')
    };
  }
  const order = ['US', 'JP', 'KR'];
  const meta = $('#globalMeta');
  if (meta) {
    const bits = [];
    if (data && data.date) bits.push('归档 ' + esc(data.date));
    if (data && data.asOf) bits.push('对应 ' + esc(String(data.asOf).slice(0, 24)));
    if (live && live.length) bits.push('美股实时已更新');
    meta.textContent = bits.join(' · ') || '每个交易日 08:35 自动生成';
  }

  const q = gmQuant(byCode);
  renderGlobalQuant(q);

  $('#globalTiles').innerHTML = order.map((code) => {
    const m = byCode[code];
    const label = code === 'US' ? '美股' : code === 'JP' ? '日股' : '韩股';
    if (!m) return '<div class="gm-tile"><div class="gm-tile-head"><span class="gm-tile-name">' + label + '</span></div><div class="gm-empty">暂无数据，等待盘前采集</div></div>';
    const idxs = Array.isArray(m.indices) ? m.indices : [];
    return '<div class="gm-tile"><div class="gm-tile-head"><span class="gm-tile-name">' + esc(m.name || label) + '</span>' +
      '<span class="gm-tile-date">' + esc(m.note ? String(m.note).slice(0, 22) : '') + '</span></div>' +
      (idxs.length ? idxs.map((ix) => {
        const p = gmPct(ix.pct);
        const close = (ix.close === null || ix.close === undefined || ix.close === '' || !isFinite(Number(ix.close))) ? '--' : fmt(ix.close, 2);
        return '<div class="gm-idx"><span class="gm-idx-name">' + esc(ix.name || '指数') + '</span>' +
          '<span class="gm-idx-val">' + esc(close) + '<b class="gm-idx-pct" style="color:' + p.color + '">' + esc(p.text) + '</b></span></div>';
      }).join('') : '<div class="gm-empty">当日休市或数据不可用</div>') +
      (m.summary ? '<div class="gm-tile-sum">' + esc(m.summary) + '</div>' : '') +
      (m.note ? '<div class="gm-tile-note">' + esc(m.note) + '</div>' : '') + '</div>';
  }).join('');

  // 对比图：所有有效涨跌幅，红涨绿跌
  const rows = [];
  order.forEach((code) => {
    const m = byCode[code];
    if (!m || !Array.isArray(m.indices)) return;
    m.indices.forEach((ix) => {
      if (ix && ix.pct !== null && ix.pct !== undefined && isFinite(Number(ix.pct))) {
        rows.push({ name: (code === 'US' ? '' : code === 'JP' ? '' : '') + (ix.name || '指数'), value: Number(ix.pct) });
      }
    });
  });
  const ch = ensureChart('globalCompareChart');
  if (!rows.length) {
    ch.setOption({ animation: false, title: { text: '外部盘数据待盘前采集', left: 'center', top: 'middle', textStyle: { color: '#94a3b8', fontSize: 12, fontWeight: 'normal' } }, xAxis: { show: false }, yAxis: { show: false }, series: [] }, true);
  } else {
    ch.setOption({
      animation: false,
      grid: { left: 76, right: 40, top: 12, bottom: 24 },
      tooltip: { trigger: 'axis', axisPointer: { type: 'shadow' }, formatter: (p) => p[0].name + '：' + (p[0].value > 0 ? '+' : '') + fmt(p[0].value, 2) + '%' },
      xAxis: { type: 'value', splitLine: { lineStyle: { color: '#eef2f7' } }, axisLabel: { color: '#94a3b8', fontSize: 10, formatter: '{value}%' } },
      yAxis: { type: 'category', data: rows.map((r) => r.name), axisLabel: { color: '#526178', fontSize: 11 } },
      series: [{
        type: 'bar', barWidth: '52%',
        data: rows.map((r) => ({ value: r.value, itemStyle: { color: r.value >= 0 ? '#e04545' : '#12996b', borderRadius: 3 } })),
        label: { show: true, position: 'right', fontSize: 10, color: '#526178', formatter: (x) => (x.value > 0 ? '+' : '') + fmt(x.value, 2) + '%' }
      }]
    }, true);
  }

  gmDrawGauge(q.risk);
  gmDrawStrength(q);
  gmDrawSectors(data);

  const hl = (data && Array.isArray(data.highlights)) ? data.highlights.filter(Boolean) : [];
  $('#globalHighlights').innerHTML = gmHighlightsHtml(data);
  const hlCount = $('#globalHlCount');
  if (hlCount) hlCount.textContent = hl.length ? '共 ' + hl.length + ' 条 · 强度为模型推断' : '';
  const sigs = (data && Array.isArray(data.signals)) ? data.signals.filter(Boolean) : [];
  $('#globalSignals').innerHTML = sigs.length
    ? sigs.map((s, i) => '<div class="gm-sig"><span class="gm-sig-n">' + (i + 1) + '</span><span class="gm-sig-t">' + gmHlNum(typeof s === 'string' ? s : (s.text || '')) + '</span></div>').join('')
    : '<div class="gm-empty">暂无量化验证信号，等待 08:35 盘前采集</div>';
  const ref = data && data.aShareRef ? data.aShareRef : '';
  $('#globalRef').innerHTML = ref ? '<b>A 股参考研判 · </b>' + esc(ref) : '每个交易日 08:35 自动检索美股、日股、韩股最近交易日收盘表现并生成盘前参考研判。';
  $('#globalQuantNote').textContent = (data && data.quantNote) || '量化口径：风险偏好分、合力涨跌、完备度、分化度由真实收盘涨跌幅加权计算（美股 50%、日韩各 25%，±5% 对应 ±100 分）；要点影响强度与板块传导为模型推断。';
  $('#globalDisclaimer').textContent = (data && data.disclaimer) || '外部盘数据来自公开检索与公开行情接口，可能存在延迟或口径差异，仅供盘前参考，不构成投资建议。';
  requestAnimationFrame(() => {
    ['globalCompareChart', 'globalGauge', 'globalStrengthChart', 'globalSectorChart'].forEach((id) => {
      const c = S.charts[id]; if (c) c.resize();
    });
  });
}
async function refreshGlobalMarketCore() {
  const reports = await dbSelect('ai_reports');
  const gm = reports.filter((x) => x.kind === 'global_market').sort((a, b) => String(b.report_date || '').localeCompare(String(a.report_date || '')))[0];
  S.globalMarket = gm ? parseGlobalReport(gm.content) : null;
  S.globalUSLive = await fetchGlobalUSLive().catch(() => null);
  renderGlobalMarket();
}
async function refreshGlobalMarket() {
  const btn = $('#globalRefreshBtn');
  btn.disabled = true; btn.textContent = '刷新中…';
  try { await refreshGlobalMarketCore(); toast('外部盘已刷新'); }
  catch (e) { toast('刷新失败：' + (e.message || '请稍后重试')); }
  finally { btn.disabled = false; btn.textContent = '刷新'; }
}

/* ---------------- 盘前 AI 情绪汇总（图表化） ---------------- */
function renderSummaryViz() {
  const d = sentimentVizData();
  const news = S.news || [];
  const up = d.overall > 20, down = d.overall < -20;
  const stance = up ? '偏利好' : down ? '偏利空' : '中性';
  const stanceCls = up ? 'up' : down ? 'down' : 'flat';
  const strong = news.filter((n) => IMPACT_W[n.impact_level] && IMPACT_W[n.impact_level] >= 1.5).length;
  const posCnt = news.filter((n) => num(n.sentiment_score, 0) > 20).length;
  const negCnt = news.filter((n) => num(n.sentiment_score, 0) < -20).length;
  const stocksAffected = Object.keys(news.reduce((m, n) => (m[n.code] = 1, m), {})).length;
  const scoreText = (d.overall > 0 ? '+' : '') + d.overall;
  $('#summaryHighlights').innerHTML = [
    ['综合情绪分', '<span class="' + stanceCls + '">' + esc(scoreText) + '</span>', stance + ' · 加权情绪'],
    ['情报总数', String(d.count), '涉及 ' + stocksAffected + ' 只自选股'],
    ['强影响情报', '<span class="up">' + strong + '</span>', '占比 ' + fmt(d.count ? strong / d.count * 100 : 0, 0) + '%'],
    ['偏利好 / 偏利空', '<span class="up">' + posCnt + '</span> / <span class="down">' + negCnt + '</span>', '按情绪分 ±20 划分'],
    ['最长影响', esc(longestDuration(news)), '预计持续时间上限']
  ].map((x) => '<div class="sum-metric"><div class="sum-metric-label">' + esc(x[0]) + '</div><div class="sum-metric-value">' + x[1] + '</div><div class="sum-metric-sub">' + esc(x[2]) + '</div></div>').join('');

  // TOP3：影响强度权重 × 情绪绝对值，突出最关键情报
  const top = news.slice().sort((a, b) => {
    const sa = impactWeight(a.impact_level) * Math.abs(num(a.sentiment_score, 0));
    const sb = impactWeight(b.impact_level) * Math.abs(num(b.sentiment_score, 0));
    return sb - sa;
  }).slice(0, 3);
  $('#summaryTop').innerHTML = top.length ? top.map((n, i) => {
    const v = num(n.sentiment_score, 0);
    const cls = v > 20 ? 'up' : v < -20 ? 'down' : 'flat';
    const lv = IMPACT_W[n.impact_level] ? n.impact_level : '弱';
    const badge = lv === '强' ? 'strong' : lv === '中' ? 'mid' : '';
    const dir = v > 20 ? '偏利好' : v < -20 ? '偏利空' : '中性';
    const rationale = String(n.rationale || '');
    return '<div class="sum-top-item ' + cls + '">' +
      '<div class="sum-top-head"><span class="sum-top-rank">' + (i + 1) + '</span>' +
      '<span class="sum-top-stock">' + esc(findRowName(n.code) || n.code) + '</span>' +
      '<span class="sum-top-badge ' + badge + '">' + esc(lv) + '影响</span></div>' +
      '<div class="sum-top-title">' + esc(n.title || '（无标题）') + '</div>' +
      (rationale ? '<div class="sum-top-why">' + esc(rationale.slice(0, 110)) + (rationale.length > 110 ? '…' : '') + '</div>' : '') +
      '<div class="sum-top-meta"><span>情绪 <b class="' + cls + '">' + esc(dir + ' ' + fmt(v, 0)) + '</b></span>' +
      '<span>预计 <b>' + esc(n.duration_days == null ? '—' : n.duration_days) + '</b> 日</span>' +
      '<span>' + esc((n.published_at || '').slice(0, 10) || '—') + '</span></div></div>';
  }).join('') : '<div class="empty">暂无情报，等待盘前采集</div>';

  const c1 = ensureChart('summaryGauge');
  c1.setOption({
    animation: false,
    series: [{
      type: 'gauge', min: -100, max: 100, startAngle: 210, endAngle: -30, radius: '92%', center: ['50%', '58%'],
      axisLine: { lineStyle: { width: 12, color: [[0.5, '#12996b'], [0.75, '#dbe2ea'], [1, '#e04545']] } },
      pointer: { width: 4, length: '60%', itemStyle: { color: '#334155' } },
      axisLabel: { distance: -18, fontSize: 9, color: '#94a3b8' },
      splitLine: { show: false }, axisTick: { show: false },
      detail: { fontSize: 22, offsetCenter: [0, '40%'], formatter: '{value}', color: up ? '#e04545' : down ? '#12996b' : '#475569' },
      title: { show: false }, data: [{ value: d.overall }]
    }]
  }, true);

  const levels = ['强', '中', '弱', '噪音'];
  const levelColors = { 强: '#7c3aed', 中: '#2563eb', 弱: '#94a3b8', 噪音: '#d7dee9' };
  const c2 = ensureChart('summaryImpact');
  c2.setOption({
    animation: false,
    tooltip: { trigger: 'item', formatter: '{b}影响：{c} 条 ({d}%)' },
    legend: { bottom: 0, textStyle: { color: '#64748b', fontSize: 10 } },
    series: [{
      type: 'pie', radius: ['36%', '60%'], center: ['50%', '42%'], avoidLabelOverlap: true,
      itemStyle: { borderColor: '#fff', borderWidth: 2 },
      label: { show: true, formatter: '{b}\n{c}', fontSize: 10, color: '#526178' },
      data: levels.filter((x) => d.impact[x]).map((x) => ({ name: x, value: d.impact[x], itemStyle: { color: levelColors[x] } }))
    }]
  }, true);

  const buckets = ['1日', '2-3日', '4-5日', '5日以上'];
  const c3 = ensureChart('summaryDuration');
  c3.setOption({
    animation: false,
    grid: { left: 40, right: 12, top: 18, bottom: 24 },
    tooltip: { trigger: 'axis' },
    xAxis: { type: 'category', data: buckets, axisLabel: { color: '#64748b', fontSize: 10 } },
    yAxis: { type: 'value', minInterval: 1, splitLine: { lineStyle: { color: '#eef2f7' } }, axisLabel: { color: '#94a3b8', fontSize: 10 } },
    series: [{ type: 'bar', barWidth: '48%', data: buckets.map((b) => d.duration[b] || 0), itemStyle: { color: '#2563eb', borderRadius: [4, 4, 0, 0] }, label: { show: true, position: 'top', fontSize: 10, color: '#526178' } }]
  }, true);
  requestAnimationFrame(() => { [c1, c2, c3].forEach((c) => c.resize()); });
  renderSummaryLifecycle();
}
function longestDuration(news) {
  let max = 0, label = '—';
  (news || []).forEach((n) => {
    const days = num(n.duration_days, 0);
    if (days > max) { max = days; label = days + ' 日'; }
  });
  return label;
}
function renderIntradaySentiment() {
  const pts = S.intradayPoints || [];
  const code = S.reviewCode;
  const ch = ensureChart('intradaySentimentChart');
  if (!pts.length) { ch.clear(); return; }
  const base = (code && S.quoteMap[code] && isFinite(S.quoteMap[code].f18) && S.quoteMap[code].f18 > 0) ? S.quoteMap[code].f18 : pts[0].price;
  const evByMinute = {};
  S.intradayEvents.forEach((e) => {
    evByMinute[e.hhmm] = (evByMinute[e.hhmm] || 0) + ((e.kind === 'breakout' || e.kind === 'gap') ? (num(e.pct) >= 0 ? 8 : -8)
      : e.kind === 'pullback' ? -8 : e.kind === 'volume' ? 4 : 0);
  });
  const labels = pts.map((p) => p.hhmm.slice(0, 2) + ':' + p.hhmm.slice(2));
  const data = pts.map((p, i) => {
    const priceScore = clamp(((p.price / base - 1) * 100) * 18, -100, 100);
    return [labels[i], clamp(Math.round(priceScore + (evByMinute[p.hhmm] || 0)), -100, 100)];
  });
  const last = data[data.length - 1][1];
  const color = last >= 0 ? '#e04545' : '#12996b';
  ch.setOption({
    animation: false,
    grid: { left: 52, right: 18, top: 16, bottom: 28 },
    tooltip: { trigger: 'axis', formatter: (p) => p[0].axisValue + '<br/>情绪分：' + p[0].value[1] },
    xAxis: { type: 'category', data: labels, boundaryGap: false, axisLabel: { color: '#64748b', fontSize: 10, interval: Math.max(0, Math.floor(labels.length / 8) - 1) } },
    yAxis: { type: 'value', min: -100, max: 100, splitLine: { lineStyle: { color: '#eef2f7' } }, axisLabel: { color: '#94a3b8' } },
    series: [{
      type: 'line', data, showSymbol: false, smooth: true,
      lineStyle: { color, width: 2 }, areaStyle: { color, opacity: 0.1 },
      markLine: { silent: true, symbol: 'none', data: [{ yAxis: 0, lineStyle: { color: '#cbd5e1', type: 'dashed' } }] }
    }]
  }, true);
}

/* ---------------- 单只自选股情绪看板 ---------------- */
function singleIntradayScore(points, events, code) {
  if (!points || !points.length) return null;
  const first = points[0], last = points[points.length - 1];
  const q = S.quoteMap[code];
  const base = q && isFinite(q.f18) && q.f18 > 0 ? q.f18 : first.price;
  const pct = base ? (last.price / base - 1) * 100 : 0;
  const prices = points.map((p) => p.price);
  const hi = Math.max.apply(null, prices), lo = Math.min.apply(null, prices);
  const pos = hi > lo ? (last.price - lo) / (hi - lo) : 0.5;
  const tail = points[Math.max(0, points.length - 31)];
  const trend = tail.price ? (last.price / tail.price - 1) * 100 : 0;
  let score = clamp(pct * 12, -45, 45) + (pos - 0.5) * 50 + clamp(trend * 10, -20, 20);
  (events || []).forEach((e) => {
    if (e.kind === 'breakout' || e.kind === 'gap') score += (num(e.pct) >= 0 ? 3 : -3);
    else if (e.kind === 'pullback') score -= 3;
    else if (e.kind === 'cross' || e.kind === 'threshold') score += (num(e.pct) >= 0 ? 2 : -2);
    else if (e.kind === 'volume') score += (pct >= 0 ? 1 : -1);
  });
  return clamp(Math.round(score), -100, 100);
}
function singleFactorData(code) {
  const d = S.sentData && S.sentData.code === code ? S.sentData : {};
  const news = S.news.filter((n) => n.code === code);
  let newsScore = null;
  if (news.length) {
    let s = 0, w = 0;
    news.forEach((n) => { const x = impactWeight(n.impact_level); s += num(n.sentiment_score) * x; w += x; });
    newsScore = w ? clamp(Math.round(s / w), -100, 100) : 0;
  }
  const pts = d.points || [], events = d.events || [];
  const intradayScore = singleIntradayScore(pts, events, code);
  const flow = (d.flow || []).slice(-5);
  let flowScore = null, flowNet = null;
  if (flow.length) {
    flowNet = flow.reduce((a, x) => a + num(x.main), 0);
    flowScore = clamp(Math.round(flowNet / 1e8 * 22), -70, 70);
  }
  const recs = S.lhbRecords.filter((r) => r.code === code);
  let seatScore = null, yzNet = null, recNet = null;
  if (recs.length) {
    recNet = recs.reduce((a, r) => a + num(r.net_amt), 0);
    const ids = {};
    recs.forEach((r) => { ids[String(r.trade_id)] = 1; });
    yzNet = S.lhbSeats.filter((s) => s.code === code && ids[String(s.trade_id)] && s.tag === '游资')
      .reduce((a, s) => a + num(s.net), 0);
    seatScore = clamp(Math.round((recNet * 0.4 + yzNet * 0.6) / 1e8 * 20), -70, 70);
  }
  const parts = [
    { key: 'news', label: '情报情绪', v: newsScore, w: 0.3 },
    { key: 'intraday', label: '盘中情绪', v: intradayScore, w: 0.35 },
    { key: 'flow', label: '资金情绪', v: flowScore, w: 0.2 },
    { key: 'seat', label: '席位情绪', v: seatScore, w: 0.15 }
  ].filter((x) => x.v !== null && isFinite(x.v));
  const tw = parts.reduce((a, x) => a + x.w, 0);
  const score = tw ? clamp(Math.round(parts.reduce((a, x) => a + x.v * x.w, 0) / tw), -100, 100) : null;
  return { news, parts, score, pts, events, flowNet, yzNet, recNet };
}
async function loadSingleIntraday(code, date) {
  if (date === bjDate() && marketStatus().trading) {
    try {
      const live = await fetchIntraday(code);
      if (live.points && live.points.length) {
        const prevClose = await prevCloseFor(code, date, live.points);
        return {
          points: live.points.map((p) => ({ ...p, code, trade_date: date, pct: prevClose ? +((p.price / prevClose - 1) * 100).toFixed(2) : null })),
          events: detectIntradayEvents(code, date, live.points, prevClose)
        };
      }
    } catch (e) { /* 回退到已入库分时 */ }
  }
  const [pts, evts] = await Promise.all([
    dbWhere('intraday_points', { code, trade_date: date }),
    dbWhere('intraday_events', { code, trade_date: date })
  ]);
  return {
    points: pts.sort((a, b) => a.hhmm < b.hhmm ? -1 : 1),
    events: evts.sort((a, b) => a.hhmm < b.hhmm ? -1 : 1)
  };
}
async function loadSingleSentiment() {
  const code = S.sentStock || $('#sentStockSelect').value;
  if (!code) { S.sentData = null; return; }
  const date = bjDate();
  const [intra, flow] = await Promise.all([
    loadSingleIntraday(code, date).catch(() => ({ points: [], events: [] })),
    (S.flowByCode[code] ? Promise.resolve(S.flowByCode[code]) : fetchFlow(code, 10).catch(() => []))
  ]);
  S.sentData = {
    code, date, points: intra.points, events: intra.events,
    flow: flow.map((x) => (typeof x === 'string' ? parseF(x) : x))
  };
}
function intradaySentSeries(points, events, code) {
  const q = S.quoteMap[code];
  const base = q && isFinite(q.f18) && q.f18 > 0 ? q.f18 : (points[0] ? points[0].price : 0);
  const evByMinute = {};
  (events || []).forEach((e) => {
    evByMinute[e.hhmm] = (evByMinute[e.hhmm] || 0) + ((e.kind === 'breakout' || e.kind === 'gap') ? (num(e.pct) >= 0 ? 8 : -8)
      : e.kind === 'pullback' ? -8 : e.kind === 'volume' ? 4 : 0);
  });
  const labels = points.map((p) => p.hhmm.slice(0, 2) + ':' + p.hhmm.slice(2));
  const data = points.map((p, i) => {
    const priceScore = base ? clamp(((p.price / base - 1) * 100) * 18, -100, 100) : 0;
    return [labels[i], clamp(Math.round(priceScore + (evByMinute[p.hhmm] || 0)), -100, 100)];
  });
  return { labels, data };
}
function renderSingleSentimentBoard() {
  if (!$('#sentStockBoard')) return;
  const code = S.sentStock || $('#sentStockSelect').value;
  if (!code) {
    $('#sentStockBoard').classList.add('hidden');
    $('#sentStockEmpty').classList.remove('hidden');
    return;
  }
  $('#sentStockBoard').classList.remove('hidden');
  $('#sentStockEmpty').classList.add('hidden');
  const f = singleFactorData(code);
  const name = findRowName(code) || code;
  $('#sentStockTitle').textContent = name + ' · 综合情绪';
  $('#sentStockMeta').textContent = code + ' · ' + (S.sentData && S.sentData.date ? S.sentData.date : bjDate());

  const score = f.score;
  const pos = score !== null && score > 20, neg = score !== null && score < -20;
  const label = score === null ? '数据不足' : score >= 25 ? '偏多' : score <= -25 ? '偏空' : '中性';
  const g = ensureChart('stockSentGauge');
  g.setOption({
    animation: false,
    series: [{
      type: 'gauge', min: -100, max: 100, startAngle: 210, endAngle: -30, radius: '88%', center: ['50%', '58%'],
      axisLine: { lineStyle: { width: 14, color: [[0.5, '#12996b'], [0.75, '#dbe2ea'], [1, '#e04545']] } },
      pointer: { width: 4, length: '60%', itemStyle: { color: '#334155' } },
      axisLabel: { distance: -20, fontSize: 9, color: '#94a3b8' },
      splitLine: { show: false }, axisTick: { show: false },
      detail: { fontSize: 26, offsetCenter: [0, '38%'], formatter: score === null ? '--' : String(score), color: pos ? '#e04545' : neg ? '#12996b' : '#475569' },
      title: { show: true, offsetCenter: [0, '68%'], fontSize: 12, color: '#526178' },
      data: [{ value: score === null ? 0 : score, name: label }]
    }]
  }, true);

  const desc = {
    news: f.news.length + ' 条相关情报',
    intraday: f.pts.length + ' 分时点 · ' + f.events.length + ' 节点',
    flow: f.flowNet === null ? '近5日资金缺失' : '近5日主力 ' + money(f.flowNet),
    seat: f.recNet === null ? '暂无龙虎榜' : '游资净额 ' + money(f.yzNet)
  };
  $('#stockFactorCards').innerHTML = f.parts.concat([
    { key: 'news', label: '情报情绪', v: null }, { key: 'intraday', label: '盘中情绪', v: null },
    { key: 'flow', label: '资金情绪', v: null }, { key: 'seat', label: '席位情绪', v: null }
  ].filter((x) => !f.parts.some((p) => p.key === x.key))).map((x) => {
    const order = { news: 0, intraday: 1, flow: 2, seat: 3 };
    const v = f.parts.find((p) => p.key === x.key);
    const val = v ? v.v : null;
    return '<div class="sent-factor"><div class="sent-factor-label">' + esc(x.label) + '</div>' +
      '<div class="sent-factor-value ' + (val === null ? 'flat' : sgn(val)) + '">' + (val === null ? '--' : (val > 0 ? '+' : '') + val) + '</div>' +
      '<div class="sent-factor-desc" title="' + esc(desc[x.key]) + '">' + esc(desc[x.key]) + '</div></div>';
  }).sort((a, b) => 0).join('');
  // 按固定顺序重排因子卡
  const cards = Array.from($('#stockFactorCards').children);
  cards.sort((a, b) => {
    const keys = ['情报情绪', '盘中情绪', '资金情绪', '席位情绪'];
    return keys.indexOf(a.querySelector('.sent-factor-label').textContent) - keys.indexOf(b.querySelector('.sent-factor-label').textContent);
  }).forEach((c) => $('#stockFactorCards').appendChild(c));

  const r = ensureChart('stockFactorRadar');
  if (f.parts.length) {
    r.setOption({
      animation: false,
      radar: {
        center: ['50%', '54%'], radius: '62%',
        indicator: f.parts.map((x) => ({ name: x.label, min: -100, max: 100 })),
        axisName: { color: '#64748b', fontSize: 10 },
        splitLine: { lineStyle: { color: '#e5e9f0' } }, splitArea: { areaStyle: { color: ['#fff', '#f8fafc'] } },
        axisLine: { lineStyle: { color: '#e5e9f0' } }
      },
      series: [{ type: 'radar', symbolSize: 4, data: [{ value: f.parts.map((x) => x.v), name: '情绪因子', lineStyle: { color: '#2563eb' }, itemStyle: { color: '#2563eb' }, areaStyle: { color: '#2563eb', opacity: 0.12 } }] }]
    }, true);
  } else r.clear();

  const t = ensureChart('stockNewsTimeline');
  const items = f.news.filter((n) => n.published_at).map((n) => ({
    date: String(n.published_at).slice(0, 10), score: num(n.sentiment_score),
    level: n.impact_level || '弱', title: n.title
  })).sort((a, b) => a.date < b.date ? -1 : 1);
  if (!items.length) t.clear();
  else {
    const dates = Array.from(new Set(items.map((x) => x.date))).sort();
    t.setOption({
      animation: false,
      grid: { left: 46, right: 16, top: 14, bottom: 28 },
      tooltip: { trigger: 'item', formatter: (p) => p.data[3] + '<br/>' + p.data[2] + '影响 · 情绪分 ' + p.data[1] },
      xAxis: { type: 'category', data: dates, axisLabel: { color: '#64748b', fontSize: 10 } },
      yAxis: { type: 'value', min: -100, max: 100, splitLine: { lineStyle: { color: '#eef2f7' } }, axisLabel: { color: '#94a3b8' } },
      series: [{
        type: 'scatter',
        data: items.map((x) => [x.date, x.score, impactWeight(x.level) * 9 + 7, x.title]),
        symbolSize: (v) => v[2], itemStyle: { color: (p) => p.data[1] >= 0 ? '#e04545' : '#12996b', opacity: 0.8 },
        markLine: { silent: true, symbol: 'none', data: [{ yAxis: 0, lineStyle: { color: '#cbd5e1', type: 'dashed' } }] }
      }]
    }, true);
  }

  const i = ensureChart('stockIntradaySent');
  if (!f.pts.length) i.clear();
  else {
    const s = intradaySentSeries(f.pts, f.events, code);
    const last = s.data[s.data.length - 1][1];
    const color = last >= 0 ? '#e04545' : '#12996b';
    i.setOption({
      animation: false,
      grid: { left: 46, right: 16, top: 14, bottom: 28 },
      tooltip: { trigger: 'axis', formatter: (p) => p[0].axisValue + '<br/>情绪分 ' + p[0].value[1] },
      xAxis: { type: 'category', data: s.labels, boundaryGap: false, axisLabel: { color: '#64748b', fontSize: 10, interval: Math.max(0, Math.floor(s.labels.length / 6) - 1) } },
      yAxis: { type: 'value', min: -100, max: 100, splitLine: { lineStyle: { color: '#eef2f7' } }, axisLabel: { color: '#94a3b8' } },
      series: [{ type: 'line', data: s.data, showSymbol: false, smooth: true, lineStyle: { color, width: 2 }, areaStyle: { color, opacity: 0.1 },
        markLine: { silent: true, symbol: 'none', data: [{ yAxis: 0, lineStyle: { color: '#cbd5e1', type: 'dashed' } }] } }]
    }, true);
  }

  const latest = f.news.slice().sort((a, b) => String(b.published_at || '').localeCompare(String(a.published_at || ''))).slice(0, 5);
  $('#stockNewsList').innerHTML = latest.length ? latest.map((n) => '<div class="sent-news-item">' +
    '<span class="muted small">' + esc(String(n.published_at || '').slice(0, 10)) + '</span>' +
    '<span class="lhb-tag ' + tagCls(n.impact_level) + '">' + esc(n.impact_level || '弱') + '</span>' +
    '<span class="n-title">' + esc(n.title) + '</span>' +
    '<span class="' + sgn(n.sentiment_score) + '">' + fmtPct(n.sentiment_score) + '</span>' +
    '<span class="muted small">' + esc(n.duration_days || 0) + '日</span></div>').join('')
    : '<div class="empty">该股票近期暂无相关情报</div>';
}

/* ---------------- 龙虎榜：营业部与游资 ---------------- */
const EM_DC = 'https://datacenter-web.eastmoney.com/api/data/v1/get';
// 市场惯称的游资席位关键词，非官方身份认定，可在备注中自行核实修正
const HOTMONEY_ALIASES = [
  { alias: '赵老哥', kws: ['银河证券绍兴', '银河证券杭州绍兴'] },
  { alias: '章盟主', kws: ['上海江苏路'] },
  { alias: '作手新一', kws: ['南京太平南路'] },
  { alias: '方新侠', kws: ['西安朱雀大街'] },
  { alias: '炒股养家', kws: ['华鑫证券上海宛平南路', '华鑫证券上海分公司'] },
  { alias: '宁波桑田路', kws: ['宁波桑田路'] },
  { alias: '上海溧阳路', kws: ['溧阳路'] },
  { alias: '小鳄鱼', kws: ['南京中央路'] },
  { alias: '佛山系', kws: ['佛山季华', '佛山分公司', '佛山南海'] },
  { alias: '成都系', kws: ['华西证券成都', '成都东大街'] },
  { alias: '拉萨天团', kws: ['拉萨东环路', '拉萨团结路', '拉萨北京中路'] },
  { alias: '杭州帮', kws: ['杭州环城西路', '杭州庆春路'] }
];
function seatClassify(name) {
  const s = String(name || '');
  if (/机构专用/.test(s)) return { tag: '机构', alias: '' };
  if (/沪股通|深股通/.test(s)) return { tag: '陆股通', alias: '' };
  if (/非营业场所|总部/.test(s)) return { tag: '总部', alias: '' };
  for (const h of HOTMONEY_ALIASES) if (h.kws.some((k) => s.includes(k))) return { tag: '游资', alias: h.alias };
  return { tag: '营业部', alias: '' };
}
function nnum(v) { const n = Number(v); return isFinite(n) ? n : null; }
function tagCls(tag) { return tag === '游资' ? 'yz' : tag === '机构' ? 'jg' : tag === '陆股通' ? 'hgt' : ''; }

async function dcReport(reportName, filter, opts = {}) {
  const q = new URLSearchParams({
    reportName, columns: opts.columns || 'ALL', filter,
    pageNumber: String(opts.page || 1), pageSize: String(opts.pageSize || 50),
    source: 'WEB', client: 'WEB'
  });
  if (opts.sortColumns) q.set('sortColumns', opts.sortColumns);
  if (opts.sortTypes) q.set('sortTypes', opts.sortTypes);
  const res = await jsonp(EM_DC + '?' + q.toString(), 'callback', 10000);
  if (!res || res.success === false) return [];
  return ((res.result || {}).data) || [];
}
const LHB_COLS = 'TRADE_DATE,SECURITY_CODE,SECURITY_NAME_ABBR,TRADE_ID,EXPLANATION,CLOSE_PRICE,CHANGE_RATE,BILLBOARD_NET_AMT,BILLBOARD_BUY_AMT,BILLBOARD_SELL_AMT,ACCUM_AMOUNT,DEAL_AMOUNT_RATIO,TURNOVERRATE,D1_CLOSE_ADJCHRATE,D2_CLOSE_ADJCHRATE,D5_CLOSE_ADJCHRATE,D10_CLOSE_ADJCHRATE';
const SEAT_COLS = 'TRADE_ID,TRADE_DATE,OPERATEDEPT_NAME,OPERATEDEPT_CODE,TRADE_DIRECTION,RANK,BUY_AMT_REAL,SELL_AMT_REAL,NET,STATISTICS_DAYS';
async function fetchLhbAppearances(code, size = 60) {
  return dcReport('RPT_DAILYBILLBOARD_DETAILS', '(SECURITY_CODE="' + code + '")', {
    columns: LHB_COLS, pageSize: Math.max(10, Math.min(100, size)),
    sortColumns: 'TRADE_DATE', sortTypes: '-1'
  });
}
async function fetchLhbSeats(tradeId) {
  return dcReport('RPT_OPERATEDEPT_TRADE', '(TRADE_ID=' + tradeId + ')', {
    columns: SEAT_COLS, pageSize: 50, sortColumns: 'TRADE_DIRECTION,RANK', sortTypes: '1,1'
  });
}
function lhbRecRow(r, code) {
  return {
    code, trade_date: String(r.TRADE_DATE || '').slice(0, 10), trade_id: Number(r.TRADE_ID),
    reason: r.EXPLANATION || null, close: nnum(r.CLOSE_PRICE), change_pct: nnum(r.CHANGE_RATE),
    buy_amt: nnum(r.BILLBOARD_BUY_AMT), sell_amt: nnum(r.BILLBOARD_SELL_AMT),
    net_amt: nnum(r.BILLBOARD_NET_AMT), turnover: nnum(r.ACCUM_AMOUNT),
    deal_ratio: nnum(r.DEAL_AMOUNT_RATIO), turnover_rate: nnum(r.TURNOVERRATE),
    d1_pct: nnum(r.D1_CLOSE_ADJCHRATE), d2_pct: nnum(r.D2_CLOSE_ADJCHRATE),
    d5_pct: nnum(r.D5_CLOSE_ADJCHRATE), d10_pct: nnum(r.D10_CLOSE_ADJCHRATE)
  };
}
function lhbSeatRows(arr, code, tradeId, date) {
  return arr.map((x) => {
    const dept = x.OPERATEDEPT_NAME || '';
    const c = seatClassify(dept);
    return {
      code, trade_date: date, trade_id: Number(tradeId),
      side: String(x.TRADE_DIRECTION) === '1' ? 'sell' : 'buy',
      rank: nnum(x.RANK), dept, dept_code: x.OPERATEDEPT_CODE || null,
      buy: nnum(x.BUY_AMT_REAL), sell: nnum(x.SELL_AMT_REAL), net: nnum(x.NET),
      stat_days: nnum(x.STATISTICS_DAYS), tag: c.tag, alias: c.alias || null
    };
  }).filter((x) => x.dept && Number.isFinite(x.rank));
}
async function loadLhbData() {
  const [recs, seats] = await Promise.all([dbSelect('lhb_records'), dbSelect('lhb_seats')]);
  S.lhbRecords = recs;
  S.lhbSeats = seats;
  if (S.lhbCode && !S.watchlist.some((w) => w.code === S.lhbCode)) S.lhbCode = null;
  if (!S.lhbCode && S.watchlist.length) S.lhbCode = S.watchlist[0].code;
  renderLhbView();
}
async function syncLhb(code, maxNew = 40) {
  if (!code) throw new Error('请先选择自选股');
  if (S.lhbSyncing) throw new Error('正在同步中，请稍候');
  S.lhbSyncing = true;
  try {
    const known = new Set(S.lhbRecords.filter((r) => r.code === code).map((r) => Number(r.trade_id)));
    const list = await fetchLhbAppearances(code, Math.min(100, Math.max(40, maxNew + 10)));
    if (!list.length) return { newRecs: 0, newSeats: 0, failed: 0, total: 0 };
    let newRecs = 0, newSeats = 0, failed = 0;
    for (const row of list) {
      if (newRecs >= maxNew) break;
      const tid = Number(row.TRADE_ID);
      if (!tid || known.has(tid) || !row.TRADE_DATE) continue;
      const rec = lhbRecRow(row, code);
      if (!rec.trade_id || !rec.trade_date) continue;
      let seatRows = [];
      try {
        const raw = await fetchLhbSeats(tid);
        seatRows = lhbSeatRows(raw, code, tid, rec.trade_date);
      } catch (e) { failed++; }
      await dbUpsert('lhb_records', [rec], 'owner_id,code,trade_date,trade_id');
      if (seatRows.length) await dbUpsert('lhb_seats', seatRows, 'owner_id,code,trade_date,trade_id,side,rank');
      newRecs++; newSeats += seatRows.length;
      await new Promise((res) => setTimeout(res, 260));
    }
    await loadLhbData();
    return { newRecs, newSeats, failed, total: list.length };
  } finally { S.lhbSyncing = false; }
}
function lhbVisibleRecords() {
  const code = S.lhbCode || $('#lhbStockSelect').value;
  let recs = S.lhbRecords.filter((r) => r.code === code)
    .sort((a, b) => String(b.trade_date).localeCompare(String(a.trade_date)));
  const limit = Number($('#lhbLimit') ? $('#lhbLimit').value : 20) || 0;
  if (limit > 0) recs = recs.slice(0, limit);
  return recs;
}
function lhbSeatsFor(recs) {
  const ids = new Set(recs.map((r) => String(r.trade_id)));
  const f = $('#lhbFilter') ? $('#lhbFilter').value : 'all';
  return S.lhbSeats.filter((s) => s.code === (S.lhbCode || $('#lhbStockSelect').value) &&
    ids.has(String(s.trade_id)) && (f === 'all' || s.tag === f));
}
function statCard(label, value, cls) {
  return '<div class="stat"><div class="stat-label">' + esc(label) + '</div><div class="stat-value ' + (cls || '') + '">' + value + '</div></div>';
}
function renderLhbStats(recs, seats) {
  if (!$('#lhbStats')) return;
  const net = recs.reduce((a, r) => a + num(r.net_amt), 0);
  const yz = seats.filter((s) => s.tag === '游资').reduce((a, s) => a + num(s.net), 0);
  const d1s = recs.map((r) => r.d1_pct).filter((x) => x !== null && x !== undefined && isFinite(Number(x)));
  const avg = d1s.length ? d1s.reduce((a, b) => a + Number(b), 0) / d1s.length : null;
  $('#lhbStats').innerHTML = [
    statCard('上榜次数', recs.length + ' 次'),
    statCard('龙虎榜净额合计', '<span class="' + sgn(net) + '">' + money(net) + '</span>'),
    statCard('游资席位净额', '<span class="' + sgn(yz) + '">' + money(yz) + '</span>'),
    statCard('上榜后首日均值', avg === null ? '--' : '<span class="' + sgn(avg) + '">' + fmtPct(avg) + '</span>')
  ].join('');
}
function drawLhbChart(recs, seats) {
  const ch = ensureChart('lhbChart');
  if (!recs.length) { ch.clear(); return; }
  const dates = Array.from(new Set(recs.map((r) => String(r.trade_date)))).sort();
  const groups = [
    { k: '游资', c: '#e04545' }, { k: '机构', c: '#2563eb' },
    { k: '陆股通', c: '#7c3aed' }, { k: '其他', c: '#94a3b8' }
  ];
  const by = {};
  dates.forEach((d) => { by[d] = { 游资: 0, 机构: 0, 陆股通: 0, 其他: 0 }; });
  seats.forEach((s) => {
    const d = String(s.trade_date);
    if (!by[d]) return;
    const k = groups.some((g) => g.k === s.tag) ? s.tag : '其他';
    by[d][k] += num(s.net);
  });
  ch.setOption({
    animation: false,
    grid: { left: 62, right: 16, top: 30, bottom: 48 },
    legend: { top: 0, textStyle: { color: '#526178', fontSize: 11 } },
    tooltip: { trigger: 'axis', axisPointer: { type: 'shadow' }, valueFormatter: (v) => money(v) },
    xAxis: { type: 'category', data: dates, axisLabel: { color: '#7b879b', fontSize: 10, rotate: dates.length > 8 ? 32 : 0 } },
    yAxis: { type: 'value', name: '净额(元)', nameTextStyle: { color: '#7b879b', fontSize: 10 }, axisLabel: { color: '#7b879b', formatter: (v) => money(v) }, splitLine: { lineStyle: { color: '#eef2f7' } } },
    series: groups.map((g) => ({
      name: g.k, type: 'bar', stack: 'net', barMaxWidth: 26,
      itemStyle: { color: g.c }, data: dates.map((d) => Math.round(by[d][g.k]))
    }))
  }, true);
  $('#lhbChartMeta').textContent = dates.length + ' 个上榜日 · ' + seats.length + ' 个席位';
}
function renderLhbRank(recs, seats) {
  const byId = {};
  recs.forEach((r) => { byId[String(r.trade_id)] = r; });
  const g = {};
  seats.forEach((s) => {
    const key = (s.alias ? s.alias + '｜' : '') + s.dept;
    if (!g[key]) g[key] = { key, dept: s.dept, alias: s.alias || '', tag: s.tag, net: 0, buy: 0, sell: 0, n: 0, days: {}, win: 0, total: 0 };
    const x = g[key];
    x.net += num(s.net); x.buy += num(s.buy); x.sell += num(s.sell);
    x.days[String(s.trade_date)] = 1; x.n++;
    const d1 = byId[String(s.trade_id)] ? byId[String(s.trade_id)].d1_pct : null;
    if (d1 !== null && d1 !== undefined && isFinite(Number(d1))) {
      x.total++;
      if (num(s.net) > 0 && Number(d1) > 0) x.win++;
    }
  });
  const rows = Object.values(g).sort((a, b) => b.net - a.net).slice(0, 12);
  if (!rows.length) { $('#lhbRankTable').innerHTML = '<tr><td class="empty">暂无席位数据</td></tr>'; return; }
  $('#lhbRankTable').innerHTML = '<thead><tr><th>营业部 / 游资</th><th>净额</th><th>次数</th><th>首日胜率</th></tr></thead><tbody>' +
    rows.map((x) => '<tr><td title="' + esc(x.dept) + '">' + (x.alias ? '<span class="lhb-tag ' + tagCls(x.tag) + '">' + esc(x.alias) + '</span> ' : '<span class="lhb-tag ' + tagCls(x.tag) + '">' + esc(x.tag) + '</span> ') + esc(x.dept.length > 18 ? x.dept.slice(0, 18) + '…' : x.dept) +
      '</td><td class="' + sgn(x.net) + '">' + money(x.net) + '</td><td>' + Object.keys(x.days).length + '</td><td>' + (x.total ? Math.round(x.win / x.total * 100) + '%' : '--') + '<span class="muted small"> (' + x.total + ')</span></td></tr>').join('') + '</tbody>';
}
function renderLhbList(recs) {
  const box = $('#lhbList');
  if (!box) return;
  if (!recs.length) { box.innerHTML = '<div class="empty">该股票暂无龙虎榜记录，点击「同步龙虎榜」获取</div>'; return; }
  box.innerHTML = recs.map((r) => {
    const tid = String(r.trade_id);
    const seats = lhbSeatsFor(recs).filter((s) => String(s.trade_id) === tid)
      .sort((a, b) => (a.side === b.side ? num(a.rank) - num(b.rank) : a.side === 'buy' ? -1 : 1));
    const open = !!S.lhbExpanded[tid];
    const after = (label, v) => '<span>' + label + ' <b class="' + (v === null || v === undefined ? '' : sgn(v)) + '">' + (v === null || v === undefined ? '--' : fmtPct(v)) + '</b></span>';
    const seatRows = seats.length ? seats.map((s) => '<tr>' +
      '<td class="' + (s.side === 'buy' ? 'lhb-side-buy' : 'lhb-side-sell') + '">' + (s.side === 'buy' ? '买' : '卖') + num(s.rank) + '</td>' +
      '<td class="dept">' + (s.alias ? '<span class="lhb-tag ' + tagCls(s.tag) + '">' + esc(s.alias) + '</span> ' : '<span class="lhb-tag ' + tagCls(s.tag) + '">' + esc(s.tag) + '</span> ') + esc(s.dept) + '</td>' +
      '<td class="' + sgn(s.buy) + '">' + (s.buy === null ? '--' : money(s.buy)) + '</td>' +
      '<td class="' + sgn(-num(s.sell)) + '">' + (s.sell === null ? '--' : money(s.sell)) + '</td>' +
      '<td class="' + sgn(s.net) + '"><b>' + money(s.net) + '</b></td>' +
      '<td><input class="mini" data-seat-id="' + esc(s.id) + '" value="' + esc(s.note || '') + '" placeholder="添加备注" /></td>' +
      '</tr>').join('') : '<tr><td colspan="6" class="muted">该筛选条件下无席位记录</td></tr>';
    return '<div class="lhb-item" data-tid="' + tid + '">' +
      '<div class="lhb-head" data-toggle="' + tid + '">' +
        '<span class="lhb-date">' + esc(r.trade_date) + '</span>' +
        '<span class="lhb-tag">' + esc(r.reason || '龙虎榜') + '</span>' +
        '<span class="lhb-why"><button class="lhb-stock-link" data-kline="' + esc(r.code) + '" data-kline-name="' + esc(findRowName(r.code) || '') + '" title="查看K线">' + esc(findRowName(r.code) || r.code) + ' ' + esc(r.code) + '</button> · 收盘 ' + esc(r.close === null ? '--' : fmt(r.close)) + '</span>' +
        '<span class="lhb-metrics" style="border:0;padding:0">' +
          '<span>涨跌 <b class="' + sgn(r.change_pct) + '">' + fmtPct(r.change_pct) + '</b></span>' +
          '<span>净额 <b class="' + sgn(r.net_amt) + '">' + money(r.net_amt) + '</b></span>' +
        '</span><span class="muted small">' + (open ? '收起 ▲' : '席位 ▼') + '</span>' +
      '</div>' +
      '<div class="lhb-metrics">' +
        '<span>买入额 <b>' + money(r.buy_amt) + '</b></span><span>卖出额 <b>' + money(r.sell_amt) + '</b></span>' +
        '<span>成交额 <b>' + money(r.turnover) + '</b></span><span>换手 <b>' + fmt(r.turnover_rate) + '%</b></span>' +
        after('上榜后1日', r.d1_pct) + after('2日', r.d2_pct) + after('5日', r.d5_pct) + after('10日', r.d10_pct) +
      '</div>' +
      '<div class="lhb-seat-wrap' + (open ? '' : ' hidden') + '"><table class="lhb-seats"><thead><tr><th>席位</th><th>营业部 / 标签</th><th>买入</th><th>卖出</th><th>净额</th><th>我的备注</th></tr></thead><tbody>' + seatRows + '</tbody></table></div>' +
      '</div>';
  }).join('');
}
function renderLhbView() {
  if (!$('#lhbStockSelect')) return;
  if (!$('#lhbStockSelect').value && S.lhbCode) $('#lhbStockSelect').value = S.lhbCode;
  const recs = lhbVisibleRecords();
  const seats = lhbSeatsFor(recs);
  renderLhbStats(recs, seats);
  drawLhbChart(recs, seats);
  renderLhbRank(recs, seats);
  renderLhbList(recs);
}
function exportLhbCsv() {
  const recs = lhbVisibleRecords();
  if (!recs.length) { toast('暂无可导出的龙虎榜数据'); return; }
  const byId = {};
  recs.forEach((r) => { byId[String(r.trade_id)] = r; });
  const seats = S.lhbSeats.filter((s) => s.code === (S.lhbCode || $('#lhbStockSelect').value) && byId[String(s.trade_id)]);
  const head = ['日期', '代码', '名称', '上榜原因', '涨跌%', '榜单净额', '方向', '排名', '营业部', '标签', '别名', '买入', '卖出', '净额', '备注'];
  const name = findRowName(S.lhbCode) || S.lhbCode;
  const lines = seats.map((s) => {
    const r = byId[String(s.trade_id)];
    return [r.trade_date, s.code, name, r.reason || '', r.change_pct, r.net_amt, s.side === 'buy' ? '买入' : '卖出', s.rank, s.dept, s.tag, s.alias || '', s.buy, s.sell, s.net, s.note || '']
      .map((v) => '"' + String(v === null || v === undefined ? '' : v).replace(/"/g, '""') + '"').join(',');
  });
  const blob = new Blob(['\ufeff' + head.join(',') + '\n' + lines.join('\n')], { type: 'text/csv;charset=utf-8' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = '龙虎榜席位_' + (S.lhbCode || 'stock') + '_' + bjDate() + '.csv';
  a.click();
  URL.revokeObjectURL(a.href);
}

/* ---------------- 板块与成分股 ----------------
   数据源：本地快照（板块清单 + 成分股映射，腾讯自选股口径）+ 腾讯 qt.gtimg.cn 实时行情。
   东方财富 clist / 腾讯 proxy.finance 板块接口在当前网络下分别被拦截 / 无 CORS，故不再实时请求。 */
const DAILY_LHB_COLS = 'TRADE_DATE,SECURITY_CODE,SECURITY_NAME_ABBR,TRADE_ID,EXPLANATION,CLOSE_PRICE,CHANGE_RATE,BILLBOARD_NET_AMT,BILLBOARD_BUY_AMT,BILLBOARD_SELL_AMT,ACCUM_AMOUNT,DEAL_AMOUNT_RATIO,TURNOVERRATE';

function cellNum(v) { const n = Number(v); return isFinite(n) && v !== '' && v !== '-' ? n : null; }

let _sectorSnap = null, _consSnap = null;
async function loadSectorSnapshots() {
  const jobs = [
    S._sectorSnapPromise || (S._sectorSnapPromise = fetch('sectors_snapshot.json', { cache: 'no-store' }).then((r) => r.json()).catch(() => null)),
    S._consSnapPromise || (S._consSnapPromise = fetch('constituents_snapshot.json', { cache: 'no-store' }).then((r) => r.json()).catch(() => null))
  ];
  const [sec, cons] = await Promise.all(jobs);
  if (sec && Array.isArray(sec.sectors)) _sectorSnap = sec;
  if (cons && cons.data) _consSnap = cons;
  return !!_sectorSnap;
}

/* 腾讯板块行情：qt.gtimg.cn/q=pt01801125 返回 v_pt01801125="..."（GBK），script 标签可跨域加载 */
function parseTcSector(v) {
  const a = String(v || '').split('~');
  if (a.length < 40) return null;
  return { pct: cellNum(a[32]), turnover: cellNum(a[38]), amount: cellNum(a[37]) * 10000 };
}
async function fetchSectorQuotes(codes) {
  const out = {};
  for (let i = 0; i < codes.length; i += 60) {
    const grp = codes.slice(i, i + 60);
    try {
      await loadScript('https://qt.gtimg.cn/q=' + grp.join(','), 'gb18030');
      grp.forEach((c) => { const q = parseTcSector(window['v_' + c]); if (q) out[c] = q; });
    } catch (e) { /* 单批失败不影响其它批次 */ }
  }
  return out;
}

async function fetchSectors() {
  const ok = await loadSectorSnapshots();
  if (!ok) throw new Error('板块快照未加载');
  const typeMap = { '1': 'hy', '2': 'hy2', '3': 'gn', '4': 'dy' };
  const type = ($('#sectorType') || {}).value || '2';
  const want = typeMap[type] || 'hy2';
  const rows = _sectorSnap.sectors.filter((x) => want === 'all' || x.type === want);
  const quotes = await fetchSectorQuotes(rows.map((x) => x.code));
  return rows.map((x) => {
    const q = quotes[x.code] || {};
    return {
      code: x.code, name: x.name, type: x.type, typeName: x.typeName,
      pct: q.pct !== undefined ? q.pct : null, main: null,
      up: null, down: null, lead: x.lzg || '', leadCode: x.lzgCode || '', leadPct: null,
      turnover: q.turnover !== undefined ? q.turnover : null
    };
  }).filter((x) => x.code && x.name);
}

async function fetchSectorStocks(code) {
  const ok = await loadSectorSnapshots();
  if (!ok) throw new Error('板块快照未加载');
  const src = (_consSnap && _consSnap.data && _consSnap.data[code]) || [];
  if (!src.length) return [];
  const rows = src.map((x) => {
    const c = String(x[0] || '').replace(/^(sh|sz|bj)/, '');
    return { code: c, tc: x[0], name: x[1], price: null, pct: null, change: null, volume: null, amount: null, turnover: null, main: null };
  });
  // 用腾讯批量行情补全现价/涨跌幅/换手/成交额（分批，每批 60 只）
  for (let i = 0; i < rows.length; i += 60) {
    const grp = rows.slice(i, i + 60);
    try {
      await loadScript('https://qt.gtimg.cn/q=' + grp.map((x) => x.tc).join(','), 'gb18030');
      grp.forEach((x) => {
        const q = fromTencentQuote(window['v_' + x.tc]);
        if (q) {
          x.price = q.f2; x.pct = q.f3; x.change = q.f4;
          x.volume = q.f5; x.amount = q.f6; x.turnover = q.f8;
        }
      });
    } catch (e) { /* 个别批次失败保留代码+名称 */ }
  }
  return rows;
}

async function loadSectors() {
  if (!$('#sectorList')) return;
  try {
    const rows = await fetchSectors();
    S.sectors = rows;
    S.sectorLoaded = true;
    renderSectorList();
    const gen = (_sectorSnap && _sectorSnap.generated) || '';
    hint('#sectorHint', '已加载 ' + rows.length + ' 个板块 · 行情实时，成分表快照 ' + gen, true);
  } catch (e) {
    hint('#sectorHint', '板块加载失败：' + (e.message || '快照未加载'), false);
  }
}

function renderSectorList() {
  const box = $('#sectorList');
  if (!box) return;
  const kw = ($('#sectorSearch') ? $('#sectorSearch').value : '').trim().toLowerCase();
  const sort = ($('#sectorSort') || {}).value || 'f3';
  let rows = S.sectors.filter((x) => !kw || (x.name + x.code + x.lead).toLowerCase().includes(kw));
  const key = sort === 'f8' ? 'turnover' : sort === 'name' ? 'name' : 'pct';
  rows = rows.slice().sort((a, b) => {
    if (key === 'name') return String(a.name).localeCompare(String(b.name), 'zh-CN');
    const av = a[key] === null || a[key] === undefined ? -Infinity : num(a[key]);
    const bv = b[key] === null || b[key] === undefined ? -Infinity : num(b[key]);
    return bv - av;
  });
  if (!rows.length) {
    box.innerHTML = '<div class="empty">' + (S.sectors.length ? '无匹配板块' : '暂无板块数据') + '</div>';
    $('#sectorListMeta').textContent = '板块列表';
    return;
  }
  const maxAbs = Math.max(1, ...rows.map((x) => Math.abs(num(x.pct))));
  box.innerHTML = rows.map((x) => {
    const pct = x.pct, cls = sgn(pct), w = Math.round(Math.abs(num(pct)) / maxAbs * 100);
    return '<div class="sector-tile' + (S.sectorCode === x.code ? ' active' : '') + '" data-sector="' + esc(x.code) + '">' +
      '<div class="st-head"><span class="st-name" title="' + esc(x.name) + '">' + esc(x.name) + '</span>' +
      '<span class="st-pct ' + cls + '">' + fmtPct(pct) + '</span></div>' +
      '<div class="st-meta"><span>换手 <b>' + (x.turnover === null || x.turnover === undefined ? '--' : fmt(x.turnover) + '%') + '</b></span>' +
      '<span class="st-lead">' + (x.lead ? '领涨 ' + esc(x.lead) : '') + '</span></div>' +
      '<div class="sector-bar"><i style="width:' + w + '%;background:' + (pct >= 0 ? 'var(--up)' : 'var(--down)') + '"></i></div>' +
      '</div>';
  }).join('');
  $('#sectorListMeta').textContent = '板块列表 · 显示 ' + rows.length + '/' + S.sectors.length;
}

async function openSector(code) {
  S.sectorCode = code;
  renderSectorList();
  const sec = S.sectors.find((x) => x.code === code);
  $('#sectorStockTitle').textContent = (sec ? sec.name : code) + ' · 成分股';
  $('#sectorStockMeta').textContent = '加载中…';
  $('#sectorStockTable').innerHTML = '<tbody><tr><td class="empty">正在加载成分股…</td></tr></tbody>';
  try {
    const rows = await fetchSectorStocks(code);
    S.sectorStocks = rows;
    S.sectorExpanded = {};
    renderSectorStocks();
  } catch (e) {
    $('#sectorStockMeta').textContent = '';
    $('#sectorStockTable').innerHTML = '<tbody><tr><td class="empty">成分股加载失败：' + esc(e.message || '接口暂不可用') + '</td></tr></tbody>';
  }
}

function renderSectorStocks() {
  const table = $('#sectorStockTable');
  if (!table) return;
  const kw = ($('#sectorSearch') ? $('#sectorSearch').value : '').trim().toLowerCase();
  let rows = S.sectorStocks.filter((x) => !kw || (x.name + x.code).toLowerCase().includes(kw) || (S.sectors.find((s) => s.code === S.sectorCode) || {}).name?.toLowerCase().includes(kw));
  $('#sectorStockMeta').textContent = rows.length + ' 只 · 行情来自腾讯公开接口';
  const head = '<thead><tr><th>股票</th><th>代码</th><th>现价</th><th>涨跌幅</th><th>换手</th><th>成交额</th><th>操作</th></tr></thead>';
  const body = rows.length ? rows.map((x) => {
    const inWatch = S.watchlist.some((w) => w.code === x.code);
    return '<tr><td class="link" data-sector-stock="' + esc(x.code) + '">' + esc(x.name) + '</td><td class="sector-code">' + esc(x.code) + '</td>' +
      '<td class="' + sgn(x.pct) + '">' + fmt(x.price) + '</td><td class="' + sgn(x.pct) + '">' + fmtPct(x.pct) + '</td>' +
      '<td>' + (x.turnover === null || x.turnover === undefined ? '--' : fmt(x.turnover) + '%') + '</td><td>' + (x.amount === null || x.amount === undefined ? '--' : money(x.amount)) + '</td>' +
      '<td class="sector-stock-actions"><button class="row-btn" data-sector-chart="' + esc(x.code) + '">看K线</button>' +
      '<button class="row-btn" data-sector-add="' + esc(x.code) + '" data-name="' + esc(x.name) + '"' + (inWatch ? ' disabled title="已在自选股"' : '') + '>' + (inWatch ? '已加' : '加自选') + '</button></td></tr>';
  }).join('') : '<tr><td colspan="7" class="empty">' + (S.sectorCode ? '无匹配成分股' : '请先选择左侧板块') + '</td></tr>';
  table.innerHTML = head + '<tbody>' + body + '</tbody>';
}

/* ---------------- 个股精选（总览 · 六条件量化筛选） ----------------
   条件：当日涨幅前 2 热门板块成分股；排除 688 科创板；涨幅 3%-7%；
        成交量 > 5 日均量 1.5 倍；MA20 向上且股价在 MA20 上方；排除 ST/*ST；北向近 5 日增持。
   北向口径（重要）：自 2024-08-19 起沪深交易所调整陆股通信息披露，个股北向持股明细
   不再按日发布（公开日频序列停更于 2024-08-16，现仅按季度披露持股快照），
   因此「近 5 日北向增持」没有可核验的公开日频数据。本栏不编造该数据，
   而是用「真实季度北向持股快照 + 近 5 日主力资金净流入 / 量价配合」作透明代理，
   并在每只个股的筛选理由中逐项标注来源与口径，可由右上角下拉切换判定方式。 */
const PICK_NORTH_NOTE = '自 2024-08-19 起沪深交易所调整陆股通信息披露，个股北向持股明细不再按日发布（公开日频序列停更于 2024-08-16，现仅按季度披露持股快照），因此「近 5 日北向增持」没有可核验的公开日频数据。本栏以「真实季度北向持股快照（确认陆股通标的）」＋「近 5 日主力资金净流入（接口可得时）／日线量价配合」作为透明代理，并在下方每只个股的理由中标注来源。季度持股规模过小（市值低于 1000 万元且占比低于 0.05%）的标的不视为增持信号；代理指标不等于真实北向增持，可在右上角切换为「仅陆股通标的」或「忽略该条件」。';
const PICK_MODE_LABEL = { proxy: '代理判定', hold: '仅陆股通标的', off: '忽略该条件' };

function pickMode() { return ($('#pickNorthMode') || {}).value || 'proxy'; }

/* 取全量板块的实时行情，按当日涨幅降序，同名板块去重后返回前 n 个热门板块 */
async function fetchHotSectors(n = 2) {
  const ok = await loadSectorSnapshots();
  if (!ok || !_sectorSnap) throw new Error('板块快照未加载');
  const all = (_sectorSnap.sectors || []).filter((x) => x && x.code && x.name);
  if (!all.length) throw new Error('板块清单为空');
  const groups = [];
  for (let i = 0; i < all.length; i += 60) groups.push(all.slice(i, i + 60));
  const quotes = {};
  for (let i = 0; i < groups.length; i += 4) {
    await Promise.all(groups.slice(i, i + 4).map(async (grp) => {
      try {
        await loadScript('https://qt.gtimg.cn/q=' + grp.map((x) => x.code).join(','), 'gb18030', 12000);
        grp.forEach((x) => {
          const q = parseTcSector(window['v_' + x.code]);
          if (q && q.pct !== null && isFinite(q.pct)) quotes[x.code] = q;
        });
      } catch (e) { /* 单批失败不影响其它批次 */ }
    }));
  }
  const rows = all.map((x) => ({ code: x.code, name: x.name, type: x.typeName || x.type || '', pct: quotes[x.code] ? quotes[x.code].pct : null }))
    .filter((x) => x.pct !== null);
  rows.sort((a, b) => b.pct - a.pct);
  const seen = new Set(), hot = [];
  for (const r of rows) {
    if (seen.has(r.name)) continue;
    seen.add(r.name); hot.push(r);
    if (hot.length >= n) break;
  }
  if (!hot.length) throw new Error('板块实时行情暂不可用');
  return hot;
}

/* 合并前 2 板块成分股并按板块打标，一只股票可同时属于两个板块 */
function pickUniverse(hot) {
  const map = new Map();
  hot.forEach((sec) => {
    const src = (_consSnap && _consSnap.data && _consSnap.data[sec.code]) || [];
    src.forEach((x) => {
      const tc = String((x && x[0]) || '');
      const code = tc.replace(/^(sh|sz|bj)/, '');
      const name = String((x && x[1]) || '');
      if (!/^\d{6}$/.test(code)) return;
      if (!map.has(code)) map.set(code, { code, tc, name, sectors: [] });
      const row = map.get(code);
      if (!row.sectors.includes(sec.name)) row.sectors.push(sec.name);
      if (!row.name && name) row.name = name;
    });
  });
  return Array.from(map.values());
}

/* 腾讯批量行情补全现价 / 涨跌幅 / 成交量，保留原始 tc 前缀（含北交所 bj） */
async function fetchPickQuotes(rows) {
  for (let i = 0; i < rows.length; i += 60) {
    const grp = rows.slice(i, i + 60);
    try {
      await loadScript('https://qt.gtimg.cn/q=' + grp.map((x) => x.tc).join(','), 'gb18030', 12000);
      grp.forEach((x) => {
        const q = fromTencentQuote(window['v_' + x.tc]);
        if (q) { x.price = q.f2; x.pct = q.f3; x.volume = q.f5; x.amount = q.f6; x.turnover = q.f8; }
      });
    } catch (e) { /* 保留代码与名称，后续按「无行情」过滤 */ }
  }
  return rows;
}

/* 日线指标：5 日均量、当日量比、MA20 及其斜率、近 5 日量价代理 */
async function pickMetrics(code, limit = 40) {
  const raw = await fetchKline(code, limit);
  const arr = (raw || []).map(asK).filter((x) => x && isFinite(num(x.close)) && num(x.close) > 0);
  if (arr.length < 21) return null;
  const today = bjDate();
  const hasToday = String(arr[arr.length - 1].date) === today;
  const hist = hasToday ? arr.slice(0, -1) : arr.slice();
  const v5 = hist.slice(-5);
  if (v5.length < 5) return null;
  const vol5 = v5.reduce((s, x) => s + num(x.volume), 0) / 5;
  const todayVol = hasToday ? num(arr[arr.length - 1].volume) : null;
  const c20 = arr.slice(-20).map((x) => num(x.close));
  const c21 = arr.slice(-21, -1).map((x) => num(x.close));
  const ma20 = c20.reduce((s, v) => s + v, 0) / 20;
  const ma20Prev = c21.reduce((s, v) => s + v, 0) / 20;
  const slopePct = ma20Prev > 0 ? (ma20 / ma20Prev - 1) * 100 : 0;
  const w = arr.slice(-6);
  const ret5 = w.length >= 6 && num(w[0].close) > 0 ? (num(w[w.length - 1].close) / num(w[0].close) - 1) * 100 : null;
  const upDays = w.slice(1).filter((x, i) => num(x.close) > num(w[i].close)).length;
  const vNow = arr.slice(-5).reduce((s, x) => s + num(x.volume), 0) / 5;
  const vPrevArr = arr.slice(-10, -5);
  const vPrev = vPrevArr.length === 5 ? vPrevArr.reduce((s, x) => s + num(x.volume), 0) / 5 : 0;
  const volTrend = vPrev > 0 ? vNow / vPrev : null;
  return { ma20, ma20Prev, slopePct, vol5, todayVol, hasToday, ret5, upDays, volTrend };
}

/* 真实北向数据：季度个股持股快照（RPT_MUTUAL_HOLDSTOCKNORTH_STA），一次批量查多个代码 */
async function fetchNorthHoldings(codes) {
  const out = {};
  if (!codes.length) return out;
  for (let i = 0; i < codes.length; i += 40) {
    const grp = codes.slice(i, i + 40);
    const filter = '(SECURITY_CODE in (' + grp.map((c) => '"' + c + '"').join(',') + '))';
    try {
      const rows = await dcReport('RPT_MUTUAL_HOLDSTOCKNORTH_STA', filter, {
        columns: 'SECURITY_CODE,SECURITY_NAME,TRADE_DATE,HOLD_SHARES,HOLD_SHARES_RATIO,HOLD_MARKET_CAP',
        pageSize: 60, sortColumns: 'TRADE_DATE', sortTypes: '-1'
      });
      (rows || []).forEach((r) => {
        const c = String(r.SECURITY_CODE || '');
        if (!c || out[c]) return;
        out[c] = { date: String(r.TRADE_DATE || '').slice(0, 10), shares: nnum(r.HOLD_SHARES), ratio: nnum(r.HOLD_SHARES_RATIO), cap: nnum(r.HOLD_MARKET_CAP) };
      });
    } catch (e) { /* 单批失败按「无快照」处理，不编造 */ }
  }
  return out;
}

/* 近 5 日主力资金净流入：仅当东财资金流日线可用时作为增量资金代理 */
async function pickFlowProxy(code) {
  try {
    const kl = await fetchFlow(code, 12);
    const rows = (kl || []).map(asF).filter((x) => x && isFinite(num(x.main)) && String(x.date || '').length >= 8);
    const last5 = rows.slice(-5);
    if (last5.length < 3) return null;
    return { sum: last5.reduce((s, x) => s + num(x.main), 0), days: last5.length };
  } catch (e) { return null; }
}

/* 北向条件判定：透明区分「真实季度快照」「主力资金代理」「量价代理」「忽略」 */
function pickNorthSignal(x, mode, north, flowAvail) {
  const hold = north[x.code] || null;
  const m = x.metrics || {};
  if (mode === 'off') return { pass: true, kind: 'ignored', hold: null, proxy: false,
    text: '已按设置忽略该条件，仅执行其余五项筛选' };
  if (mode === 'hold') return { pass: !!hold, kind: hold ? 'hold' : 'nohold', hold, proxy: false,
    text: hold ? '属于陆股通标的 · 季度持股快照 ' + hold.date + '，持股 ' + fmt(num(hold.shares), 0) + ' 股 / 占比 ' + fmt(hold.ratio) + '%' : '未查到陆股通季度持股快照' };
  if (!hold) return { pass: false, kind: 'nohold', hold: null, proxy: true,
    text: '未查到陆股通季度持股快照，代理条件不成立' };
  // 季度持仓规模过小（近似为零）时，不能当作「有资金增持」的标的
  const cap = hold.cap !== null && hold.cap !== undefined ? num(hold.cap) : null;
  if (cap !== null && cap < 1e7 && num(hold.ratio) < 0.05) {
    return { pass: false, kind: 'tiny', hold, proxy: true,
      text: '季度北向持股仅 ' + fmt(num(hold.shares), 0) + ' 股 / ' + money(cap) + '元，占比 ' + fmt(hold.ratio, 2) + '%，规模过小，不构成有意义的增持信号' };
  }
  let src, pass;
  if (flowAvail && x.flowSum !== null && x.flowSum !== undefined) {
    pass = num(x.flowSum) > 0;
    src = '近 5 日主力资金净流入 ' + money(x.flowSum) + '元（东财资金流日线 · 增量资金代理，非北向持股）';
  } else {
    const ret5 = m.ret5 !== null && m.ret5 !== undefined && isFinite(m.ret5) ? m.ret5 : null;
    const upDays = num(m.upDays);
    const vt = m.volTrend !== null && m.volTrend !== undefined && isFinite(m.volTrend) ? m.volTrend : null;
    pass = ret5 !== null && ret5 > 0 && (upDays >= 3 || (vt !== null && vt >= 1));
    src = '近 5 日累计 ' + fmtPct(ret5) + ' · 上涨 ' + upDays + '/5 日 · 量能比 ' + (vt === null ? '--' : fmt(vt, 2) + '×') + '（腾讯日线量价代理；东财资金流接口当前不可用）';
  }
  return { pass, kind: 'proxy', hold, proxy: true,
    text: '陆股通标的 · 季度快照 ' + hold.date + '，持股 ' + fmt(num(hold.shares), 0) + ' 股 / 占比 ' + fmt(hold.ratio) + '%；' + src };
}

/* 综合评分：量比、涨幅落点、均线斜率、相对 MA20 强度、近 5 日动量、资金代理、北向占比 */
function pickScore(x, north) {
  const m = x.metrics || {};
  const vr = Math.min(4, Math.max(1.5, num(x.volRatio, 1.5)));
  const slope = Math.max(0, Math.min(3, num(m.slopePct)));
  const above = Math.max(0, Math.min(12, (num(x.price) / Math.max(0.01, num(m.ma20)) - 1) * 100 * 2));
  const ret5 = m.ret5 !== null && m.ret5 !== undefined && isFinite(m.ret5) ? m.ret5 : 0;
  const flow = x.flowSum !== null && x.flowSum !== undefined ? num(x.flowSum) / 1e8 : 0;
  const hold = north[x.code];
  return vr * 10
    + (20 - Math.abs(num(x.pct) - 5) * 3)
    + Math.min(18, slope * 12)
    + above
    + Math.max(-5, Math.min(12, ret5 * 1.5))
    + Math.max(-5, Math.min(12, flow * 3))
    + Math.min(6, num(hold && hold.ratio));
}

/* 逐条筛选理由，北向一条明确标注代理口径 */
function pickReasons(x, sig) {
  const m = x.metrics || {};
  const abovePct = (num(x.price) / Math.max(0.01, num(m.ma20)) - 1) * 100;
  return [
    { label: '板块', text: '来自当日热门板块 ' + x.sectors.join(' / ') },
    { label: '非科创', text: '代码 ' + x.code + '，非 688 开头的科创板股票' },
    { label: '涨幅', text: '当日 ' + fmtPct(x.pct) + '，落在 3%–7% 区间，未追涨停' },
    { label: '量能', text: '当日成交 ' + fmt(x.todayVolUsed, 0) + ' 手，为 5 日均量 ' + fmt(m.vol5, 0) + ' 手的 ' + fmt(x.volRatio, 2) + ' 倍（> 1.5×，腾讯前复权日线）' },
    { label: '均线', text: 'MA20 ' + fmt(m.ma20) + ' 元，较前一日 ' + (num(m.slopePct) >= 0 ? '+' : '') + fmt(m.slopePct, 2) + '% 向上；现价 ' + fmt(x.price) + ' 元高于 MA20 ' + fmt(abovePct, 2) + '%' },
    { label: '风险', text: '名称「' + x.name + '」不含 ST / *ST，非退市整理标的' },
    { label: '北向', text: sig.text, proxy: sig.proxy }
  ];
}

/* 主编排：热门板块 → 成分股 → 实时行情 → 日线指标 → 北向判定 → 评分取前 3 */
async function runStockPicks() {
  if (S.pickBusy || !$('#picksList')) return S.picks;
  S.pickBusy = true;
  S.pickErr = '';
  const btn = $('#picksRefreshBtn'), badge = $('#picksBadge');
  if (btn) { btn.disabled = true; btn.textContent = '筛选中…'; }
  if (badge) { badge.className = 'pk-badge'; badge.textContent = '筛选中…'; }
  $('#picksList').innerHTML = '<div class="pk-loading">正在扫描当日热门板块与成分股，逐层校验量能、均线与资金口径…</div>';
  try {
    const mode = pickMode();
    const hot = await withTimeout(fetchHotSectors(2), 30000);
    const universe = pickUniverse(hot);
    const base = universe.filter((x) => !/^688/.test(x.code) && !/ST/i.test(x.name) && !/退/.test(x.name));
    const quoted = await withTimeout(fetchPickQuotes(base), 30000);
    const s1 = quoted.filter((x) => x.pct !== null && x.pct !== undefined && num(x.pct) >= 3 && num(x.pct) <= 7 && num(x.price) > 0);
    const metricsBy = {};
    for (let i = 0; i < s1.length; i += 6) {
      await Promise.all(s1.slice(i, i + 6).map(async (x) => {
        try { metricsBy[x.code] = await withTimeout(pickMetrics(x.code), 11000); } catch (e) { metricsBy[x.code] = null; }
      }));
    }
    const s2 = [];
    s1.forEach((x) => {
      const m = metricsBy[x.code];
      if (!m) return;
      const tv = m.todayVol !== null && m.todayVol > 0 ? m.todayVol : num(x.volume);
      const vr = m.vol5 > 0 && tv > 0 ? tv / m.vol5 : null;
      x.metrics = m; x.todayVolUsed = tv; x.volRatio = vr;
      if (vr !== null && vr > 1.5 && m.slopePct > 0 && num(x.price) > m.ma20) s2.push(x);
    });
    const north = mode === 'off' ? {} : await withTimeout(fetchNorthHoldings(s2.map((x) => x.code)), 16000).catch(() => ({}));
    let flowAvail = false;
    if (mode === 'proxy' && s2.length) {
      const probe = await withTimeout(pickFlowProxy(s2[0].code), 9000).catch(() => null);
      if (probe) {
        flowAvail = true;
        s2[0].flowSum = probe.sum;
        const rest = s2.slice(1);
        for (let i = 0; i < rest.length; i += 4) {
          await Promise.all(rest.slice(i, i + 4).map(async (x) => {
            const r = await withTimeout(pickFlowProxy(x.code), 9000).catch(() => null);
            if (r) x.flowSum = r.sum;
          }));
        }
      }
    }
    s2.forEach((x) => { x.northSignal = pickNorthSignal(x, mode, north, flowAvail); });
    const passed = s2.filter((x) => x.northSignal.pass);
    const near = s2.filter((x) => !x.northSignal.pass);
    [passed, near].forEach((arr) => { arr.forEach((x) => { x.score = pickScore(x, north); }); arr.sort((a, b) => b.score - a.score); });
    S.pickNear = near.slice(0, 3);
    S.picks = passed.slice(0, 3);
    S.picksMeta = {
      hot, mode, modeLabel: PICK_MODE_LABEL[mode] || mode, flowAvail,
      scanned: universe.length, base: base.length, s1: s1.length, s2: s2.length, passed: passed.length,
      northCount: Object.keys(north).length, at: bjNow().toISOString().slice(11, 19), date: bjDate()
    };
    renderStockPicks();
    return S.picks;
  } catch (e) {
    S.pickErr = e.message || '筛选失败';
    renderStockPicks();
    return S.picks;
  } finally {
    S.pickBusy = false;
    if (btn) { btn.disabled = false; btn.textContent = '重新筛选'; }
  }
}

function renderStockPicks() {
  const list = $('#picksList');
  if (!list) return;
  const note = $('#picksNote'), meta = $('#picksMeta'), badge = $('#picksBadge'), foot = $('#picksFoot');
  if (note) note.innerHTML = '<b>北向数据口径提示</b>：' + esc(PICK_NORTH_NOTE);
  const footTxt = '筛选口径：全量板块（行业 / 概念 / 地域）取腾讯板块实时行情，按当日涨幅排序取前 2 名；成分股来自本地快照；量能、MA20 与近 5 日动量取腾讯前复权日线；北向标的取东方财富数据中心季度持股快照。北向「近 5 日增持」为代理判定，详见上方口径提示。以上为量化筛选结果，仅供研究参考，不构成投资建议。';
  const nearBox = $('#picksNear');
  if (nearBox) {
    if (!S.pickErr && S.picks.length < 3 && (S.pickNear || []).length) {
      nearBox.classList.remove('hidden');
      nearBox.innerHTML = '<h4>接近候选 · 未通过北向条件（不计入精选结果，共 ' + S.pickNear.length + ' 只）</h4>' +
        S.pickNear.map((x) => '<div class="pk-near-row"><b>' + esc(x.name) + ' ' + esc(x.code) + '</b>' +
          '<span>' + esc(fmtPct(x.pct)) + ' · 量比 ' + esc(fmt(x.volRatio, 2)) + '× · MA20 向上</span>' +
          '<span class="pk-near-why">' + esc(x.northSignal.text) + '</span></div>').join('');
    } else { nearBox.classList.add('hidden'); nearBox.innerHTML = ''; }
  }
  if (S.pickErr) {
    if (badge) { badge.className = 'pk-badge warn'; badge.textContent = '筛选未完成'; }
    if (meta) meta.innerHTML = '';
    list.innerHTML = '<div class="pk-item pk-empty"><div class="empty">筛选失败：' + esc(S.pickErr) + '<br>可点击「重新筛选」重试；板块与成分股清单来自本地快照，实时行情来自腾讯公开接口。</div></div>';
    if (foot) foot.textContent = footTxt;
    return;
  }
  const m = S.picksMeta;
  if (!m) {
    if (badge) { badge.className = 'pk-badge'; badge.textContent = '待筛选'; }
    list.innerHTML = '<div class="pk-loading">尚未筛选，点击「重新筛选」开始。</div>';
    if (foot) foot.textContent = footTxt;
    return;
  }
  const hotTxt = m.hot.map((h) => esc(h.name) + ' <b>' + esc(fmtPct(h.pct)) + '</b>').join(' / ');
  if (meta) meta.innerHTML =
    '<span class="pk-chip pk-hot">当日热门前 2 板块：' + hotTxt + '</span>' +
    '<span class="pk-chip">扫描 <b>' + m.scanned + '</b> 只成分股</span>' +
    '<span class="pk-chip">北向口径 <b>' + esc(m.modeLabel) + '</b>' + (m.mode === 'proxy' ? (m.flowAvail ? ' · 资金流代理' : ' · 量价代理') : '') + '</span>' +
    '<span class="pk-chip">' + esc(m.date) + ' ' + esc(m.at) + ' 北京时间</span>' +
    '<div class="pk-funnel"><span>排除 688 / ST 后 ' + m.base + ' 只</span><span>涨幅 3%–7% → ' + m.s1 + ' 只</span>' +
    '<span>量能 + MA20 → ' + m.s2 + ' 只</span><span>北向条件 → ' + m.passed + ' 只</span><span>输出前 ' + Math.min(3, m.passed) + ' 只</span></div>';
  if (!S.picks.length) {
    if (badge) { badge.className = 'pk-badge warn'; badge.textContent = '无符合条件个股'; }
    list.innerHTML = '<div class="pk-item pk-empty"><div class="empty">本轮没有同时满足全部条件的个股（通过 ' + m.passed + ' 只）。<br>可切换右上角「北向」口径后重新筛选，或待行情变化时再试。</div></div>';
  } else {
    if (badge) { badge.className = 'pk-badge done'; badge.textContent = '已选出 ' + S.picks.length + ' 只'; }
    list.innerHTML = S.picks.map((x, i) => {
      const mm = x.metrics || {};
      const hold = x.northSignal && x.northSignal.hold;
      const reasons = pickReasons(x, x.northSignal);
      const inWatch = S.watchlist.some((w) => w.code === x.code);
      return '<div class="pk-item">' +
        '<div class="pk-head"><span class="pk-rank">' + (i + 1) + '</span>' +
        '<div><div class="pk-name">' + esc(x.name) + '</div><div class="pk-code">' + esc(x.code) + ' · 成交额 ' + esc(money(x.amount)) + '</div></div>' +
        '<div class="pk-price"><b>' + esc(fmt(x.price)) + '</b><span class="' + sgn(x.pct) + '">' + esc(fmtPct(x.pct)) + '</span></div></div>' +
        '<div class="pk-sectors">' + x.sectors.map((s) => '<span class="pk-sec">' + esc(s) + '</span>').join('') + '</div>' +
        '<div class="pk-metrics">' +
        '<div class="pk-metric"><span>量比 / 5 日均量</span><b>' + esc(fmt(x.volRatio, 2)) + ' ×</b></div>' +
        '<div class="pk-metric"><span>MA20 / 斜率</span><b>' + esc(fmt(mm.ma20)) + ' · ' + (num(mm.slopePct) >= 0 ? '+' : '') + esc(fmt(mm.slopePct, 2)) + '%</b></div>' +
        '<div class="pk-metric"><span>近 5 日累计</span><b class="' + sgn(mm.ret5) + '">' + esc(fmtPct(mm.ret5)) + '</b></div>' +
        '<div class="pk-metric"><span>北向持股占比（季度）</span><b>' + (hold ? (num(hold.ratio) > 0 ? esc(fmt(hold.ratio)) + '%' : '<0.01%') : '--') + '</b></div>' +
        '</div>' +
        '<ul class="pk-reasons">' + reasons.map((r) =>
          '<li class="pk-reason"><span class="pk-ok">✓</span><span class="pk-label">' + esc(r.label) + '</span>' +
          '<span' + (r.proxy ? ' class="pk-proxy"' : '') + '>' + esc(r.text) + '</span></li>').join('') + '</ul>' +
        '<div class="pk-actions"><button data-pick-kline="' + esc(x.code) + '" data-pick-name="' + esc(x.name) + '">看 K 线</button>' +
        '<button data-pick-add="' + esc(x.code) + '" data-pick-name="' + esc(x.name) + '"' + (inWatch ? ' disabled' : '') + '>' + (inWatch ? '已在自选' : '加自选') + '</button></div>' +
        '</div>';
    }).join('');
  }
  if (foot) foot.textContent = footTxt;
}

/* 交易时段每 5 分钟自动重算；休市不请求，避免重复扫描 */
function schedulePicks() {
  clearTimeout(S.pickTimer);
  const tick = async () => {
    if (S.session && marketStatus().trading && !S.pickBusy) {
      await runStockPicks().catch(() => {});
    }
    S.pickTimer = setTimeout(tick, 5 * 60 * 1000);
  };
  S.pickTimer = setTimeout(tick, 5 * 60 * 1000);
}

async function quickAddStock(code, name, hintSel) {
  code = String(code || '').trim();
  if (!/^\d{6}$/.test(code)) { if (hintSel) hint(hintSel, '股票代码无效', false); return false; }
  if (S.watchlist.some((w) => w.code === code)) { if (hintSel) hint(hintSel, '该股票已在自选股中', true); return true; }
  if (hintSel) hint(hintSel, '正在添加 ' + code + '…');
  try {
    const r = await cloud.database.from('watchlist').insert({
      code, name: name || code, market: tcId(code).slice(0, 2),
      alert_pct: S.settings.alertPct, alert_volume_ratio: S.settings.volRatio
    }).select();
    if (r.error) throw r.error;
    backfillOne(code).catch(() => {});
    await loadAll();
    refreshMarket().catch(() => {});
    if (hintSel) hint(hintSel, '已添加 ' + (name || code) + '，正在后台回溯历史数据', true);
    toast('已加入自选股：' + (name || code));
    return true;
  } catch (e) {
    if (hintSel) hint(hintSel, '添加失败：' + (e.message || '请稍后重试'), false);
    return false;
  }
}

/* ---------------- 当日全市场龙虎榜 ---------------- */
async function fetchDailyLhb(date) {
  const sort = ($('#dailyLhbSort') || {}).value || 'BILLBOARD_NET_AMT';
  return dcReport('RPT_DAILYBILLBOARD_DETAILSNEW', '(TRADE_DATE=\'' + date + '\')', {
    columns: DAILY_LHB_COLS, pageSize: 200, sortColumns: sort, sortTypes: '-1'
  });
}

async function loadDailyLhb() {
  if (!$('#dailyLhbList')) return;
  let date = $('#dailyLhbDate').value || bjDate();
  $('#dailyLhbDate').value = date;
  hint('#dailyLhbHint', '正在加载 ' + date + ' 当日龙虎榜…');
  const btn = $('#dailyLhbLoadBtn');
  btn.disabled = true;
  try {
    let rows = [], used = date;
    // 当日盘中可能尚未发布，向前回看最多 7 个自然日
    for (let i = 0; i < 7; i++) {
      const d = new Date(date + 'T00:00:00Z');
      d.setUTCDate(d.getUTCDate() - i);
      const ds = d.toISOString().slice(0, 10);
      rows = await fetchDailyLhb(ds);
      if (rows.length) { used = ds; break; }
    }
    S.dailyLhb = rows;
    S.dailyLhbLoaded = true;
    S.dailyLhbSeats = {};
    S.dailyLhbExpanded = {};
    if ($('#dailyLhbDate').value === bjDate() && used !== bjDate()) $('#dailyLhbDate').value = used;
    renderDailyLhb();
    hint('#dailyLhbHint', '已加载 ' + used + ' 当日龙虎榜，共 ' + rows.length + ' 条上榜记录' +
      (used !== date ? '（该日榜单尚未发布，已自动切换到最近有数据的交易日）' : ''), true);
  } catch (e) {
    hint('#dailyLhbHint', '加载失败：' + (e.message || '接口暂不可用'), false);
  } finally { btn.disabled = false; }
}

function dailyVisibleRows() {
  const f = ($('#dailyLhbFilter') || {}).value || 'all';
  return S.dailyLhb.filter((r) => {
    const net = num(r.BILLBOARD_NET_AMT);
    return f === 'all' || (f === 'buy' && net > 0) || (f === 'sell' && net < 0);
  });
}

function dailySeatHtml(tid, code, date) {
  const seats = S.dailyLhbSeats[String(tid)];
  if (!seats) return '<div class="muted small" style="padding:10px 14px">席位加载中…</div>';
  if (!seats.length) return '<div class="muted small" style="padding:10px 14px">暂无席位明细</div>';
  const sorted = seats.slice().sort((a, b) => (a.side === b.side ? num(a.rank) - num(b.rank) : a.side === 'buy' ? -1 : 1));
  return '<table class="lhb-seats"><thead><tr><th>席位</th><th>营业部 / 标签</th><th>买入</th><th>卖出</th><th>净额</th><th>操作</th></tr></thead><tbody>' +
    sorted.map((s) => '<tr>' +
      '<td class="' + (s.side === 'buy' ? 'lhb-side-buy' : 'lhb-side-sell') + '">' + (s.side === 'buy' ? '买' : '卖') + num(s.rank) + '</td>' +
      '<td class="dept">' + (s.alias ? '<span class="lhb-tag ' + tagCls(s.tag) + '">' + esc(s.alias) + '</span> ' : '<span class="lhb-tag ' + tagCls(s.tag) + '">' + esc(s.tag) + '</span> ') + esc(s.dept) + '</td>' +
      '<td class="' + sgn(s.buy) + '">' + (s.buy === null ? '--' : money(s.buy)) + '</td>' +
      '<td class="' + sgn(-num(s.sell)) + '">' + (s.sell === null ? '--' : money(s.sell)) + '</td>' +
      '<td class="' + sgn(s.net) + '"><b>' + money(s.net) + '</b></td>' +
      '<td class="daily-lhb-seat-actions"><button class="row-btn" data-daily-add="' + esc(code) + '" data-name="' + esc((S.dailyLhb.find((r) => String(r.TRADE_ID) === String(tid)) || {}).SECURITY_NAME_ABBR || '') + '">加自选</button></td>' +
      '</tr>').join('') + '</tbody></table>';
}

function renderDailyLhb() {
  const box = $('#dailyLhbList');
  if (!box) return;
  const rows = dailyVisibleRows();
  if (!rows.length) {
    box.innerHTML = '<div class="empty">' + (S.dailyLhb.length ? '该筛选下无上榜记录' : '选择交易日后点击「加载榜单」') + '</div>';
    $('#dailyLhbStats').innerHTML = '';
    return;
  }
  const netAll = S.dailyLhb.reduce((a, r) => a + num(r.BILLBOARD_NET_AMT), 0);
  const buyCnt = S.dailyLhb.filter((r) => num(r.BILLBOARD_NET_AMT) > 0).length;
  const yzCnt = Object.values(S.dailyLhbSeats).reduce((a, arr) => a + arr.filter((s) => s.tag === '游资').length, 0);
  const maxNet = Math.max(1, ...rows.map((r) => Math.abs(num(r.BILLBOARD_NET_AMT))));
  $('#dailyLhbStats').innerHTML = [
    statCard('上榜记录', S.dailyLhb.length + ' 条'),
    statCard('榜单净额合计', '<span class="' + sgn(netAll) + '">' + money(netAll) + '</span>'),
    statCard('净买入 / 净卖出', buyCnt + ' / ' + (S.dailyLhb.length - buyCnt)),
    statCard('已识别游资席位', yzCnt + ' 个')
  ].join('');
  box.innerHTML = rows.slice(0, 120).map((r, i) => {
    const tid = String(r.TRADE_ID), code = r.SECURITY_CODE;
    const net = cellNum(r.BILLBOARD_NET_AMT), pct = cellNum(r.CHANGE_RATE);
    const open = !!S.dailyLhbExpanded[tid];
    const barW = Math.round(Math.abs(num(net)) / maxNet * 100);
    const seatHtml = open ? dailySeatHtml(tid, code, r.TRADE_DATE) : '';
    return '<div class="lhb-item daily-lhb-item">' +
      '<div class="lhb-head" data-dtoggle="' + tid + '">' +
        '<span class="daily-lhb-rank' + (i < 5 ? ' top' : '') + '">' + (i + 1) + '</span>' +
        '<span class="lhb-date">' + esc(String(r.TRADE_DATE || '').slice(0, 10)) + '</span>' +
        '<span class="lhb-why"><button class="lhb-stock-link" data-kline="' + esc(code) + '" data-kline-name="' + esc(r.SECURITY_NAME_ABBR || '') + '" title="查看K线"><b>' + esc(r.SECURITY_NAME_ABBR || code) + '</b> <span class="daily-lhb-code">' + esc(code) + '</span></button> · ' + esc(r.EXPLANATION || '龙虎榜') + '</span>' +
        '<span class="lhb-metrics" style="border:0;padding:0">' +
          '<span>涨跌 <b class="' + sgn(pct) + '">' + fmtPct(pct) + '</b></span>' +
          '<span>净额 <b class="' + sgn(net) + '">' + (net === null ? '--' : money(net)) + '</b></span>' +
        '</span><span class="muted small">' + (open ? '收起 ▲' : '席位 ▼') + '</span>' +
      '</div>' +
      '<div class="lhb-metrics">' +
        '<span>收盘 <b>' + fmt(r.CLOSE_PRICE) + '</b></span>' +
        '<span>买入额 <b>' + money(r.BILLBOARD_BUY_AMT) + '</b></span>' +
        '<span>卖出额 <b>' + money(r.BILLBOARD_SELL_AMT) + '</b></span>' +
        '<span>成交额 <b>' + money(r.ACCUM_AMOUNT) + '</b></span>' +
        '<span>换手 <b>' + fmt(r.TURNOVERRATE) + '%</b></span>' +
      '</div>' +
      '<div class="sector-bar" style="margin:0 14px 10px"><i style="width:' + barW + '%;background:' + (net >= 0 ? 'var(--up)' : 'var(--down)') + '"></i></div>' +
      '<div class="lhb-seat-wrap' + (open ? '' : ' hidden') + '">' + seatHtml +
        (open ? '<div style="padding:8px 0 2px"><button class="btn btn-ghost btn-sm" data-daily-add="' + esc(code) + '" data-name="' + esc(r.SECURITY_NAME_ABBR || code) + '">将 ' + esc(r.SECURITY_NAME_ABBR || code) + ' 加入自选股</button></div>' : '') +
      '</div></div>';
  }).join('');
  if (rows.length > 120) box.innerHTML += '<div class="muted small" style="padding:10px;text-align:center">仅显示前 120 条，可用筛选或导出 CSV 查看全部</div>';
}

async function toggleDailyLhb(tid) {
  const key = String(tid);
  S.dailyLhbExpanded[key] = !S.dailyLhbExpanded[key];
  if (S.dailyLhbExpanded[key] && !S.dailyLhbSeats[key]) {
    try {
      const raw = await fetchLhbSeats(tid);
      const rec = S.dailyLhb.find((r) => String(r.TRADE_ID) === key) || {};
      S.dailyLhbSeats[key] = lhbSeatRows(raw, rec.SECURITY_CODE || '', Number(tid), String(rec.TRADE_DATE || '').slice(0, 10));
    } catch (e) { S.dailyLhbSeats[key] = []; }
  }
  renderDailyLhb();
}

function exportDailyLhbCsv() {
  const rows = dailyVisibleRows();
  if (!rows.length) { toast('暂无可导出的当日龙虎榜数据'); return; }
  const head = ['日期', '代码', '名称', '上榜原因', '收盘', '涨跌%', '榜单买入', '榜单卖出', '榜单净额', '成交额', '换手%', '席位方向', '排名', '营业部', '标签', '别名', '席位买入', '席位卖出', '席位净额'];
  const lines = [];
  rows.forEach((r) => {
    const tid = String(r.TRADE_ID);
    const seats = S.dailyLhbSeats[tid] || [];
    const base = [String(r.TRADE_DATE || '').slice(0, 10), r.SECURITY_CODE, r.SECURITY_NAME_ABBR, r.EXPLANATION || '', r.CLOSE_PRICE, r.CHANGE_RATE, r.BILLBOARD_BUY_AMT, r.BILLBOARD_SELL_AMT, r.BILLBOARD_NET_AMT, r.ACCUM_AMOUNT, r.TURNOVERRATE];
    if (!seats.length) lines.push(base.concat(['', '', '', '', '', '', '']));
    seats.forEach((s) => lines.push(base.concat([s.side === 'buy' ? '买入' : '卖出', s.rank, s.dept, s.tag, s.alias || '', s.buy, s.sell, s.net])));
  });
  const csv = lines.map((arr) => arr.map((v) => '"' + String(v === null || v === undefined ? '' : v).replace(/"/g, '""') + '"').join(','));
  const blob = new Blob(['\ufeff' + head.join(',') + '\n' + csv.join('\n')], { type: 'text/csv;charset=utf-8' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = '当日龙虎榜_' + ($('#dailyLhbDate').value || bjDate()) + '.csv';
  a.click();
  URL.revokeObjectURL(a.href);
}

/* ---------------- 设置 ---------------- */
function renderSettings() {
  $('#setAlertPct').value = S.settings.alertPct;
  $('#setVolRatio').value = S.settings.volRatio;
  $('#setFlowThreshold').value = S.settings.flowThreshold;
  $('#setRefreshSec').value = S.settings.refreshSec;
  $('#setAutoSnapshot').checked = !!S.settings.autoSnapshot;
}
function fillSelects() {
  const opts = S.watchlist.map((w) => '<option value="' + esc(w.code) + '">' + esc(w.name || w.code) + ' ' + esc(w.code) + '</option>').join('');
  const empty = '<option value="">暂无自选股</option>';
  $('#flowStockSelect').innerHTML = opts || empty;
  $('#lhbStockSelect').innerHTML = opts || empty;
  $('#sentStockSelect').innerHTML = opts || empty;
  $('#aiStockSelect').innerHTML = '<option value="_MARKET_">大盘 / 综合</option>' + opts;
  const keepSent = S.sentStock && S.watchlist.some((w) => w.code === S.sentStock) ? S.sentStock : (S.watchlist[0] || {}).code || '';
  if (S.sentStock !== keepSent) S.sentData = null;
  S.sentStock = keepSent;
  if (keepSent) $('#sentStockSelect').value = keepSent;
  const keepLhb = S.lhbCode && S.watchlist.some((w) => w.code === S.lhbCode) ? S.lhbCode : (S.watchlist[0] || {}).code || '';
  S.lhbCode = keepLhb;
  if (keepLhb) $('#lhbStockSelect').value = keepLhb;
  const keep = S.reviewCode && S.watchlist.some((w) => w.code === S.reviewCode) ? S.reviewCode : (S.watchlist[0] || {}).code || '';
  S.reviewCode = keep;
  $('#reviewStockSelect').innerHTML = opts || empty;
  if (keep) $('#reviewStockSelect').value = keep;
  if (!$('#reviewDate').value) $('#reviewDate').value = bjDate();
  S.reviewDate = $('#reviewDate').value || bjDate();
}

/* ---------------- 分时跟踪与情绪复盘 ---------------- */
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const KIND_LABEL = {
  gap: '开盘跳空', breakout: '突破新高', pullback: '跌破新低', volume: '放量异动',
  cross: '穿越昨收', threshold: '涨跌阈值', reversal: '快速反转', manual: '手动备注', trade: '交易执行'
};
const minOf = (hhmm) => num(String(hhmm).slice(0, 2)) * 60 + num(String(hhmm).slice(2));
const cool = (last, hhmm, mins) => !last || minOf(hhmm) - minOf(last) >= mins;

async function dbWhere(table, eqs) {
  try {
    let q = cloud.database.from(table).select('*');
    Object.keys(eqs).forEach((k) => { q = q.eq(k, eqs[k]); });
    const r = await q;
    if (r.error) throw r.error;
    return r.data || [];
  } catch (e) {
    const all = await dbSelect(table);
    return all.filter((row) => Object.keys(eqs).every((k) => String(row[k]) === String(eqs[k])));
  }
}
async function fetchIntraday(code) {
  const id = tcId(code);
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 8000);
  try {
    const r = await fetch('https://web.ifzq.gtimg.cn/appstock/app/minute/query?code=' + id, { cache: 'no-store', signal: ctl.signal });
    if (!r.ok) throw new Error('分时接口请求失败');
    const j = await r.json();
    const wrap = (((j || {}).data || {})[id] || {}).data || {};
    const arr = wrap.data || [];
    let prevVol = 0;
    const points = arr.map((line) => {
      const a = String(line).trim().split(/\s+/);
      const vol = Math.max(0, num(a[2]) - prevVol);
      prevVol = num(a[2]);
      return { hhmm: a[0], price: num(a[1]), volume: vol, amount: num(a[3]) };
    }).filter((x) => /^\d{4}$/.test(x.hhmm) && x.price > 0);
    const rawDate = String(wrap.date || '');
    const date = /^\d{8}$/.test(rawDate) ? rawDate.replace(/(\d{4})(\d{2})(\d{2})/, '$1-$2-$3') : (bjDate());
    return { date, points };
  } finally { clearTimeout(timer); }
}
// 实时五档盘口（腾讯 qt.gtimg.cn，字段位置：买一~买五 9-18，卖一~卖五 19-28）
async function fetchOrderBook(code) {
  const id = tcId(code);
  const key = 'v_' + id;
  try {
    await loadScript('https://qt.gtimg.cn/q=' + id, 'gb18030', 6000);
    const raw = window[key];
    if (!raw) return null;
    const a = String(raw).split('~');
    if (a.length < 30) return null;
    const asks = [], bids = [];
    for (let i = 0; i < 5; i++) {
      bids.push({ price: num(a[9 + i * 2], null), vol: num(a[10 + i * 2], null) });
      asks.push({ price: num(a[19 + i * 2], null), vol: num(a[20 + i * 2], null) });
    }
    // 卖盘由卖一到卖五，展示时通常卖五在上、买一在下，这里保持原始顺序由渲染层处理
    return {
      name: a[1], price: num(a[3], null), prevClose: num(a[4], null),
      change: num(a[31], null), pct: num(a[32], null),
      high: num(a[33], null), low: num(a[34], null),
      outer: num(a[7], null), inner: num(a[8], null), // 外盘=主动买, 内盘=主动卖(手)
      vol: num(a[6], null), amount: num(a[37], null), // 总成交(手)/成交额(万)
      time: a[30] || '', bids, asks
    };
  } catch (e) { return null; }
}
// 逐笔成交明细（东方财富 details，字段：时间,价格,手数,笔数,方向 1买 2卖 4中性）
const TICK_HOSTS = [
  'https://44.push2.eastmoney.com', 'https://23.push2.eastmoney.com',
  'https://22.push2.eastmoney.com', 'https://push2.eastmoney.com',
  'https://82.push2.eastmoney.com'
];
async function fetchTickDetails(code, size = 12) {
  const path = '/api/qt/stock/details/get?secid=' + secid(code) +
    '&fields1=f1,f2,f3,f4&fields2=f51,f52,f53,f54,f55&pos=-' + size;
  let last;
  // 逐笔接口间歇性较强，做两轮多镜像重试
  for (let round = 0; round < 2; round++) {
    for (const host of TICK_HOSTS) {
      try {
        const res = await jsonp(host + path, 'cb', 4500);
        const details = (((res || {}).data || {}).details) || [];
        if (details.length) {
          return details.slice(-size).reverse().map((line) => {
            const a = String(line).split(',');
            const dir = num(a[4], 0);
            return { time: a[0], price: num(a[1], null), vol: num(a[2], null), ticks: num(a[3], null), side: dir === 1 ? 'buy' : dir === 2 ? 'sell' : 'neutral' };
          });
        }
        last = new Error('逐笔返回为空');
      } catch (e) { last = e; }
    }
  }
  return [];
}
async function prevCloseFor(code, date, points) {
  if (date === bjDate()) {
    const q = S.quoteMap[code];
    if (q && isFinite(q.f18) && q.f18 > 0) return q.f18;
  }
  try {
    const kl = (await fetchKline(code, 130).catch(() => [])).map(asK).sort((a, b) => a.date < b.date ? -1 : 1);
    const prior = kl.filter((x) => x.date < date).pop();
    if (prior) return prior.close;
  } catch (e) { /* 回退到分时首点 */ }
  return points && points.length ? points[0].price : 0;
}
function detectIntradayEvents(code, date, pts, prevClose) {
  const out = [];
  if (!pts.length) return out;
  const pctOf = (p) => prevClose ? +((p.price / prevClose - 1) * 100).toFixed(2) : 0;
  const add = (p, kind, note) => {
    if (out.length >= 40 || out.some((e) => e.kind === kind && e.hhmm === p.hhmm)) return;
    out.push({ code, trade_date: date, hhmm: p.hhmm, kind, price: p.price, pct: pctOf(p), note, source: 'auto' });
  };
  const gap = pctOf(pts[0]);
  if (Math.abs(gap) >= 0.8) add(pts[0], 'gap', '开盘' + (gap > 0 ? '跳空高开 ' : '低开 ') + gap + '%');
  let hi = pts[0].price, lo = pts[0].price, lastHi = '', lastLo = '', lastSpike = '', lastCross = '', lastRev = '';
  let side = prevClose ? Math.sign(pts[0].price - prevClose) : 0;
  for (let i = 1; i < pts.length; i++) {
    const p = pts[i];
    if (p.price > hi * 1.004 && cool(lastHi, p.hhmm, 10)) {
      add(p, 'breakout', '突破日内前高 ' + fmt(hi) + '，创出新高 ' + fmt(p.price));
      lastHi = p.hhmm;
    }
    if (p.price < lo * 0.996 && cool(lastLo, p.hhmm, 10)) {
      add(p, 'pullback', '跌破日内前低 ' + fmt(lo) + '，创出新低 ' + fmt(p.price));
      lastLo = p.hhmm;
    }
    hi = Math.max(hi, p.price);
    lo = Math.min(lo, p.price);
    const window = pts.slice(Math.max(0, i - 20), i);
    const avgVol = window.length ? window.reduce((a, x) => a + x.volume, 0) / window.length : 0;
    if (avgVol > 0 && p.volume >= avgVol * 3 && p.volume >= 500 && cool(lastSpike, p.hhmm, 10)) {
      add(p, 'volume', '分钟成交 ' + fmt(p.volume, 0) + ' 手，约为前 20 分钟均量的 ' + fmt(p.volume / avgVol, 1) + ' 倍');
      lastSpike = p.hhmm;
    }
    if (prevClose) {
      const nowSide = Math.sign(p.price - prevClose);
      if (side && nowSide && nowSide !== side && cool(lastCross, p.hhmm, 15)) {
        add(p, 'cross', (nowSide > 0 ? '上穿' : '下穿') + '昨收价 ' + fmt(prevClose));
        lastCross = p.hhmm;
      }
      side = nowSide || side;
      const pct = Math.abs(pctOf(p));
      if (pct >= num(S.settings.alertPct, 4) && cool(lastRev, p.hhmm, 20)) {
        add(p, 'threshold', '日内涨跌幅达到 ' + fmtPct(pctOf(p)));
        lastRev = p.hhmm;
      }
    }
    if (i >= 5 && cool(lastRev, p.hhmm, 20)) {
      const base = pts[i - 5].price;
      const move = (p.price / base - 1) * 100;
      const back = (pts[i - 1].price / p.price - 1) * 100;
      if (move >= 0.8 && back >= 0.3) { add(p, 'reversal', '5 分钟内冲高 ' + fmt(move) + '% 后回落 ' + fmt(back) + '%'); lastRev = p.hhmm; }
      else if (move <= -0.8 && back <= -0.3) { add(p, 'reversal', '5 分钟内下探 ' + fmt(move) + '% 后回升 ' + fmt(back) + '%'); lastRev = p.hhmm; }
    }
  }
  return out;
}
async function saveIntraday(code, date, points, events, prevClose) {
  if (!points.length) return;
  const rows = points.map((p) => ({
    code, trade_date: date, hhmm: p.hhmm, price: p.price, volume: p.volume, amount: p.amount,
    pct: prevClose ? +((p.price / prevClose - 1) * 100).toFixed(2) : null
  }));
  for (let i = 0; i < rows.length; i += 60) await dbUpsert('intraday_points', rows.slice(i, i + 60), 'owner_id,code,trade_date,hhmm');
  for (let i = 0; i < events.length; i += 40) await dbUpsert('intraday_events', events.slice(i, i + 40), 'owner_id,code,trade_date,source,kind,hhmm');
}
async function loadIntraday(code, date) {
  const [pts, evts] = await Promise.all([
    dbWhere('intraday_points', { code, trade_date: date }),
    dbWhere('intraday_events', { code, trade_date: date })
  ]);
  pts.sort((a, b) => a.hhmm < b.hhmm ? -1 : 1);
  evts.sort((a, b) => a.hhmm < b.hhmm ? -1 : 1);
  S.intradayPoints = pts;
  S.intradayEvents = evts;
}
async function refreshIntraday() {
  const code = S.reviewCode || $('#reviewStockSelect').value;
  const date = $('#reviewDate').value || bjDate();
  S.reviewCode = code;
  S.reviewDate = date;
  if (!code) { S.intradayPoints = []; S.intradayEvents = []; renderReview(); return; }
  if (date === bjDate() && marketStatus().trading) {
    const live = await fetchIntraday(code);
    if (!live.points.length) throw new Error('分时数据暂不可用');
    const prevClose = await prevCloseFor(code, date, live.points);
    const events = detectIntradayEvents(code, date, live.points, prevClose);
    S.intradayPoints = live.points.map((p) => ({
      ...p, code, trade_date: date,
      pct: prevClose ? +((p.price / prevClose - 1) * 100).toFixed(2) : null
    }));
    const manual = await dbWhere('intraday_events', { code, trade_date: date });
    S.intradayEvents = [...events, ...manual.filter((e) => e.source === 'manual')].sort((a, b) => a.hhmm < b.hhmm ? -1 : 1);
    await saveIntraday(code, date, live.points, events, prevClose);
    S.lastIntradayAt = Date.now();
  } else {
    await loadIntraday(code, date);
  }
  renderReview();
  renderIntradaySentiment();
  // 实时盘口：仅在当日盘中抓取，失败不影响分时主流程
  if (date === bjDate() && marketStatus().trading) refreshOrderBook().catch(() => {});
  else { S.orderBook = null; S.tickDetails = []; renderOrderBook(); renderTickList(); }
}
function sentimentFor(code) {
  const pts = S.intradayPoints;
  if (!pts.length) return { score: 0, label: '无分时数据', cls: '' };
  const first = pts[0], last = pts[pts.length - 1];
  const base = (S.quoteMap[code] && isFinite(S.quoteMap[code].f18) && S.quoteMap[code].f18 > 0) ? S.quoteMap[code].f18 : first.price;
  const pct = base ? (last.price / base - 1) * 100 : 0;
  const prices = pts.map((p) => p.price);
  const hi = Math.max(...prices), lo = Math.min(...prices);
  const pos = hi > lo ? (last.price - lo) / (hi - lo) : 0.5;
  const tail = pts[Math.max(0, pts.length - 31)];
  const trend = tail.price ? (last.price / tail.price - 1) * 100 : 0;
  let score = clamp(pct * 12, -45, 45) + (pos - 0.5) * 50 + clamp(trend * 10, -20, 20);
  S.intradayEvents.forEach((e) => {
    if (e.kind === 'breakout' || e.kind === 'gap') score += (num(e.pct) >= 0 ? 3 : -3);
    else if (e.kind === 'pullback') score -= 3;
    else if (e.kind === 'cross' || e.kind === 'threshold') score += (num(e.pct) >= 0 ? 2 : -2);
    else if (e.kind === 'volume') score += (pct >= 0 ? 1 : -1);
  });
  const ns = S.news.filter((n) => n.code === code).slice(0, 5);
  if (ns.length) score += clamp(ns.reduce((a, n) => a + num(n.sentiment_score), 0) / ns.length / 8, -10, 10);
  score = clamp(Math.round(score), -100, 100);
  return { score, label: score >= 25 ? '偏多' : score <= -25 ? '偏空' : '中性', cls: score >= 25 ? 'tag-pos' : score <= -25 ? 'tag-neg' : '', pct, hi, lo };
}
function renderReview() {
  const code = S.reviewCode || $('#reviewStockSelect').value;
  const date = $('#reviewDate').value || bjDate();
  const w = findRow(code) || {};
  const pts = S.intradayPoints || [];
  const events = (S.intradayEvents || []).slice().sort((a, b) => a.hhmm < b.hhmm ? -1 : 1);
  const s = sentimentFor(code);
  $('#intradayTitle').textContent = (w.name || code || '未选择') + ' · 当日分时';
  $('#intradayMeta').textContent = date + ' · ' + pts.length + ' 个采样点 · ' + events.length + ' 个关键节点';
  $('#reviewStats').innerHTML = [
    ['盘中情绪', '<span class="tag ' + s.cls + '">' + s.label + ' ' + (s.score > 0 ? '+' : '') + s.score + '</span>'],
    ['最新价 / 涨跌', fmt(pts.length ? pts[pts.length - 1].price : null) + ' <span class="' + sgn(s.pct) + '">' + fmtPct(s.pct) + '</span>'],
    ['日内高低 / 振幅', fmt(s.hi) + ' / ' + fmt(s.lo) + (s.hi && s.lo ? ' · ' + fmt((s.hi - s.lo) / (s.lo || 1) * 100) + '%' : '')],
    ['关键节点', events.length + ' 个 · 自动 ' + events.filter((e) => e.source !== 'manual').length + ' / 手动 ' + events.filter((e) => e.source === 'manual').length]
  ].map((x) => '<div class="stat"><div class="stat-label">' + x[0] + '</div><div class="stat-value">' + x[1] + '</div></div>').join('');
  drawIntraday(pts, events, code);
  $('#eventTable').innerHTML = '<thead><tr><th>时间</th><th>类型</th><th>价格</th><th>较昨收</th><th class="event-note">说明</th><th>来源</th><th></th></tr></thead><tbody>' +
    (events.length ? events.map((e) =>
      '<tr><td>' + esc(e.hhmm.slice(0, 2) + ':' + e.hhmm.slice(2)) + '</td><td><span class="tag">' + esc(KIND_LABEL[e.kind] || e.kind) + '</span></td>' +
      '<td>' + fmt(e.price) + '</td><td class="' + sgn(e.pct) + '">' + fmtPct(e.pct) + '</td>' +
      '<td class="event-note">' + esc(e.note || '-') + '</td><td>' + (e.source === 'manual' ? '手动' : '自动') + '</td>' +
      '<td><button class="row-btn danger" data-act="delEvent" data-id="' + esc(e.id) + '">删除</button></td></tr>').join('')
      : '<tr><td colspan="7" class="empty">当前日期暂无关键节点，可手动添加</td></tr>') + '</tbody>';
  const reviews = S.reviews.filter((r) => r.code === code).sort((a, b) => a.report_date < b.report_date ? 1 : -1);
  const keep = $('#reviewHistory').value;
  $('#reviewHistory').innerHTML = '<option value="">当前生成</option>' + reviews.map((r) =>
    '<option value="' + esc(r.id) + '">' + esc(r.report_date) + (r.report_date === date ? '（当日存档）' : '') + '</option>').join('');
  if (keep && reviews.some((r) => String(r.id) === keep)) $('#reviewHistory').value = keep;
  else {
    const today = reviews.find((r) => r.report_date === date);
    if (today && !S.reviewText) $('#reviewText').textContent = today.content;
    else if (today && $('#reviewHistory').value === '') $('#reviewHistory').value = String(today.id);
  }
  renderOrderBook();
  renderTickList();
}
function drawIntraday(pts, events, code) {
  const el = document.getElementById('intradayChart');
  if (!el) return;
  const ch = ensureChart('intradayChart');
  if (!pts.length) { ch.clear(); return; }
  const labels = pts.map((p) => p.hhmm.slice(0, 2) + ':' + p.hhmm.slice(2));
  const base = (S.quoteMap[code] && isFinite(S.quoteMap[code].f18) && S.quoteMap[code].f18 > 0) ? S.quoteMap[code].f18 : pts[0].price;
  const last = pts[pts.length - 1].price;
  const color = last >= base ? '#e04545' : '#12996b';
  const evData = events.filter((e) => labels.includes(e.hhmm.slice(0, 2) + ':' + e.hhmm.slice(2))).map((e) => ({
    name: KIND_LABEL[e.kind] || e.kind, value: [e.hhmm.slice(0, 2) + ':' + e.hhmm.slice(2), e.price], kind: e.kind, note: e.note || ''
  }));
  const cumVol = [];
  pts.reduce((acc, p, i) => { cumVol[i] = acc + p.volume; return cumVol[i]; }, 0);
  ch.setOption({
    animation: false,
    tooltip: {
      trigger: 'axis', axisPointer: { type: 'cross' }, confine: true,
      formatter: (params) => {
        if (!params || !params.length) return '';
        const idx = params[0].dataIndex;
        const p = pts[idx];
        if (!p) return '';
        const hhmm = p.hhmm.slice(0, 2) + ':' + p.hhmm.slice(2);
        const prev = idx > 0 ? pts[idx - 1] : null;
        const minPct = base ? (p.price / base - 1) * 100 : 0;
        const tickChg = prev ? p.price - prev.price : 0;
        const color = minPct > 0 ? '#e04545' : minPct < 0 ? '#12996b' : '#64748b';
        const upColor = '#e04545', downColor = '#12996b';
        const row = (k, v, c) => '<div style="display:flex;justify-content:space-between;gap:18px;line-height:19px"><span style="color:#94a3b8">' + k + '</span><b style="color:' + (c || '#334155') + '">' + v + '</b></div>';
        const colorVol = tickChg > 0 ? upColor : tickChg < 0 ? downColor : '#64748b';
        // 腾讯分时成交额为当日累计值，本分钟额需与上一分钟做差
        const minAmt = Math.max(0, num(p.amount, 0) - num(prev && prev.amount, 0));
        const cumAmt = num(p.amount, 0);
        return '<div style="min-width:190px;font-size:12px">' +
          '<div style="font-weight:700;margin-bottom:5px;color:#1e293b">' + hhmm + ' 分时快照</div>' +
          row('价格', fmt(p.price) + ' 元', color) +
          row('较昨收', fmtPct(minPct), color) +
          row('较上一分钟', (tickChg > 0 ? '+' : '') + fmt(tickChg) + ' 元', colorVol) +
          row('本分钟成交量', fmt(p.volume, 0) + ' 手', colorVol) +
          row('本分钟成交额', minAmt ? money(minAmt) + '元' : '--', '#334155') +
          row('累计成交量', fmt(cumVol[idx], 0) + ' 手', '#334155') +
          row('累计成交额', cumAmt ? money(cumAmt) + '元' : '--', '#334155') +
          '</div>';
      }
    },
    legend: { data: ['价格', '成交量'], top: 0, textStyle: { color: '#526178' } },
    grid: [{ left: 56, right: 20, top: 34, height: '56%' }, { left: 56, right: 20, top: '72%', height: '17%' }],
    xAxis: [
      { type: 'category', data: labels, gridIndex: 0, axisLabel: { interval: Math.max(0, Math.floor(labels.length / 8) - 1), color: '#64748b' }, axisLine: { lineStyle: { color: '#cbd5e1' } } },
      { type: 'category', data: labels, gridIndex: 1, axisLabel: { show: false }, axisLine: { lineStyle: { color: '#cbd5e1' } } }
    ],
    yAxis: [
      { scale: true, gridIndex: 0, splitLine: { lineStyle: { color: '#eef2f7' } }, axisLabel: { color: '#64748b' } },
      { gridIndex: 1, splitLine: { show: false }, axisLabel: { color: '#64748b', formatter: (v) => v >= 10000 ? (v / 10000).toFixed(0) + '万' : v } }
    ],
    series: [
      {
        name: '价格', type: 'line', data: pts.map((p) => p.price), showSymbol: false, smooth: false,
        lineStyle: { color, width: 2 }, areaStyle: { color, opacity: 0.06 },
        markLine: { silent: true, symbol: 'none', data: [{ yAxis: base, lineStyle: { color: '#94a3b8', type: 'dashed' }, label: { formatter: '昨收 ' + fmt(base), color: '#64748b' } }] }
      },
      {
        name: '成交量', type: 'bar', xAxisIndex: 1, yAxisIndex: 1,
        data: pts.map((p, i) => ({ value: p.volume, itemStyle: { color: (i > 0 && p.price >= pts[i - 1].price) ? '#e04545' : '#12996b', opacity: 0.65 } }))
      },
      {
        name: '关键节点', type: 'scatter', data: evData, symbolSize: 10,
        itemStyle: { color: '#f59e0b', borderColor: '#fff', borderWidth: 1 },
        label: { show: evData.length <= 12, position: 'top', fontSize: 10, color: '#b45309', formatter: (x) => x.data.name }
      }
    ]
  }, true);
}
function renderOrderBook() {
  const box = $('#orderBookBox'), timeEl = $('#orderBookTime');
  if (!box) return;
  const ob = S.orderBook;
  if (!ob || !ob.asks || !ob.bids) {
    box.innerHTML = '<div class="muted">当前无五档数据（休市或接口暂不可用）</div>';
    if (timeEl) timeEl.textContent = '';
    return;
  }
  const maxVol = Math.max(1, ...ob.asks.map((x) => x.vol), ...ob.bids.map((x) => x.vol));
  const bar = (v, cls) => '<span class="ob-bar ' + cls + '" style="width:' + Math.round(num(v) / maxVol * 100) + '%"></span>';
  const askRows = ob.asks.slice().reverse().map((x, i) =>
    '<div class="ob-row ask">' + bar(x.vol, 'ask') +
    '<span class="ob-label">卖' + (5 - i) + '</span><span class="ob-price">' + fmt(x.price) + '</span><span class="ob-vol">' + fmt(x.vol, 0) + '</span></div>').join('');
  const bidRows = ob.bids.map((x, i) =>
    '<div class="ob-row bid">' + bar(x.vol, 'bid') +
    '<span class="ob-label">买' + (i + 1) + '</span><span class="ob-price">' + fmt(x.price) + '</span><span class="ob-vol">' + fmt(x.vol, 0) + '</span></div>').join('');
  const chgCls = sgn(ob.change);
  const mid = '<div class="ob-mid"><span class="ob-last ' + chgCls + '">' + fmt(ob.price) + '</span>' +
    '<span class="' + chgCls + '">' + fmtPct(ob.pct) + '</span></div>';
  const extra = '<div class="ob-extra">' +
    '<span>外盘(主动买) <b class="up">' + fmt(ob.outer, 0) + '</b> 手</span>' +
    '<span>内盘(主动卖) <b class="down">' + fmt(ob.inner, 0) + '</b> 手</span>' +
    '<span>总量 <b>' + fmt(ob.vol, 0) + '</b> 手</span>' +
    '<span>成交额 <b>' + (ob.amount ? money(ob.amount * 10000) : '--') + '</b></span></div>';
  box.innerHTML = askRows + mid + bidRows + extra;
  if (timeEl) {
    const t = String(ob.time || '');
    timeEl.textContent = t.length >= 14 ? (t.slice(8, 10) + ':' + t.slice(10, 12) + ':' + t.slice(12, 14)) : (t || '实时');
  }
}
function renderTickList() {
  const box = $('#tickList');
  if (!box) return;
  const list = S.tickDetails || [];
  if (!list.length) { box.innerHTML = '<div class="muted">当前无逐笔数据（休市或接口暂不可用）</div>'; return; }
  const label = { buy: '买', sell: '卖', neutral: '中' };
  box.innerHTML = '<div class="tick-head"><span>时间</span><span>成交价</span><span>手数</span><span>方向</span></div>' +
    list.map((t) => '<div class="tick-row ' + t.side + '"><span>' + esc(t.time) + '</span>' +
      '<span class="tick-price">' + fmt(t.price) + '</span><span>' + fmt(t.vol, 0) + '</span>' +
      '<span class="tick-side ' + t.side + '">' + label[t.side] + '</span></div>').join('');
}
async function refreshOrderBook() {
  const code = S.reviewCode || $('#reviewStockSelect').value;
  if (!code) return;
  const [ob, ticks] = await Promise.all([
    fetchOrderBook(code),
    fetchTickDetails(code, 14)
  ]);
  S.orderBook = ob;
  S.tickDetails = ticks;
  renderOrderBook();
  renderTickList();
}
function reviewContext(code) {
  const pts = S.intradayPoints;
  const events = S.intradayEvents;
  const date = S.reviewDate || bjDate();
  const w = findRow(code) || {};
  const s = sentimentFor(code);
  const lines = ['复盘日期：' + date + '，标的：' + (w.name || code) + ' ' + code + '，市场状态：' + marketStatus().label];
  if (pts.length) {
    const totalVol = pts.reduce((a, p) => a + num(p.volume), 0);
    lines.push('分时摘要：开盘 ' + fmt(pts[0].price) + '，最高 ' + fmt(s.hi) + '，最低 ' + fmt(s.lo) + '，最新 ' + fmt(pts[pts.length - 1].price) + '，较昨收 ' + fmtPct(s.pct) + '，采样分钟成交量合计 ' + fmt(totalVol, 0) + ' 手');
    lines.push('规则情绪评分：' + s.score + '（' + s.label + '），评分由日内涨跌、价格位置、尾盘趋势、关键节点与情报情绪加权得出，仅供对照');
  } else lines.push('分时数据：不可用');
  lines.push('关键节点：' + (events.length ? events.map((e) => e.hhmm.slice(0, 2) + ':' + e.hhmm.slice(2) + ' ' + (KIND_LABEL[e.kind] || e.kind) + ' 价' + fmt(e.price) + '(' + fmtPct(e.pct) + ') ' + (e.note || '')).join('；') : '无'));
  const ns = S.news.filter((n) => n.code === code).slice(0, 8);
  lines.push('相关情报：' + (ns.length ? ns.map((n) => n.title + '（情绪' + n.sentiment_score + '，' + n.impact_level + '，预计' + n.duration_days + '日）').join('；') : '无'));
  const fl = (S.flowByCode[code] || []).slice(-5);
  lines.push('近5日大单净额（元）：' + (fl.length ? fl.map((x) => x.date.slice(5) + ':' + Math.round(x.main)).join('，') : '数据不可用'));
  const tr = S.trades.filter((t) => t.code === code && String(t.trade_time || '').slice(0, 10) === date);
  lines.push('当日交易：' + (tr.length ? tr.map((t) => t.side + ' ' + t.quantity + '股@' + fmt(t.price)).join('；') : '无'));
  return lines.join('\n');
}
async function saveReview() {
  const code = S.reviewCode;
  if (!code || !S.reviewText) return;
  const date = S.reviewDate || bjDate();
  const r = await cloud.database.from('ai_reports').upsert({ code, kind: 'daily_review', report_date: date, content: S.reviewText }, { onConflict: 'owner_id,code,kind,report_date' });
  if (r.error) throw r.error;
  S.reviews = S.reviews.filter((x) => !(x.code === code && x.kind === 'daily_review' && x.report_date === date));
  S.reviews.push({ id: (r.data && r.data.id) || Date.now(), code, kind: 'daily_review', report_date: date, content: S.reviewText });
  renderReview();
  return true;
}

/* ---------------- AI ---------------- */
async function ensureModel() {
  if (S.model) return S.model;
  const models = await cloud.llm.models.list();
  const usable = (models || []).filter((x) => x.disabled !== true && x.enabled !== false);
  const preferred = ['hy4flash-free', 'deepseek-v4.1-flash', 'glm-4.7', 'fast-model'];
  let m = null;
  for (const id of preferred) { m = usable.find((x) => x.id === id); if (m) break; }
  if (!m) m = usable.find((x) => x.onlyReasoning !== true) || usable[0];
  if (!m) throw new Error('当前没有可用的 AI 模型');
  S.model = m;
  return m;
}
async function llmStream(messages, onDelta, signal) {
  const model = await ensureModel();
  let full = '';
  for await (const chunk of cloud.llm.chat.completions.create({
    model: model.id, messages, stream: true, temperature: 0.4, signal
  })) {
    const d = chunk.choices && chunk.choices[0] && chunk.choices[0].delta && chunk.choices[0].delta.content;
    if (d) { full += d; if (onDelta) onDelta(d); }
  }
  return full;
}
async function aiContext(code) {
  const parts = [];
  const d = bjDate();
  parts.push('当前北京时间：' + d + '，市场状态：' + marketStatus().label);
  const idx = S.indexQuotes.map((q) => esc(q.f14) + ' ' + fmt(q.f2) + '(' + fmtPct(q.f3) + ')').join('；');
  if (idx) parts.push('主要指数：' + idx);
  if (code && code !== '_MARKET_') {
    const w = findRow(code) || {}, q = S.quoteMap[code] || {};
    parts.push('标的：' + (w.name || q.f14 || code) + ' ' + code + '，现价 ' + fmt(q.f2) + '，涨跌幅 ' + fmtPct(q.f3) + '，振幅 ' + fmt(q.f7) + '%');
    if (!S.klineByCode[code] || !S.klineByCode[code].length) {
      try { const kl = await fetchKline(code, 120); S.klineByCode[code] = kl.map(parseK); } catch (e) {}
    }
    if (!S.flowByCode[code] || !S.flowByCode[code].length) {
      try { const fl = await fetchFlow(code, 120); S.flowByCode[code] = fl.map(parseF); } catch (e) {}
    }
    const kl = (S.klineByCode[code] || []).slice(-20), fl = (S.flowByCode[code] || []).slice(-10);
    if (kl.length) parts.push('近20日：最高 ' + fmt(Math.max(...kl.map((x) => x.high))) + '，最低 ' + fmt(Math.min(...kl.map((x) => x.low))) + '，末日量 ' + kl[kl.length - 1].volume + ' 手');
    if (fl.length) parts.push('近10日大单净额（元）：' + fl.map((x) => x.date.slice(5) + ':' + Math.round(x.main)).join('，') + '；中小单净额（元）：' + fl.map((x) => Math.round(x.small + x.medium)).join('，'));
    const pos = computeTrades(S.trades).positions[code];
    if (pos) parts.push('当前持仓 ' + pos.qty + ' 股，成本均价 ' + fmt(pos.avgCost));
    const ns = S.news.filter((n) => n.code === code).slice(0, 8);
    if (ns.length) parts.push('情报：' + ns.map((n) => '[' + (n.published_at || '').slice(0, 10) + ']' + n.title + '（情绪' + n.sentiment_score + '，' + n.impact_level + '影响，预计' + n.duration_days + '日；' + (n.rationale || '') + '）').join('；'));
  }
  return parts.join('\n');
}
function appendChat(role, text) {
  const div = document.createElement('div');
  div.className = 'chat-msg ' + role;
  div.textContent = text;
  $('#chatLog').appendChild(div);
  $('#chatLog').scrollTop = $('#chatLog').scrollHeight;
  return div;
}

/* ---------------- AI 助理：自动分析与工作汇报 ---------------- */
function bjStamp() { return new Date(Date.now() + 8 * 3600 * 1000).toISOString(); }
function renderAssistantControls() {
  if ($('#assistantAuto')) $('#assistantAuto').checked = !!S.settings.assistantAuto;
  if ($('#assistantInterval')) $('#assistantInterval').value = String(clamp(num(S.settings.assistantInterval, 15), 5, 120));
  if ($('#setAssistantAuto')) $('#setAssistantAuto').value = S.settings.assistantAuto ? '1' : '0';
  if ($('#setAssistantInterval')) $('#setAssistantInterval').value = clamp(num(S.settings.assistantInterval, 15), 5, 120);
  renderAssistantStatus();
}
function renderAssistantStatus() {
  const el = $('#assistantStatus'), next = $('#assistantNext');
  if (!el) return;
  const st = marketStatus();
  if (S.assistantBusy) { el.textContent = '正在分析…'; el.className = 'pill pill-open'; }
  else if (!S.settings.assistantAuto) { el.textContent = '已暂停'; el.className = 'pill'; }
  else if (!st.trading) { el.textContent = '已开启 · ' + st.label + '待命'; el.className = 'pill pill-pre'; }
  else { el.textContent = '自动分析中 · ' + st.label; el.className = 'pill pill-open'; }
  if (next) next.textContent = (S.settings.assistantAuto && S.assistantNextAt)
    ? '下次自动分析 ' + new Date(S.assistantNextAt + 8 * 3600 * 1000).toISOString().slice(11, 16) + ' 北京时间'
    : '';
}
function renderAssistantLog() {
  const box = $('#assistantLog');
  if (!box) return;
  const rows = S.assistantReports.slice().sort((a, b) => String(b.report_date).localeCompare(String(a.report_date)));
  $('#assistantLogMeta').textContent = rows.length ? '共 ' + rows.length + ' 条自动汇报' : '';
  if (!rows.length) { box.innerHTML = '<div class="empty">暂无自动汇报，点击「立即分析并汇报」开始</div>'; return; }
  box.innerHTML = rows.slice(0, 30).map((r, i) => {
    let work = '', analysis = r.content || '';
    try {
      const obj = JSON.parse(r.content || '{}');
      if (obj && typeof obj === 'object' && obj.analysis !== undefined) { work = obj.work || ''; analysis = obj.analysis || ''; }
    } catch (e) {}
    const t = String(r.report_date || '');
    const time = t.length >= 16 ? t.slice(0, 16).replace('T', ' ') : t;
    return '<div class="assistant-entry"><div class="assistant-entry-head"><span class="assistant-dot"></span><b>' + esc(time) + '</b><span class="muted small">' + esc(work) + '</span></div>' +
      '<details class="assistant-detail"' + (i === 0 ? ' open' : '') + '><summary>查看研判内容</summary><div class="assistant-text">' + esc(analysis) + '</div></details></div>';
  }).join('');
}
function collectAssistantData() {
  const st = marketStatus();
  const parts = [];
  parts.push('当前北京时间：' + bjStamp().slice(0, 19).replace('T', ' '));
  parts.push('市场状态：' + st.label);
  const idx = S.indexQuotes.map((q) => esc(q.f14) + ' ' + fmt(q.f2) + '(' + fmtPct(q.f3) + ')').join('；');
  parts.push('主要指数：' + (idx || '数据暂不可用'));
  const alerts = [], lines = [];
  S.watchlist.forEach((w) => {
    const code = w.code, q = S.quoteMap[code] || {}, name = w.name || q.f14 || code;
    const pct = num(q.f3), vr = volumeRatio(code), mn = lastMainNet(code);
    const tags = [];
    if (Math.abs(pct) >= num(w.alert_pct, S.settings.alertPct)) tags.push('涨跌超阈值');
    if (vr && vr >= num(w.alert_volume_ratio, S.settings.volRatio)) tags.push('放量 ' + fmt(vr, 2) + ' 倍');
    if (mn !== null && mn !== undefined && Math.abs(mn) >= num(S.settings.flowThreshold, 5000) * 10000) tags.push('大单净' + (mn > 0 ? '流入' : '流出') + ' ' + money(Math.abs(mn)));
    if (w.target_price && num(q.f2) >= num(w.target_price)) tags.push('达目标价');
    if (w.stop_price && num(q.f2) <= num(w.stop_price)) tags.push('触止损价');
    lines.push('- ' + name + ' ' + code + '：现价 ' + fmt(q.f2) + '，涨跌 ' + fmtPct(pct) + '，振幅 ' + fmt(q.f7) + '%' +
      (vr ? '，量比(5日) ' + fmt(vr, 2) : '') +
      (mn !== null && mn !== undefined ? '，大单净额 ' + money(mn) + '元' : '') +
      (tags.length ? '；异动：' + tags.join('、') : ''));
    if (tags.length) alerts.push(name + ' ' + tags.join('/'));
  });
  parts.push('【自选股实时快照】\n' + (lines.length ? lines.join('\n') : '暂无自选股'));
  const news = S.news.slice(0, 8);
  parts.push('【最新情报】\n' + (news.length ? news.map((n) => '- ' + (findRowName(n.code) || n.code) + '｜' + n.title + '｜情绪' + n.sentiment_score + '｜' + n.impact_level + '影响｜预计' + n.duration_days + '日').join('\n') : '暂无情报'));
  const pos = computeTrades(S.trades).positions;
  const posKeys = Object.keys(pos);
  parts.push('【持仓】\n' + (posKeys.length ? posKeys.map((c) => '- ' + (findRowName(c) || c) + ' ' + c + '：' + pos[c].qty + ' 股，成本均价 ' + fmt(pos[c].avgCost)).join('\n') : '暂无持仓'));
  const work = '扫描 ' + S.indexQuotes.length + ' 个指数、' + S.watchlist.length + ' 只自选股，识别 ' + alerts.length + ' 条异动，读取 ' + S.news.length + ' 条情报' + (posKeys.length ? '、' + posKeys.length + ' 个持仓' : '') + '。';
  return { context: parts.join('\n'), work, alerts, st };
}
async function runAssistantAnalysis(manual) {
  if (S.assistantBusy) { if (manual) toast('AI 助理正在分析中，请稍候'); return; }
  S.assistantBusy = true;
  renderAssistantStatus();
  hint('#assistantHint', '正在刷新行情并生成自动研判…');
  try {
    await refreshMarket().catch(() => {});
    const data = collectAssistantData();
    let analysis = '';
    try {
      S.assistantCtrl = new AbortController();
      analysis = await llmStream([{ role: 'system', content: ASSISTANT_PROMPT }, { role: 'user', content: '【实时数据】\n' + data.context + '\n\n请按四段结构输出自动研判。' }], null, S.assistantCtrl.signal);
    } catch (e) {
      analysis = '自动研判生成失败：' + (e.message || 'AI 服务暂不可用') + '\n本地扫描：' + data.work + (data.alerts.length ? '\n异动：' + data.alerts.join('；') : '');
    }
    const stamp = bjStamp().slice(0, 19);
    const rec = { code: '_MARKET_', kind: 'assistant_auto', report_date: stamp, content: JSON.stringify({ work: data.work, analysis, alerts: data.alerts, market: data.st.label }) };
    try {
      const r = await cloud.database.from('ai_reports').upsert(rec, { onConflict: 'owner_id,code,kind,report_date' });
      if (!r.error) {
        S.assistantReports.push({ id: (r.data && r.data.id) || Date.now(), ...rec });
        if (S.assistantReports.length > 60) S.assistantReports = S.assistantReports.slice(-60);
      } else hint('#assistantHint', '研判已生成，但归档失败：' + r.error.message, false);
    } catch (e) { hint('#assistantHint', '研判已生成，但归档失败：' + e.message, false); }
    renderAssistantLog();
    const short = analysis.length > 420 ? analysis.slice(0, 420) + '…（完整内容见工作汇报）' : analysis;
    appendChat('assistant', '【AI 助理自动汇报 · ' + stamp.slice(11, 16) + '】' + data.work +
      (data.alerts.length ? '\n异动：' + data.alerts.join('；') : '') + '\n' + short + '\n\n' + DISCLAIMER);
    hint('#assistantHint', '已完成本轮自动分析与汇报', true);
    if (manual) toast('已完成分析并汇报');
  } finally {
    S.assistantBusy = false;
    S.assistantCtrl = null;
    renderAssistantStatus();
  }
}
function scheduleAssistant() {
  clearTimeout(S.assistantTimer);
  if (!S.settings.assistantAuto) { S.assistantNextAt = 0; renderAssistantStatus(); return; }
  const mins = clamp(num(S.settings.assistantInterval, 15), 5, 120);
  S.assistantNextAt = Date.now() + mins * 60000;
  renderAssistantStatus();
  S.assistantTimer = setTimeout(async () => {
    if (marketStatus().trading) await runAssistantAnalysis(false);
    scheduleAssistant();
  }, mins * 60000);
}
async function persistAssistantSettings() {
  const r = await cloud.database.from('user_settings').upsert({ key: 'prefs', value: S.settings }, { onConflict: 'owner_id,key' });
  if (r.error) toast('助理设置保存失败：' + r.error.message);
}

$('#chatSendBtn').addEventListener('click', async () => {
  const input = $('#chatInput'), question = input.value.trim();
  if (!question || S.controller) return;
  input.value = '';
  appendChat('user', question);
  const bubble = appendChat('assistant', '');
  S.controller = new AbortController();
  $('#chatSendBtn').classList.add('hidden');
  $('#chatStopBtn').classList.remove('hidden');
  try {
    const ctx = await aiContext($('#aiStockSelect').value);
    const messages = [{ role: 'system', content: SYSTEM_PROMPT }, ...S.chatHistory.slice(-8),
      { role: 'user', content: '【数据上下文】\n' + ctx + '\n\n【用户问题】\n' + question }];
    if (!S.conversationId) S.conversationId = 'ashare_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 8);
    const answer = await llmStream(messages, (d) => { bubble.textContent += d; $('#chatLog').scrollTop = $('#chatLog').scrollHeight; }, S.controller.signal);
    S.chatHistory.push({ role: 'user', content: question }, { role: 'assistant', content: answer });
    if (S.chatHistory.length > 16) S.chatHistory = S.chatHistory.slice(-16);
  } catch (e) {
    bubble.textContent = (bubble.textContent || '') + '\n[生成失败] ' + (e.message || '请稍后重试');
  } finally {
    S.controller = null;
    $('#chatSendBtn').classList.remove('hidden');
    $('#chatStopBtn').classList.add('hidden');
  }
});
$('#chatStopBtn').addEventListener('click', () => { if (S.controller) S.controller.abort(); });
$('#chatInput').addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); $('#chatSendBtn').click(); } });
$$('.chip').forEach((b) => b.addEventListener('click', () => { $('#chatInput').value = b.dataset.q; $('#chatSendBtn').click(); }));
$('#assistantRunBtn').addEventListener('click', () => runAssistantAnalysis(true));
$('#assistantAuto').addEventListener('change', (e) => {
  S.settings.assistantAuto = e.target.checked;
  persistAssistantSettings();
  renderAssistantControls();
  scheduleAssistant();
});
$('#assistantInterval').addEventListener('change', (e) => {
  S.settings.assistantInterval = clamp(num(e.target.value, 15), 5, 120);
  persistAssistantSettings();
  renderAssistantControls();
  scheduleAssistant();
});

$('#summarizeBtn').addEventListener('click', async () => {
  const btn = $('#summarizeBtn');
  btn.disabled = true; btn.textContent = '分析中…';
  try {
    const news = S.news.slice(0, 40);
    if (!news.length) throw new Error('情报库为空，请等待盘前采集');
    const lines = news.map((n) => '- ' + (findRowName(n.code) || n.code) + '｜' + n.title + '｜情绪' + n.sentiment_score + '｜' + n.impact_level + '影响｜预计' + n.duration_days + '日｜' + (n.rationale || '')).join('\n');
    const ctx = await aiContext('_MARKET_');
    const text = await llmStream([
      { role: 'system', content: SYSTEM_PROMPT },
      { role: 'user', content: '【盘面】\n' + ctx + '\n【情报清单】\n' + lines + '\n\n请汇总今日盘前情绪：按影响强度排序，指出最可能影响自选股的 3 条信息、情绪方向、预计影响时长与需要观察的验证信号。不要重复罗列全部信息。' }
    ]);
    S.summaryText = text;
    $('#summaryText').textContent = text + '\n\n' + DISCLAIMER;
    $('#summaryCard').classList.remove('hidden');
    $('#summaryMeta').textContent = '生成于 ' + bjNow().toISOString().slice(5, 16).replace('T', ' ');
    renderSummaryViz();
    $('#summaryRawWrap').open = false;
  } catch (e) { toast('汇总失败：' + e.message); }
  finally { btn.disabled = false; btn.textContent = 'AI 汇总今日情绪'; }
});
$('#globalRefreshBtn').addEventListener('click', refreshGlobalMarket);
$('#saveSummaryBtn').addEventListener('click', async () => {
  if (!S.summaryText) return;
  const r = await cloud.database.from('ai_reports').upsert({ code: '_MARKET_', kind: 'premarket', report_date: bjDate(), content: S.summaryText }, { onConflict: 'owner_id,code,kind,report_date' });
  if (r.error) toast('保存失败：' + r.error.message); else toast('已存入档案');
});

/* ---------------- 分时与复盘事件 ---------------- */
$('#reviewStockSelect').addEventListener('change', (e) => {
  S.reviewCode = e.target.value;
  S.reviewText = '';
  $('#reviewText').textContent = '点击「生成当日复盘」，结合分时走势、关键节点、资金与情报生成当日情绪分析。';
  $('#reviewHistory').value = '';
  refreshIntraday().catch(() => {});
});
$('#reviewDate').addEventListener('change', () => {
  S.reviewDate = $('#reviewDate').value || bjDate();
  S.reviewText = '';
  refreshIntraday().catch(() => {});
});
$('#reviewRefreshBtn').addEventListener('click', async () => {
  const btn = $('#reviewRefreshBtn');
  btn.disabled = true;
  try { await refreshIntraday(); toast('分时数据已更新'); }
  catch (e) { toast('分时刷新失败：' + (e.message || '请稍后重试')); }
  finally { btn.disabled = false; }
});
$('#addEventBtn').addEventListener('click', async () => {
  const code = S.reviewCode;
  if (!code) { hint('#reviewHint', '请先选择自选股', false); return; }
  const hhmm = $('#eventTime').value.trim().replace(':', '');
  if (!/^\d{4}$/.test(hhmm) || num(hhmm.slice(0, 2)) > 23 || num(hhmm.slice(2)) > 59) { hint('#reviewHint', '请输入有效时间，如 10:30', false); return; }
  const note = $('#eventNote').value.trim();
  if (!note) { hint('#reviewHint', '请填写节点说明', false); return; }
  const pts = S.intradayPoints || [];
  const near = pts.length ? pts.reduce((best, x) => Math.abs(minOf(x.hhmm) - minOf(hhmm)) < Math.abs(minOf(best.hhmm) - minOf(hhmm)) ? x : best, pts[0]) : null;
  const price = near ? near.price : null;
  const base = (S.quoteMap[code] && isFinite(S.quoteMap[code].f18) && S.quoteMap[code].f18 > 0) ? S.quoteMap[code].f18 : (pts[0] ? pts[0].price : 0);
  const date = $('#reviewDate').value || bjDate();
  const row = {
    code, trade_date: date, hhmm, kind: $('#eventKind').value, price,
    pct: (base && price) ? +((price / base - 1) * 100).toFixed(2) : null,
    note, source: 'manual'
  };
  try {
    const r = await cloud.database.from('intraday_events').upsert(row, { onConflict: 'owner_id,code,trade_date,source,kind,hhmm' });
    if (r.error) throw r.error;
    const evts = await dbWhere('intraday_events', { code, trade_date: date });
    S.intradayEvents = evts.sort((a, b) => a.hhmm < b.hhmm ? -1 : 1);
    $('#eventTime').value = ''; $('#eventNote').value = '';
    renderReview();
    hint('#reviewHint', '节点已记录', true);
  } catch (e) { hint('#reviewHint', '记录失败：' + (e.message || '请重试'), false); }
});
$('#eventTable').addEventListener('click', async (e) => {
  const btn = e.target.closest('[data-act="delEvent"]');
  if (!btn || !btn.dataset.id) return;
  try {
    const r = await cloud.database.from('intraday_events').delete().eq('id', btn.dataset.id).select();
    if (r.error) throw r.error;
    const code = S.reviewCode, date = $('#reviewDate').value || bjDate();
    S.intradayEvents = (await dbWhere('intraday_events', { code, trade_date: date })).sort((a, b) => a.hhmm < b.hhmm ? -1 : 1);
    renderReview();
    toast('节点已删除');
  } catch (err) { toast('删除失败：' + err.message); }
});
$('#reviewHistory').addEventListener('change', (e) => {
  const r = S.reviews.find((x) => String(x.id) === e.target.value);
  S.reviewText = r ? r.content : '';
  $('#reviewText').textContent = r ? r.content : '点击「生成当日复盘」，结合分时走势、关键节点、资金与情报生成当日情绪分析。';
});
$('#reviewAiBtn').addEventListener('click', async () => {
  const btn = $('#reviewAiBtn');
  if (!S.reviewCode) { toast('请先添加并选择自选股'); return; }
  btn.disabled = true; btn.textContent = '生成中…';
  try {
    if (!S.intradayPoints.length && $('#reviewDate').value === bjDate() && marketStatus().trading) await refreshIntraday();
    const ctx = reviewContext(S.reviewCode);
    const text = await llmStream([
      { role: 'system', content: REVIEW_PROMPT },
      { role: 'user', content: '【当日数据】\n' + ctx + '\n\n请按六段结构生成当日情绪复盘；数据缺失处注明不可用。' }
    ]);
    S.reviewText = text;
    $('#reviewText').textContent = text;
    hint('#reviewHint', '复盘已生成，可点击保存归档', true);
  } catch (e) { toast('复盘生成失败：' + (e.message || '请稍后重试')); }
  finally { btn.disabled = false; btn.textContent = '生成当日复盘'; }
});
$('#saveReviewBtn').addEventListener('click', async () => {
  if (!S.reviewText) { hint('#reviewHint', '请先生成复盘内容', false); return; }
  try { await saveReview(); hint('#reviewHint', '已保存为当日复盘', true); toast('复盘已存档'); }
  catch (e) { hint('#reviewHint', '保存失败：' + (e.message || '请重试'), false); }
});

/* ---------------- 事件绑定 ---------------- */
$$('.nav-item').forEach((b) => b.addEventListener('click', () => {
  $$('.nav-item').forEach((x) => x.classList.remove('active'));
  b.classList.add('active');
  $$('.view').forEach((v) => v.classList.remove('active'));
  $('#view-' + b.dataset.view).classList.add('active');
  if (b.dataset.view === 'trades') {
    requestAnimationFrame(renderTrades);
    renderBuyTiming();
    if (!S.bt.rows.length && !S.bt.busy) runBuyTiming(false).catch(() => {});
  }
  if (b.dataset.view === 'flow') {
    renderFlowView();
    if (S.selectedCode) loadFlow(S.selectedCode, { silent: true });
  }
  if (b.dataset.view === 'review') {
    renderReview();
    refreshIntraday().catch(() => {});
    if (marketStatus().trading && ($('#reviewDate').value || bjDate()) === bjDate()) refreshOrderBook().catch(() => {});
  }
  if (b.dataset.view === 'sentiment') {
    renderSentimentViz();
    loadSingleSentiment().then(renderSingleSentimentBoard).catch(() => {});
  }
  if (b.dataset.view === 'intel') requestAnimationFrame(() => { renderGlobalMarket(); if (!$('#summaryCard').classList.contains('hidden')) renderSummaryViz(); });
  if (b.dataset.view === 'lhb') renderLhbView();
  if (b.dataset.view === 'ai') { renderAssistantControls(); renderAssistantLog(); }
  if (b.dataset.view === 'overview' && !S.sectorLoaded) loadSectors();
  Object.values(S.charts).forEach((c) => c.resize());
}));
$$('[data-goto]').forEach((b) => b.addEventListener('click', () => {
  const target = $('.nav-item[data-view="' + b.dataset.goto + '"]');
  if (target) target.click();
}));
$('#exportSentimentBtn').addEventListener('click', () => {
  const ch = S.charts.sentimentGauge;
  if (!ch) { toast('情绪图尚未生成'); return; }
  const a = document.createElement('a');
  a.href = ch.getDataURL({ pixelRatio: 2, backgroundColor: '#ffffff' });
  a.download = '情绪温度_' + bjDate() + '.png';
  a.click();
});
$('#klineTools').addEventListener('click', (e) => {
  const b = e.target.closest('button');
  if (!b) return;
  if (b.dataset.kzoom) klineZoomAction(b.dataset.kzoom);
  else if (b.dataset.krange) klineZoomAction(b.dataset.krange);
});
/* K线弹窗事件 */
$('#klineModal').addEventListener('click', (e) => {
  if (e.target.closest('[data-kline-modal-close]') || e.target.id === 'klineModal') closeKlineModal();
});
$('#klineModalRange').addEventListener('change', () => { if (S.klineModalCode) openKlineModal(S.klineModalCode, S.klineModalName); });
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && !$('#klineModal').classList.contains('hidden')) closeKlineModal();
});
/* 一键刷新事件 */
$('#refreshBtn').addEventListener('click', () => refreshAll('all'));
function closeRefreshMenu() {
  $('#refreshMenu').classList.add('hidden');
  $('#refreshMenuBtn').setAttribute('aria-expanded', 'false');
}
$('#refreshMenuBtn').addEventListener('click', (e) => {
  e.stopPropagation();
  const m = $('#refreshMenu');
  const willOpen = m.classList.contains('hidden');
  m.classList.toggle('hidden');
  $('#refreshMenuBtn').setAttribute('aria-expanded', willOpen ? 'true' : 'false');
});
$('#refreshMenu').addEventListener('click', (e) => {
  const b = e.target.closest('button[data-rmode]');
  if (!b) return;
  closeRefreshMenu();
  refreshAll(b.dataset.rmode);
});
document.addEventListener('click', (e) => { if (!e.target.closest('.refresh-group')) closeRefreshMenu(); });
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') { closeRefreshMenu(); $('#refreshReport').classList.add('hidden'); }
});
$('#refreshInfo').addEventListener('click', () => {
  if (!$('#refreshReportList').innerHTML.trim()) { toast('还没有刷新记录，点击「一键刷新」后查看明细'); return; }
  $('#refreshReport').classList.toggle('hidden');
});
$('#refreshReportClose').addEventListener('click', () => $('#refreshReport').classList.add('hidden'));

/* 情报自动更新事件 */
$('#intelAuto').addEventListener('change', (e) => {
  S.settings.intelAuto = e.target.checked;
  persistIntelSettings();
  scheduleIntel();
  toast(e.target.checked ? '情报自动更新已开启' : '情报自动更新已暂停');
});
$('#intelInterval').addEventListener('change', (e) => {
  S.settings.intelInterval = clamp(num(e.target.value, 3), 1, 60);
  persistIntelSettings();
  scheduleIntel();
  toast('情报自动更新间隔已设为每 ' + S.settings.intelInterval + ' 分钟');
});
$('#intelRefreshBtn').addEventListener('click', async () => {
  const btn = $('#intelRefreshBtn');
  btn.disabled = true; btn.textContent = '更新中…';
  try { await refreshIntel(true); }
  finally { btn.disabled = false; btn.textContent = '立即更新'; }
});
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState !== 'visible' || !S.session) return;
  if (S.settings.intelAuto && Date.now() - S.intelLastAt > 60000) refreshIntel(false);
  if (S.bt.auto && marketStatus().trading && Date.now() - S.bt.lastAt > 45000 && !S.bt.busy) runBuyTiming(false).catch(() => {});
});
$('#lhbStockSelect').addEventListener('change', (e) => {
  S.lhbCode = e.target.value;
  S.lhbExpanded = {};
  renderLhbView();
});
$('#sentStockSelect').addEventListener('change', async (e) => {
  S.sentStock = e.target.value;
  S.sentData = null;
  renderSingleSentimentBoard();
  try { await loadSingleSentiment(); renderSingleSentimentBoard(); } catch (err) { toast('情绪数据加载失败：' + err.message); }
});
$('#sentStockRefreshBtn').addEventListener('click', async () => {
  const btn = $('#sentStockRefreshBtn');
  if (!S.sentStock) { toast('请先添加自选股'); return; }
  btn.disabled = true;
  try { await loadSingleSentiment(); renderSingleSentimentBoard(); toast('单股情绪数据已更新'); }
  catch (e) { toast('更新失败：' + e.message); }
  finally { btn.disabled = false; }
});
/* 个股精选事件 */
$('#picksRefreshBtn').addEventListener('click', () => runStockPicks());
$('#pickNorthMode').addEventListener('change', () => runStockPicks());
$('#picksList').addEventListener('click', async (e) => {
  const k = e.target.closest('[data-pick-kline]');
  if (k) { openKlineModal(k.dataset.pickKline, k.dataset.pickName); return; }
  const a = e.target.closest('[data-pick-add]');
  if (a && !a.disabled) {
    a.disabled = true;
    await quickAddStock(a.dataset.pickAdd, a.dataset.pickName);
    renderStockPicks();
  }
});
/* 板块与成分股事件 */
$('#sectorRefreshBtn').addEventListener('click', () => loadSectors());
$('#sectorType').addEventListener('change', () => {
  S.sectorCode = null; S.sectorStocks = [];
  $('#sectorStockTitle').textContent = '成分股';
  $('#sectorStockMeta').textContent = '';
  $('#sectorStockTable').innerHTML = '<tbody><tr><td class="empty">请先选择左侧板块</td></tr></tbody>';
  loadSectors();
});
$('#sectorSort').addEventListener('change', () => {
  loadSectors();
  if (S.sectorCode) openSector(S.sectorCode);
});
$('#sectorSearch').addEventListener('input', () => { renderSectorList(); if (S.sectorCode) renderSectorStocks(); });
$('#sectorList').addEventListener('click', (e) => {
  const tile = e.target.closest('[data-sector]');
  if (tile) openSector(tile.dataset.sector);
});
$('#sectorStockTable').addEventListener('click', async (e) => {
  const add = e.target.closest('[data-sector-add]');
  if (add) { await quickAddStock(add.dataset.sectorAdd, add.dataset.name, '#sectorHint'); return; }
  const chart = e.target.closest('[data-sector-chart]');
  if (chart) {
    const code = chart.dataset.sectorChart;
    selectStock(code);
    $('#detailTitle').scrollIntoView({ behavior: 'smooth', block: 'center' });
  }
});

/* 当日龙虎榜事件 */
$('#dailyLhbLoadBtn').addEventListener('click', () => loadDailyLhb());
$('#dailyLhbSort').addEventListener('change', () => { if (S.dailyLhbLoaded) loadDailyLhb(); });
$('#dailyLhbFilter').addEventListener('change', () => renderDailyLhb());
$('#dailyLhbExportBtn').addEventListener('click', exportDailyLhbCsv);
$('#dailyLhbList').addEventListener('click', async (e) => {
  const k = e.target.closest('[data-kline]');
  if (k) { openKlineModal(k.dataset.kline, k.dataset.klineName); return; }
  const add = e.target.closest('[data-daily-add]');
  if (add) { await quickAddStock(add.dataset.dailyAdd, add.dataset.name, '#dailyLhbHint'); return; }
  const t = e.target.closest('[data-dtoggle]');
  if (t) toggleDailyLhb(t.dataset.dtoggle);
});

$('#lhbLimit').addEventListener('change', () => renderLhbView());
$('#lhbFilter').addEventListener('change', () => renderLhbView());
$('#lhbSyncBtn').addEventListener('click', async () => {
  const code = S.lhbCode || $('#lhbStockSelect').value;
  if (!code) { hint('#lhbHint', '请先添加自选股并选择股票', false); return; }
  const btn = $('#lhbSyncBtn');
  btn.disabled = true;
  hint('#lhbHint', '正在同步龙虎榜与席位明细，请稍候…');
  try {
    const r = await syncLhb(code);
    hint('#lhbHint', r.total
      ? '同步完成：获取 ' + r.total + ' 条上榜记录，新增 ' + r.newRecs + ' 条、席位 ' + r.newSeats + ' 个' + (r.failed ? '，' + r.failed + ' 条席位获取失败' : '')
      : '该股票近期暂无龙虎榜记录', true);
    toast('龙虎榜同步完成');
  } catch (e) { hint('#lhbHint', '同步失败：' + (e.message || '请稍后重试'), false); }
  finally { btn.disabled = false; }
});
$('#lhbExportBtn').addEventListener('click', exportLhbCsv);
$('#lhbList').addEventListener('click', (e) => {
  const k = e.target.closest('[data-kline]');
  if (k) { openKlineModal(k.dataset.kline, k.dataset.klineName); return; }
  const h = e.target.closest('[data-toggle]');
  if (!h) return;
  const tid = h.dataset.toggle;
  S.lhbExpanded[tid] = !S.lhbExpanded[tid];
  renderLhbView();
});
$('#lhbList').addEventListener('change', async (e) => {
  const inp = e.target.closest('input[data-seat-id]');
  if (!inp) return;
  const r = await cloud.database.from('lhb_seats').update({ note: inp.value }).eq('id', inp.dataset.seatId).select();
  if (r.error) toast('备注保存失败：' + r.error.message);
  else {
    const row = S.lhbSeats.find((x) => String(x.id) === String(inp.dataset.seatId));
    if (row) row.note = inp.value;
    toast('备注已保存');
  }
});
$('#overviewTable').addEventListener('click', (e) => {
  const t = e.target.closest('[data-stock]');
  if (t) { selectStock(t.dataset.stock); $('#flowStockSelect').value = t.dataset.stock; $('#aiStockSelect').value = t.dataset.stock; $('#lhbStockSelect').value = t.dataset.stock; $('#sentStockSelect').value = t.dataset.stock; S.lhbCode = t.dataset.stock; S.sentStock = t.dataset.stock; S.sentData = null; S.reviewCode = t.dataset.stock; $('#reviewStockSelect').value = t.dataset.stock; }
});
$('#watchlistTable').addEventListener('click', async (e) => {
  const tr = e.target.closest('tr[data-code]');
  if (!tr) return;
  const code = tr.dataset.code, act = e.target.dataset.act;
  if (act === 'save') {
    const patch = {};
    $$('input[data-f]', tr).forEach((i) => { patch[i.dataset.f] = i.value === '' ? null : (i.dataset.f === 'note' ? i.value : num(i.value)); });
    const r = await cloud.database.from('watchlist').update(patch).eq('code', code).select();
    if (r.error) toast('保存失败：' + r.error.message); else { toast('已保存'); await loadAll(); renderAlerts(); }
  } else if (act === 'del') {
    const r = await cloud.database.from('watchlist').delete().eq('code', code).select();
    if (r.error) toast('删除失败：' + r.error.message); else { toast('已删除自选股'); selectStock(null); await loadAll(); refreshMarket(); }
  }
});
$('#addStockBtn').addEventListener('click', async () => {
  const code = $('#addCode').value.trim(), name = $('#addName').value.trim();
  if (!/^\d{6}$/.test(code)) { hint('#addHint', '请输入 6 位 A 股代码', false); return; }
  if (S.watchlist.some((w) => w.code === code)) { hint('#addHint', '该股票已在自选股中', false); return; }
  hint('#addHint', '正在添加自选股…');
  try {
    // 先入库，行情失败不应阻断添加
    const r = await cloud.database.from('watchlist').insert({
      code, name: name || code, market: tcId(code).slice(0, 2),
      alert_pct: S.settings.alertPct, alert_volume_ratio: S.settings.volRatio
    }).select();
    if (r.error) throw r.error;
    $('#addCode').value = ''; $('#addName').value = '';
    hint('#addHint', '已添加，正在补全行情与历史库…', true);

    let displayName = name || code;
    if (!name) {
      try {
        const qs = await fetchQuotes([code]);
        if (qs[0] && qs[0].f14 && qs[0].f14 !== code) {
          displayName = qs[0].f14;
          await cloud.database.from('watchlist').update({ name: displayName }).eq('code', code);
        }
      } catch (e) { /* 名称稍后刷新时补全 */ }
    }
    let backfillErr = null;
    try { await backfillOne(code); } catch (e) { backfillErr = e; }
    await loadAll(); refreshMarket().catch(() => {});
    hint('#addHint', backfillErr
      ? '添加成功，但历史回溯失败（' + (backfillErr.message || '行情暂不可用') + '），可在「设置」中重试'
      : '添加完成，历史库已建立', !backfillErr);
    selectStock(code);
  } catch (e) { hint('#addHint', '添加失败：' + (e.message || '请检查代码'), false); }
});
$('#backfillAllBtn').addEventListener('click', async () => { await backfillAll(); });
$('#settingsBackfillBtn').addEventListener('click', async () => { await backfillAll(); });
async function backfillAll() {
  if (!S.watchlist.length) { toast('请先添加自选股'); return; }
  toast('开始回溯历史数据…');
  let ok = 0;
  for (const w of S.watchlist) {
    try { const n = await backfillOne(w.code); ok += n; } catch (e) { toast(w.code + ' 回溯失败：' + e.message); }
  }
  toast('已写入 ' + ok + ' 条历史行情记录');
  if (S.selectedCode) selectStock(S.selectedCode);
}
/* ---------------- 买入时机监控（交易与收益） ----------------
 * 时间窗口：09:30–10:40（上午）、14:40–15:00（尾盘）
 * 分时均线：腾讯分时「累计成交额 ÷（累计成交量 × 100）」= 当日均价线 VWAP，单位元/股
 * 回踩判定：价格先在均线上方运行，随后向下贴近至容差内，且未明显跌破
 * 价位建议：买入=现价；止损=min(均价,现价)×(1−止损缓冲)；止盈=现价+风险×盈亏比（前高更近时先取前高）
 * 仅使用真实公开行情，不编造数据；窗口外 / 非当日分时一律标注为回放预案。
 */
const BT_CFG_KEY = 'ashare_bt_cfg_v1';
const BT_AM_START = 570, BT_MORNING_END = 640, BT_TAIL_START = 880, BT_PM_END = 900;
const btClamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
function bjMinutes() { const d = bjNow(); return d.getUTCHours() * 60 + d.getUTCMinutes(); }
function btClockText() { return bjNow().toISOString().slice(11, 19); }
function bjHM(ts) { return ts ? new Date(ts + 8 * 3600 * 1000).toISOString().slice(11, 16) : '--'; }

function btWindow() {
  const day = bjNow().getUTCDay(), t = bjMinutes();
  if (day === 0 || day === 6) return { key: 'holiday', open: false, label: '休市', span: '--', desc: '非交易日，监控窗口不开放' };
  if (t >= BT_AM_START && t < BT_MORNING_END) return { key: 'morning', open: true, label: '上午窗口', span: '09:30–10:40', desc: '开盘后至 10:40，回踩窗口开放' };
  if (t >= BT_TAIL_START && t < BT_PM_END) return { key: 'tail', open: true, label: '尾盘窗口', span: '14:40–15:00', desc: '尾盘 14:40 之后，回踩窗口开放' };
  if (t >= 540 && t < BT_AM_START) return { key: 'auction', open: false, label: '集合竞价', span: '--', desc: '尚未开盘，09:30 起进入上午窗口' };
  if (t >= BT_MORNING_END && t < 690) return { key: 'gap', open: false, label: '非窗口时段', span: '--', desc: '10:40 之后至午休，非买入窗口' };
  if (t >= 690 && t < 780) return { key: 'lunch', open: false, label: '午间休市', span: '--', desc: '午休时段，窗口不开放' };
  if (t >= 780 && t < BT_TAIL_START) return { key: 'gap', open: false, label: '非窗口时段', span: '--', desc: '午后至 14:40 前，非买入窗口' };
  if (t >= BT_PM_END) return { key: 'closed', open: false, label: '已收盘', span: '--', desc: '收盘后窗口不开放，下方为当日分时回放' };
  return { key: 'closed', open: false, label: '未开盘', span: '--', desc: '盘前时段，窗口不开放' };
}

// 由腾讯分时累计成交额 / 累计成交量还原分时均价线；异常点回退为成交量加权均价
function btVwapSeries(points) {
  let cumVol = 0, pv = 0;
  return points.map((p) => {
    const price = num(p.price, 0);
    const v = Math.max(0, num(p.volume, 0));
    cumVol += v;
    pv += price * v;
    const amt = num(p.amount, 0);
    const byAmt = (cumVol > 0 && amt > 0) ? amt / (cumVol * 100) : 0;
    const okAmt = byAmt > 0 && price > 0 && Math.abs(byAmt / price - 1) < 0.35;
    const vwap = okAmt ? byAmt : (cumVol > 0 ? pv / cumVol : price);
    return {
      hhmm: p.hhmm, price, volume: v, amount: amt, cumVol, vwap,
      dev: vwap > 0 ? (price / vwap - 1) * 100 : 0, src: okAmt ? 'amount' : 'vol'
    };
  });
}

function btPullback(series, cfg) {
  const n = series.length;
  if (n < 15) return { key: 'nodata', pass: false, label: '分时数据不足', desc: '有效分时点 ' + n + ' 个，至少需 15 个', touch: null, dev: 0, touchPct: cfg.touchPct, breakPct: 0 };
  const look = Math.min(n, 45), from = n - look, seg = series.slice(from);
  const touchPct = cfg.touchPct;
  const gapPct = Math.max(0.3, touchPct * 1.6);
  const breakPct = Math.max(0.4, touchPct * 1.5);
  let touch = null;
  for (let i = 1; i < seg.length; i++) {
    const cur = seg[i], prev = seg[i - 1];
    if (cur.dev > touchPct || cur.dev < -breakPct) continue;
    let above = false;
    for (let j = Math.max(0, i - 20); j < i; j++) { if (seg[j].dev >= gapPct) { above = true; break; } }
    if (!above || prev.dev <= cur.dev) continue;
    const w = seg.slice(Math.max(0, i - 20), i);
    const avgVol = w.length ? w.reduce((a, x) => a + x.volume, 0) / w.length : 0;
    touch = {
      i, seriesIdx: from + i, hhmm: cur.hhmm, price: cur.price, vwap: cur.vwap, dev: cur.dev,
      shrink: avgVol > 0 ? cur.volume <= avgVol * 1.2 : false,
      volRatio: avgVol > 0 ? +(cur.volume / avgVol).toFixed(2) : null
    };
  }
  const last = series[n - 1];
  const age = touch ? (seg.length - 1 - touch.i) : 999;
  const broke = last.dev < -breakPct;
  const alive = !!touch && age <= 15;
  const reclaimed = alive && last.dev > 0.05;
  const base = { touch, age, dev: last.dev, gapPct, breakPct, touchPct };
  const hm = (s) => s.slice(0, 2) + ':' + s.slice(2);
  if (broke) return { ...base, key: 'broke', pass: false, label: '已跌破均线', desc: '现价低于分时均价 ' + fmt(Math.abs(last.dev)) + '%，破位不介入' };
  if (alive && reclaimed) return { ...base, key: 'hit', pass: true, label: '回踩企稳', desc: hm(touch.hhmm) + ' 回踩均价后重新站上，偏离 +' + fmt(last.dev) + '%' };
  if (alive) return { ...base, key: 'touch', pass: true, label: '正在回踩', desc: hm(touch.hhmm) + ' 贴近分时均价，尚未明显破位' };
  if (touch) return { ...base, key: 'expired', pass: false, label: '回踩信号已过期', desc: '最近一次回踩在 ' + age + ' 分钟前，超出 15 分钟有效窗口' };
  if (last.dev >= gapPct) return { ...base, key: 'wait', pass: false, label: '等待回踩', desc: '现价高于均价 ' + fmt(last.dev) + '%，尚未回踩至均线附近' };
  return { ...base, key: 'weak', pass: false, label: '均线附近震荡', desc: '缺少「上方运行后回落」的回踩形态，暂不触发' };
}

function btPlan(series, cfg) {
  const last = series[series.length - 1];
  const buy = +last.price.toFixed(2);
  const vwap = +last.vwap.toFixed(2);
  const hi = +Math.max(...series.map((x) => x.price)).toFixed(2);
  const lo = +Math.min(...series.map((x) => x.price)).toFixed(2);
  const stop = +(Math.min(vwap, buy) * (1 - cfg.stopPct / 100)).toFixed(2);
  const risk = Math.max(0.01, buy - stop);
  const takeRR = +(buy + risk * cfg.rr).toFixed(2);
  const first = hi > buy * 1.002 ? hi : null;
  const take = first && first < takeRR ? first : takeRR;
  return {
    buy, stop, take, takeRR, first, vwap, hi, lo,
    dev: +last.dev.toFixed(2), limitRef: +(vwap * 1.001).toFixed(2),
    riskPct: +(risk / buy * 100).toFixed(2),
    rewardPct: +((take - buy) / buy * 100).toFixed(2),
    rrReal: +((take - buy) / risk).toFixed(2),
    fallbackCount: series.filter((x) => x.src === 'vol').length
  };
}

function btSpark(series, touch) {
  const cap = 120, from = Math.max(0, series.length - cap);
  const pts = series.slice(from);
  if (pts.length < 2) return '';
  const W = 280, H = 74, P = 5;
  const vals = [];
  pts.forEach((p) => { vals.push(p.price, p.vwap); });
  let lo = Math.min(...vals), hi = Math.max(...vals);
  if (hi - lo < 0.02) { lo -= 0.01; hi += 0.01; }
  const pad = (hi - lo) * 0.08; lo -= pad; hi += pad;
  const X = (i) => P + i * (W - 2 * P) / (pts.length - 1);
  const Y = (v) => H - P - (v - lo) / (hi - lo) * (H - 2 * P);
  const line = (key) => pts.map((p, i) => (i ? 'L' : 'M') + X(i).toFixed(1) + ' ' + Y(p[key]).toFixed(1)).join(' ');
  const c = pts[pts.length - 1].price >= pts[0].price ? '#e04545' : '#12996b';
  let mark = '';
  if (touch && touch.seriesIdx >= from) {
    const i = touch.seriesIdx - from;
    mark = '<circle cx="' + X(i).toFixed(1) + '" cy="' + Y(pts[i].price).toFixed(1) + '" r="3.4" fill="#d97706" stroke="#fff" stroke-width="1.4" vector-effect="non-scaling-stroke"/>';
  }
  return '<svg viewBox="0 0 ' + W + ' ' + H + '" width="100%" height="100%" preserveAspectRatio="none" role="img" aria-label="分时价格与均价线">' +
    '<path d="' + line('vwap') + '" fill="none" stroke="#d97706" stroke-width="1.4" stroke-dasharray="4 3" vector-effect="non-scaling-stroke"/>' +
    '<path d="' + line('price') + '" fill="none" stroke="' + c + '" stroke-width="1.7" vector-effect="non-scaling-stroke"/>' + mark + '</svg>';
}

async function btMapLimit(items, limit, fn) {
  const out = new Array(items.length);
  let cursor = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (cursor < items.length) {
      const i = cursor++;
      try { out[i] = await fn(items[i]); }
      catch (e) { out[i] = { code: items[i], err: e.message || '请求失败' }; }
    }
  });
  await Promise.all(workers);
  return out;
}

function btScopeCodes() {
  const wl = S.watchlist.map((w) => String(w.code || '').trim()).filter((c) => /^\d{6}$/.test(c));
  if (S.bt.scope === 'picks') return [...new Set((S.picks || []).map((p) => p.code).filter((c) => wl.includes(c)))];
  if (S.bt.scope === 'selected') { const c = S.selectedCode || ''; return wl.includes(c) ? [c] : []; }
  return [...new Set(wl)].slice(0, 20);
}

function btBuildRow(r, win) {
  const q = S.quoteMap[r.code] || {};
  const row = {
    code: r.code, name: findRowName(r.code) || q.f14 || r.code, quote: q,
    err: r.err || '', stale: false, series: null, pull: null, plan: null,
    triggered: false, winOk: false, state: '', reason: ''
  };
  if (r.err || !r.data) { row.state = 'nodata'; row.reason = r.err || '分时数据不可用'; return row; }
  const raw = (r.data.points || []).filter((p) => /^\d{4}$/.test(String(p.hhmm)) && num(p.price, 0) > 0 && String(p.hhmm) <= '1500');
  row.stale = r.data.date !== bjDate();
  S.bt.cache[r.code] = { date: r.data.date, points: raw };
  if (raw.length < 15) { row.state = 'nodata'; row.reason = '当日有效分时点 ' + raw.length + ' 个，不足 15 个'; return row; }
  const series = btVwapSeries(raw);
  const pull = btPullback(series, S.bt);
  const plan = btPlan(series, S.bt);
  Object.assign(row, { series, pull, plan, winOk: win.open && !row.stale, state: pull.key });
  row.triggered = row.winOk && pull.pass;
  return row;
}

function btCommit(rows, win) {
  S.bt.rows = rows;
  const dataOk = rows.filter((r) => r.series).length;
  S.bt.meta = {
    total: rows.length, dataOk, winOpen: win.open,
    pullOk: rows.filter((r) => r.pull && r.pull.pass).length,
    triggered: rows.filter((r) => r.triggered).length,
    stale: rows.filter((r) => r.stale).length, failed: rows.length - dataOk,
    at: Date.now(), window: win, scope: S.bt.scope
  };
  S.bt.lastAt = Date.now();
  S.bt.err = '';
  renderBuyTiming();
}

async function runBuyTiming(force = false) {
  if (S.bt.busy) { if (force) toast('正在检测中，请稍候'); return; }
  S.bt.busy = true;
  const btn = $('#btRefreshBtn');
  if (btn) { btn.disabled = true; btn.textContent = '检测中…'; }
  try {
    const codes = btScopeCodes(), win = btWindow();
    if (!codes.length) { S.bt.cache = {}; btCommit([], win); return; }
    const results = await btMapLimit(codes, 4, async (code) => {
      try { return { code, data: await withTimeout(fetchIntraday(code), 9000) }; }
      catch (e) { return { code, err: e.message || '分时接口请求失败' }; }
    });
    S.bt.cache = {};
    btCommit(results.map((r) => btBuildRow(r, win)), win);
  } catch (e) {
    S.bt.err = e.message || '买入时机检测失败';
    renderBuyTiming();
  } finally {
    S.bt.busy = false;
    if (btn) { btn.disabled = false; btn.textContent = '↻ 立即检测'; }
  }
}

// 参数变化：复用已缓存的当日分时，只重算判定与价位，不重复请求接口
function btRecalc() {
  const win = btWindow(), keys = Object.keys(S.bt.cache || {});
  if (!keys.length) { runBuyTiming(true); return; }
  btCommit(keys.map((code) => btBuildRow({ code, data: S.bt.cache[code] }, win)), win);
}

function btReasonRows(r) {
  const win = S.bt.meta ? S.bt.meta.window : btWindow();
  const pu = r.pull, p = r.plan;
  const ok = (b) => b ? '<span class="bt-ok">✓</span>' : '<span class="bt-no">·</span>';
  const rows = [];
  rows.push([ok(r.winOk), '时间窗口', r.winOk
    ? '当前处于' + win.label + '（' + win.span + '），窗口开放'
    : '当前为「' + win.label + '」，仅 09:30–10:40 与 14:40–15:00 开放' + (r.stale ? '；且分时非当日数据' : '')]);
  if (pu) {
    rows.push([ok(true), '分时均线', '均价线 = 累计成交额 ÷（累计成交量×100）；现价 ' + fmt(p.buy) + '，均价 ' + fmt(p.vwap) + '，偏离 ' + fmtPct(p.dev) + (p.fallbackCount ? '（' + p.fallbackCount + ' 个点按量加权估算）' : '')]);
    rows.push([ok(pu.pass), '回踩形态', pu.desc]);
    rows.push([ok(pu.pass), '破位检查', pu.key === 'broke'
      ? '现价已跌破均价 ' + fmt(Math.abs(pu.dev)) + '%，超过破位阈值 ' + fmt(pu.breakPct) + '%'
      : '未跌破均价（破位阈值 ' + fmt(pu.breakPct) + '%），回踩容差 ±' + fmt(pu.touchPct) + '%']);
    if (pu.touch) rows.push([ok(true), '回踩量能', pu.touch.shrink
      ? '回踩分钟量约为前 20 分钟均量 ' + fmt(pu.touch.volRatio) + ' 倍，属缩量回踩'
      : '回踩分钟量为前 20 分钟均量 ' + fmt(pu.touch.volRatio) + ' 倍，未见明显缩量']);
  }
  rows.push([ok(true), '价位口径', '买入=现价；止损=min(均价,现价)×(1−' + fmt(S.bt.stopPct, 1) + '%)；止盈=' +
    (p.first && p.first < p.takeRR ? '先取日内前高，第二目标 ' + fmt(p.takeRR) : '现价+风险×' + fmt(S.bt.rr, 1)) +
    '；实际盈亏比 ' + fmt(p.rrReal) + ':1']);
  return rows.map((x) => '<li class="bt-reason">' + x[0] + '<span class="bt-label">' + x[1] + '</span><span>' + esc(x[2]) + '</span></li>').join('');
}

function btRowHtml(r) {
  const q = r.quote || {};
  const pct = r.plan ? (isFinite(num(q.f3, NaN)) ? num(q.f3) : (q.f18 ? (r.plan.buy / q.f18 - 1) * 100 : null)) : null;
  const cls = sgn(pct);
  const win = S.bt.meta ? S.bt.meta.window : btWindow();
  const tags = ['<span class="bt-tag ' + (r.winOk ? 'on' : '') + '">' + win.label + (r.winOk ? ' · 开放' : ' · 未开放') + '</span>'];
  if (r.pull) tags.push('<span class="bt-tag ' + (r.pull.pass ? 'on' : (r.pull.key === 'broke' ? 'warn' : 'info')) + '">' + esc(r.pull.label) + '</span>');
  else tags.push('<span class="bt-tag warn">分时不可用</span>');
  if (r.stale) tags.push('<span class="bt-tag warn">非当日回放</span>');
  if (r.triggered) tags.push('<span class="bt-tag on">✓ 条件满足</span>');
  let body = '';
  if (!r.plan) {
    body = '<div class="bt-empty" style="padding:14px">' + esc(r.reason || '分时数据不可用') + '</div>';
  } else {
    const p = r.plan, pu = r.pull;
    const touchTxt = pu && pu.touch ? pu.touch.hhmm.slice(0, 2) + ':' + pu.touch.hhmm.slice(2) : '--';
    body = '<div class="bt-spark">' + btSpark(r.series, pu && pu.touch) + '</div>' +
      '<div class="bt-spark-legend"><span><i style="background:#e04545"></i>分时价格</span><span><i style="background:#d97706"></i>分时均价 VWAP</span><span>回踩点标橙点</span></div>' +
      '<div class="bt-metrics">' +
        '<div class="bt-metric"><span>分时均价</span><b>' + fmt(p.vwap) + '</b></div>' +
        '<div class="bt-metric"><span>现价偏离</span><b class="' + sgn(p.dev) + '">' + fmtPct(p.dev) + '</b></div>' +
        '<div class="bt-metric"><span>日内高 / 低</span><b>' + fmt(p.hi) + ' / ' + fmt(p.lo) + '</b></div>' +
        '<div class="bt-metric"><span>最近回踩</span><b>' + touchTxt + '</b></div>' +
      '</div>' +
      '<div class="bt-prices ' + (r.triggered ? '' : 'plan') + '">' +
        '<div class="bt-price buy"><span>买入价（现价）</span><b>' + fmt(p.buy) + '</b><em>回踩挂单参考 ' + fmt(p.limitRef) + '</em></div>' +
        '<div class="bt-price stop"><span>止损价</span><b>' + fmt(p.stop) + '</b><em>均价下方 ' + fmt(S.bt.stopPct, 1) + '% · 风险 ' + fmt(p.riskPct) + '%</em></div>' +
        '<div class="bt-price take"><span>止盈价</span><b>' + fmt(p.take) + '</b><em>' + (p.first && p.first < p.takeRR ? '第一目标前高 · 第二 ' + fmt(p.takeRR) : '按 ' + fmt(S.bt.rr, 1) + ':1 盈亏比') + '</em></div>' +
      '</div>' +
      (r.triggered ? '' : '<div class="bt-plan-note">⚠ 条件未全部满足，上方为「若触发时」的预案参考价，不是当前买入建议。</div>') +
      '<ul class="bt-reasons">' + btReasonRows(r) + '</ul>' +
      '<div class="bt-actions"><button data-bt-kline="' + esc(r.code) + '" data-bt-name="' + esc(r.name) + '">看 K 线</button>' +
      '<button data-bt-fill="' + esc(r.code) + '" data-bt-price="' + p.buy + '">填入买单</button></div>';
  }
  return '<div class="bt-item ' + (r.triggered ? 'hit' : (r.pull && r.pull.key === 'broke' ? 'broke' : '')) + '">' +
    '<div class="bt-top"><div><div class="bt-name">' + esc(r.name) + '</div><div class="bt-code">' + esc(r.code) + '</div></div>' +
    '<div class="bt-last"><b class="' + cls + '">' + (r.plan ? fmt(r.plan.buy) : '--') + '</b><span class="' + cls + '">' + fmtPct(pct) + '</span></div></div>' +
    '<div class="bt-tags">' + tags.join('') + '</div>' + body + '</div>';
}

function btClockTick() {
  const win = btWindow(), c = $('#btClock');
  if (c) c.textContent = btClockText();
  const l = $('#btWindowLabel');
  if (l) { l.textContent = win.label + (win.open ? ' · ' + win.span : ''); l.className = win.open ? 'on' : 'off'; }
  const d = $('#btWindowDesc'); if (d) d.textContent = win.desc;
  const meta = $('#btAutoMeta');
  if (meta) {
    if (!S.bt.auto) meta.textContent = '已暂停自动监控';
    else if (!marketStatus().trading) meta.textContent = '休市暂不请求 · 下次唤醒 ' + bjHM(S.bt.nextAt);
    else meta.textContent = '上次 ' + bjHM(S.bt.lastAt) + ' · 下次 ' + bjHM(S.bt.nextAt) + ' · 每 ' + S.bt.intervalMin + ' 分钟';
  }
}

function renderBuyTiming() {
  btClockTick();
  const meta = S.bt.meta || { window: btWindow(), total: 0, dataOk: 0, winOpen: false, pullOk: 0, triggered: 0, stale: 0, failed: 0, scope: S.bt.scope };
  const badge = $('#btBadge');
  if (badge) {
    badge.textContent = meta.triggered ? meta.triggered + ' 只触发'
      : (meta.winOpen ? '窗口开放 · 等待回踩' : (meta.total ? '窗口未开放 · 已扫描 ' + meta.total + ' 只' : '等待数据'));
    badge.className = 'bt-badge ' + (meta.triggered ? 'on' : (meta.winOpen ? 'idle' : ''));
  }
  const funnel = $('#btFunnel');
  if (funnel) funnel.innerHTML = [
    '监控 <b>' + meta.total + '</b> 只', '分时可用 <b>' + meta.dataOk + '</b>',
    '窗口' + (meta.winOpen ? '开放' : '关闭'), '回踩成立 <b>' + meta.pullOk + '</b>',
    '给出建议 <b>' + meta.triggered + '</b>',
    meta.stale ? '回放数据 ' + meta.stale : null, meta.failed ? '获取失败 ' + meta.failed : null
  ].filter(Boolean).map((t, i) => '<span class="' + (i === 4 && meta.triggered ? 'hit' : '') + '">' + t + '</span>').join('');
  const box = $('#btList');
  if (box) {
    box.innerHTML = S.bt.rows.length ? S.bt.rows.map(btRowHtml).join('')
      : '<div class="bt-empty">' + esc(S.bt.err || (meta.scope === 'picks'
        ? '个股精选暂无入选股票，请先在总览运行筛选或切换监控范围'
        : meta.scope === 'selected' ? '尚未在总览选中股票，请切换监控范围' : '自选股为空，请先添加自选股')) + '</div>';
  }
  const foot = $('#btFoot');
  if (foot) foot.textContent = '口径说明：分时均价线（VWAP）取自腾讯分时「累计成交额 ÷（累计成交量×100）」，单位元/股；回踩判定为「价格先在均线上方运行、随后向下贴近至 ±容差、且未跌破破位阈值」。买入 / 止损 / 止盈仅基于当日分时结构量化推算，不含基本面、消息面与个股流动性判断；窗口外或非当日分时一律只作回放预案。' + DISCLAIMER;
}

function btLoadCfg() {
  try {
    const o = JSON.parse(localStorage.getItem(BT_CFG_KEY) || '{}');
    S.bt.auto = o.auto !== false;
    S.bt.intervalMin = btClamp(num(o.intervalMin, 1), 1, 10);
    S.bt.scope = ['watchlist', 'picks', 'selected'].indexOf(o.scope) >= 0 ? o.scope : 'watchlist';
    S.bt.touchPct = btClamp(num(o.touchPct, 0.25), 0.1, 1);
    S.bt.stopPct = btClamp(num(o.stopPct, 1), 0.3, 5);
    S.bt.rr = btClamp(num(o.rr, 2), 1, 5);
  } catch (e) { /* 配置不可用时使用默认值 */ }
  const set = (sel, v) => { const el = $(sel); if (el) el.value = String(v); };
  const cb = $('#btAuto'); if (cb) cb.checked = S.bt.auto;
  set('#btInterval', S.bt.intervalMin); set('#btScope', S.bt.scope);
  set('#btTouchPct', S.bt.touchPct); set('#btStopPct', S.bt.stopPct); set('#btRR', S.bt.rr);
}
function btSaveCfg() {
  try {
    localStorage.setItem(BT_CFG_KEY, JSON.stringify({
      auto: S.bt.auto, intervalMin: S.bt.intervalMin, scope: S.bt.scope,
      touchPct: S.bt.touchPct, stopPct: S.bt.stopPct, rr: S.bt.rr
    }));
  } catch (e) { /* 隐私模式下忽略 */ }
}
function scheduleBt() {
  clearTimeout(S.bt.timer);
  const tick = async () => {
    if (S.session && S.bt.auto && marketStatus().trading && !S.bt.busy) await runBuyTiming(false).catch(() => {});
    const mins = marketStatus().trading ? btClamp(num(S.bt.intervalMin, 1), 1, 10) : 5;
    S.bt.nextAt = Date.now() + mins * 60000;
    S.bt.timer = setTimeout(tick, mins * 60000);
    btClockTick();
  };
  const first = marketStatus().trading ? btClamp(num(S.bt.intervalMin, 1), 1, 10) : 5;
  S.bt.nextAt = Date.now() + first * 60000;
  S.bt.timer = setTimeout(tick, first * 60000);
  btClockTick();
}
function startBtClock() { clearInterval(S.bt.clockTimer); S.bt.clockTimer = setInterval(btClockTick, 1000); }

/* ---- 买入时机事件 ---- */
btLoadCfg();
startBtClock();
btClockTick();
$('#btRefreshBtn').addEventListener('click', () => runBuyTiming(true));
$('#btAuto').addEventListener('change', (e) => {
  S.bt.auto = e.target.checked; btSaveCfg(); scheduleBt();
  toast(S.bt.auto ? '买入时机自动监控已开启' : '买入时机自动监控已暂停');
});
$('#btInterval').addEventListener('change', (e) => {
  S.bt.intervalMin = btClamp(num(e.target.value, 1), 1, 10);
  btSaveCfg(); scheduleBt(); toast('检测间隔已设为每 ' + S.bt.intervalMin + ' 分钟');
});
$('#btScope').addEventListener('change', (e) => {
  S.bt.scope = e.target.value; btSaveCfg(); runBuyTiming(true);
});
['#btTouchPct', '#btStopPct', '#btRR'].forEach((sel) => {
  $(sel).addEventListener('change', (e) => {
    if (sel === '#btTouchPct') S.bt.touchPct = btClamp(num(e.target.value, 0.25), 0.1, 1);
    if (sel === '#btStopPct') S.bt.stopPct = btClamp(num(e.target.value, 1), 0.3, 5);
    if (sel === '#btRR') S.bt.rr = btClamp(num(e.target.value, 2), 1, 5);
    btSaveCfg(); btRecalc();
  });
});
$('#btList').addEventListener('click', (e) => {
  const k = e.target.closest('[data-bt-kline]');
  if (k) { openKlineModal(k.dataset.btKline, k.dataset.btName || k.dataset.btKline); return; }
  const f = e.target.closest('[data-bt-fill]');
  if (!f) return;
  const code = f.dataset.btFill, price = f.dataset.btPrice;
  $('#tradeSide').value = 'buy';
  $('#tradeCode').value = code;
  $('#tradePrice').value = price;
  const tp = $('#tradePick'); if (tp) tp.value = code;
  updateTradePreview();
  const el = $('#tradeCode'); if (el && el.scrollIntoView) el.scrollIntoView({ behavior: 'smooth', block: 'center' });
  toast('已将 ' + code + ' 按 ' + fmt(price) + ' 元填入买单，请核对数量与时间后保存');
});

/* ---- 录入辅助：自选股选码、可用持仓、卖出收益预估 ---- */
function fillTradePick() {
  const sel = $('#tradePick');
  if (!sel) return;
  const cur = sel.value;
  sel.innerHTML = '<option value="">从自选股快速填入代码…</option>' +
    S.watchlist.map((w) => '<option value="' + esc(w.code) + '">' + esc(w.name || w.code) + ' · ' + esc(w.code) + '</option>').join('');
  sel.value = cur && S.watchlist.some((w) => w.code === cur) ? cur : '';
}
function currentAvail(code) {
  const p = computeTrades(S.trades).positions[code];
  return p ? p.qty : 0;
}
function draftSellPnl() {
  const code = $('#tradeCode').value.trim();
  const price = num($('#tradePrice').value), qty = num($('#tradeQty').value), fee = num($('#tradeFee').value);
  if (!/^\d{6}$/.test(code) || price <= 0 || qty <= 0) return null;
  const timeVal = $('#tradeTime').value;
  const trade_time = timeVal ? new Date(timeVal).toISOString() : new Date().toISOString();
  const rows = computeTrades([...S.trades, { code, side: 'sell', price, quantity: qty, fee, trade_time, _draft: true }]).rows;
  const d = rows.find((r) => r._draft);
  return d ? { pnl: d.realized, oversold: d.oversold } : null;
}
function updateTradePreview() {
  const box = $('#tradePreview');
  if (!box) return;
  const side = $('#tradeSide').value, code = $('#tradeCode').value.trim();
  const price = num($('#tradePrice').value), qty = num($('#tradeQty').value);
  const nameLabel = $('#tradePickName');
  const matched = /^\d{6}$/.test(code) ? findRowName(code) : '';
  if (nameLabel) nameLabel.textContent = /^\d{6}$/.test(code) ? (matched ? '已选：' + matched : '代码中未匹配到自选股名称') : '';
  if (side !== 'sell') {
    box.innerHTML = '<span class="muted">买入' + (qty > 0 ? ' ' + fmt(qty, 0) + ' 股' : '') +
      ' · 预计金额 <b>' + (qty > 0 && price > 0 ? amt(price * qty) : '--') + '</b>' +
      (price > 0 && qty > 0 ? ' <span class="muted small">（未含费用）</span>' : '') + '</span>';
    box.classList.remove('hidden');
    return;
  }
  const avail = /^\d{6}$/.test(code) ? currentAvail(code) : null;
  const d = draftSellPnl();
  const over = avail !== null && qty > avail + 1e-6;
  let html = '<div>可用持仓 <b>' + (avail === null ? '--' : fmt(avail, 0) + ' 股') + '</b>' + (matched ? ' · ' + esc(matched) : '') + '</div>';
  if (over) html += '<div class="tp-warn">⚠ 卖出数量超过可用持仓 ' + fmt(qty - avail, 0) + ' 股，保存会被拦截，请核对</div>';
  else if (d && d.pnl !== null && qty > 0 && price > 0) html += '<div>预估已实现收益 <b class="' + sgn(d.pnl) + '">' + amt(d.pnl) + '</b> <span class="muted small">（FIFO 试算，含本次费用）</span></div>';
  else if (qty > 0) html += '<div class="muted">填写价格与数量后显示预估收益</div>';
  box.innerHTML = html;
  box.classList.remove('hidden');
}
['#tradeSide', '#tradeCode', '#tradePrice', '#tradeQty', '#tradeFee', '#tradeTime'].forEach((sel) => {
  const el = $(sel);
  if (el) { el.addEventListener('input', updateTradePreview); el.addEventListener('change', updateTradePreview); }
});
$('#tradePick').addEventListener('change', (e) => {
  if (e.target.value) { $('#tradeCode').value = e.target.value; updateTradePreview(); }
});
['#tradeFilterCode', '#tradeFilterSide', '#tradeFilterKey'].forEach((sel) => {
  const el = $(sel);
  if (el) { el.addEventListener('change', renderTrades); if (sel === '#tradeFilterKey') el.addEventListener('input', renderTrades); }
});
if ($('#tradeTime') && !$('#tradeTime').value) $('#tradeTime').value = bjNow().toISOString().slice(0, 16);
$('#tradesTable').addEventListener('click', async (e) => {
  const id = e.target.dataset.deltrade;
  if (!id) return;
  if (!window.confirm('确认删除这笔交易？删除后将按剩余记录重新按 FIFO 计算收益。')) return;
  const r = await cloud.database.from('trades').delete().eq('id', id).select();
  if (r.error) toast('删除失败：' + r.error.message); else { toast('已删除'); await loadAll(); renderExitTable(); }
});
$('#addTradeBtn').addEventListener('click', async () => {
  const side = $('#tradeSide').value, code = $('#tradeCode').value.trim();
  const price = num($('#tradePrice').value), qty = num($('#tradeQty').value), fee = num($('#tradeFee').value);
  const timeVal = $('#tradeTime').value;
  if (!/^\d{6}$/.test(code) || price <= 0 || qty <= 0) { hint('#tradeHint', '请填写有效的代码、价格和数量', false); return; }
  if (side === 'sell') {
    const avail = currentAvail(code);
    if (qty > avail + 1e-6) { hint('#tradeHint', '卖出 ' + fmt(qty, 0) + ' 股超过可用持仓 ' + fmt(avail, 0) + ' 股，请先核对买入记录（超额卖出无法计入收益）', false); return; }
  }
  const trade_time = timeVal ? new Date(timeVal).toISOString() : new Date().toISOString();
  const preview = computeTrades(S.trades);
  let realized = 0;
  if (side === 'sell') {
    const rows = computeTrades([...S.trades, { code, side, price, quantity: qty, fee, trade_time }]).rows;
    const last = rows[rows.length - 1];
    realized = last && last.realized !== null ? last.realized : 0;
  }
  const r = await cloud.database.from('trades').insert({ code, name: findRowName(code) || null, side, price, quantity: qty, fee, trade_time, realized_pnl: realized, note: $('#tradeNote').value.trim() }).select();
  if (r.error) { hint('#tradeHint', '保存失败：' + r.error.message, false); return; }
  hint('#tradeHint', '交易已记录' + (side === 'sell' ? '，本次已实现收益 ' + amt(realized) : ''), true);
  $('#tradePrice').value = ''; $('#tradeQty').value = ''; $('#tradeNote').value = '';
  await loadAll(); renderExitTable();
  if (!preview.positions[code]) refreshMarket();
});
$('#exportTradesBtn').addEventListener('click', () => {
  const { rows } = computeTrades(S.trades);
  const csv = ['时间,代码,名称,方向,价格,数量,费用,已实现收益,备注'].concat(rows.map((r) => [
    new Date(r.trade_time).toLocaleString('zh-CN', { hour12: false }), r.code, r.name || '', r.side === 'buy' ? '买入' : '卖出',
    r.price, r.quantity, r.fee, r.realized === null ? '' : r.realized.toFixed(2), (r.note || '').replace(/,/g, '，')
  ].join(','))).join('\n');
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob(['\ufeff' + csv], { type: 'text/csv;charset=utf-8' }));
  a.download = '交易记录_' + bjDate() + '.csv';
  a.click();
  URL.revokeObjectURL(a.href);
});
$('#exportTradeSummaryBtn').addEventListener('click', () => {
  const { rows, positions } = computeTrades(S.trades);
  const a = tradeAnalytics(rows, positions);
  const lines = [
    '指标,数值',
    '已实现盈亏(元),' + a.realized.toFixed(2),
    '浮动盈亏(元),' + (a.floatTotal === null ? '' : a.floatTotal.toFixed(2)),
    '持仓市值(元),' + (a.mktValue === null ? '' : a.mktValue.toFixed(2)),
    '平仓笔数,' + a.sells,
    '盈利笔数,' + a.wins,
    '胜率(%),' + (a.winRate === null ? '' : a.winRate.toFixed(1)),
    '盈亏比,' + (a.plRatio === null ? '' : a.plRatio.toFixed(2)),
    '平均持仓天数,' + (a.avgHoldDays === null ? '' : a.avgHoldDays.toFixed(1)),
    '累计收益最大回撤(元),' + a.maxDrawdown.toFixed(2),
    '累计投入本金(元),' + a.invested.toFixed(2),
    '累计费用(元),' + a.fees.toFixed(2),
    '',
    '个股累计已实现盈亏',
    '代码,名称,已实现盈亏(元)'
  ].concat(Object.keys(a.byCode).sort().map((c) => [c, (findRowName(c) || c).replace(/,/g, '，'), a.byCode[c].toFixed(2)].join(',')));
  const link = document.createElement('a');
  link.href = URL.createObjectURL(new Blob(['\ufeff' + lines.join('\n')], { type: 'text/csv;charset=utf-8' }));
  link.download = '收益汇总_' + bjDate() + '.csv';
  link.click();
  URL.revokeObjectURL(link.href);
});
$('#saveSettingsBtn').addEventListener('click', async () => {
  S.settings = {
    ...S.settings,
    alertPct: num($('#setAlertPct').value, 4), volRatio: num($('#setVolRatio').value, 2),
    flowThreshold: num($('#setFlowThreshold').value, 5000), refreshSec: num($('#setRefreshSec').value, 30),
    autoSnapshot: $('#setAutoSnapshot').checked,
    assistantAuto: $('#setAssistantAuto').value === '1',
    assistantInterval: clamp(num($('#setAssistantInterval').value, 15), 5, 120)
  };
  const r = await cloud.database.from('user_settings').upsert({ key: 'prefs', value: S.settings }, { onConflict: 'owner_id,key' });
  hint('#settingsHint', r.error ? '保存失败：' + r.error.message : '已保存', !r.error);
  clearInterval(S.refreshTimer);
  S.refreshTimer = setInterval(refreshMarket, Math.max(10, S.refreshSec) * 1000);
  renderAssistantControls();
  scheduleAssistant();
  scheduleIntel();
  renderIntelStatus();
  renderAlerts();
});
$('#flowStockSelect').addEventListener('change', (e) => { if (e.target.value) selectStock(e.target.value); });
$('#flowRefreshBtn').addEventListener('click', async (e) => {
  const btn = e.currentTarget;
  if (!S.selectedCode) { toast('请先在下拉框选择一只股票'); return; }
  btn.disabled = true; btn.textContent = '刷新中…';
  try {
    await loadFlowDbCache(); // 同步最新的库内快照
    await loadFlow(S.selectedCode, { force: true });
    toast('资金数据已刷新');
  } catch (err) { toast('刷新失败：' + (err.message || '请重试')); }
  finally { btn.disabled = false; btn.textContent = '↻ 刷新资金'; }
});
$('#aiStockSelect').addEventListener('change', () => { S.conversationId = null; S.chatHistory = []; });
$('#newsFilter').addEventListener('change', renderNews);

/* ---------------- 启动 ---------------- */
(async function boot() {
  try {
    const { data: session } = await cloud.auth.getSession();
    if (session) await enterApp(session); else $('#loginView').classList.remove('hidden');
  } catch (e) { $('#loginView').classList.remove('hidden'); }
  cloud.auth.onAuthStateChange((event, session) => {
    if (event === 'SIGNED_OUT') {
      clearInterval(S.refreshTimer);
      clearTimeout(S.assistantTimer);
      clearTimeout(S.intelTimer);
      clearTimeout(S.pickTimer);
      clearTimeout(S.bt.timer);
      clearInterval(S.bt.clockTimer);
      if (S.assistantCtrl) S.assistantCtrl.abort();
      $('#appView').classList.add('hidden');
      $('#loginView').classList.remove('hidden');
    }
  });
})();
