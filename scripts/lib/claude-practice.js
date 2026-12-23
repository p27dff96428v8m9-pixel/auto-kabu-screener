// 実践(Claude Code推奨) の売買ルール。
// 「実践(Grok推奨)」と成績を比べるための仮想口座。元手・1銘柄の割合・同時保有数・候補リスト・価格・
// 判定のタイミングは Grok と同じにして、売買の決め方だけを変えている（差＝ルールの差になるように）。
//
//   買う    : 統合買い候補と確認候補が、その日の買い目標（ゆるめはゆるめ基準）以下にある時。スコア順。
//             Grok は観測への新規到達だけを買うが、こちらは毎回その日の目標を見直すので、
//             後から枠が空いた時も、条件を満たしていれば買う。
//   買わない : TOPIX連動ETF(1306)が前日終値から1%以上下げている時 ／ 権利落ち日の配当月銘柄 ／
//             その日に手仕舞った銘柄 ／ 全市場発掘の銘柄（過去データが無く、検証できていないため）
//   利確/損切: 実際の取得値から +5×ATR / -2.5×ATR（Grok は買い目標から +3.5 / -2）
//   建値     : 取得値から +2.5×ATR まで進んだら、損切を取得値に引き上げる
//   底値圏   : 地合いが底値圏の日は1銘柄の割合を2倍にする（評価額の30%まで）
//   期限     : Grok と同じ（既定126日）
//
// 係数は 2017-01〜2026-07 の日足で決め、2026-07〜12 は調整に使っていない（その期間の再現では Grok を
// 上回れなかった）。成績を見て係数を動かすと比較の意味がなくなるので、変える時は比較も最初からやり直す。

const CLAUDE_KEY = "claude";
const HISTORY_LIMIT = 200;
const SKIPPED_LIMIT = 40;
// 買い目標の利確/損切は「買い目標 +3.5×ATR / -2×ATR」で作られているので、その幅からATRを逆算する
const TARGET_ATR_SPAN = 5.5;

const CLAUDE_RULES = {
  label: "実践(Claude Code推奨)",
  categories: ["統合買い候補", "確認候補"],
  positionPct: 0.15,
  maxPositions: 6,
  minBudget: 10000,
  tpAtr: 5,
  slAtr: 2.5,
  breakevenAtr: 2.5,
  indexDropPct: -1,
  bottomZoneBoost: 2,
  maxPositionPct: 0.3,
  holdLimitDays: 126
};

function jstDate(iso) {
  const t = Date.parse(iso);
  return Number.isFinite(t) ? new Date(t + 9 * 3600 * 1000).toISOString().slice(0, 10) : null;
}

function round2(n) {
  return Number(Number(n).toFixed(2));
}

function makeEmptyClaudeBook(initialCapital) {
  return {
    initialCapital,
    cash: initialCapital,
    positions: {},
    history: [],
    skipped: [],
    realizedPnl: 0,
    startedAt: null,
    tpCount: 0,
    slCount: 0,
    breakevenCount: 0,
    timeoutCount: 0,
    positionValue: 0,
    unrealizedPnl: 0,
    equity: initialCapital,
    variant: CLAUDE_KEY
  };
}

// 保存データの欠けを補う。初期資金の設定が変わった時は、Grok と同じくその口座を作り直す。
function normalizeClaudeBook(book, initialCapital) {
  const empty = makeEmptyClaudeBook(initialCapital);
  if (!book || typeof book !== "object" || Number(book.initialCapital) !== initialCapital) return empty;
  for (const key of ["positions"]) if (!book[key] || typeof book[key] !== "object") book[key] = {};
  for (const key of ["history", "skipped"]) if (!Array.isArray(book[key])) book[key] = [];
  for (const key of ["cash", "realizedPnl", "tpCount", "slCount", "breakevenCount", "timeoutCount", "equity"]) {
    if (!Number.isFinite(Number(book[key]))) book[key] = empty[key];
  }
  book.variant = CLAUDE_KEY;
  return book;
}

function closePosition(book, code, exitType, exitPrice, nowIso) {
  const pos = book.positions[code];
  const proceeds = Math.round(Number(pos.shares) * exitPrice);
  const pnl = proceeds - Number(pos.investedAmount);
  book.cash = Math.round(Number(book.cash) + proceeds);
  book.realizedPnl = Math.round(Number(book.realizedPnl) + pnl);
  const counter = { tp: "tpCount", sl: "slCount", breakeven: "breakevenCount", timeout: "timeoutCount" }[exitType];
  book[counter] = (Number(book[counter]) || 0) + 1;
  const record = {
    code,
    name: pos.name || code,
    signal: pos.signal,
    exitType,
    shares: pos.shares,
    investedAmount: pos.investedAmount,
    entryPrice: pos.entryPrice,
    exitPrice,
    proceeds,
    pnl,
    pnlPct: round2((pnl / Number(pos.investedAmount)) * 100),
    entryAt: pos.entryAt,
    exitAt: nowIso
  };
  book.history.unshift(record);
  if (book.history.length > HISTORY_LIMIT) book.history.length = HISTORY_LIMIT;
  delete book.positions[code];
  return record;
}

// 保有銘柄の利確・損切・建値撤退・期限を判定する。戻り値は今回手仕舞った記録。
function settleClaudeBook(book, { priceMap, nowIso, rules = CLAUDE_RULES }) {
  const closed = [];
  for (const [code, pos] of Object.entries(book.positions)) {
    const price = Number(priceMap[code]);
    if (!(price > 0)) continue;
    const entry = Number(pos.entryPrice);
    pos.high = Math.max(Number(pos.high) || entry, price);
    if (pos.high - entry >= rules.breakevenAtr * Number(pos.atr)) pos.breakevenArmed = true;
    let exitType = null;
    if (price >= Number(pos.tp)) exitType = "tp";
    else if (price <= Number(pos.sl)) exitType = "sl";
    else if (pos.breakevenArmed && price <= entry) exitType = "breakeven";
    else if (Date.parse(nowIso) - Date.parse(pos.entryAt) > rules.holdLimitDays * 86400000) exitType = "timeout";
    if (exitType) closed.push(closePosition(book, code, exitType, price, nowIso));
  }
  return closed;
}

// 同じ銘柄・同じ理由の見送りは1日1件だけ残す（毎回の判定で同じ行が並ぶのを防ぐ）
function recordSkip(book, item, reason, nowIso) {
  const today = jstDate(nowIso);
  if (book.skipped.some((s) => s.code === item.code && s.reason === reason && jstDate(s.at) === today)) return;
  book.skipped.unshift({ code: item.code, name: item.name, signal: item.signal, price: item.price, at: nowIso, reason });
  if (book.skipped.length > SKIPPED_LIMIT) book.skipped.length = SKIPPED_LIMIT;
}

// 新規の買い。市場時間中にだけ呼ぶこと。戻り値は今回買った銘柄。
//   targets       : その日に固定した買い目標 { code: { name, buy, tp, sl, signal } }
//   thresholdOf   : 目標 → そのモードで買ってよい上限価格
//   categoryOf    : シグナル → 区分名
//   compare       : 候補の優先順（コード2つの比較関数）
//   isTradable    : 検証済みの銘柄か
//   isExDividend  : 今日が権利落ち日で、かつ配当月の銘柄か
//   indexChangePct: 指数の前日比(%)。取れない時は null（見送り判定をしない）
function enterClaudeBook(book, ctx) {
  const { targets, priceMap, thresholdOf, categoryOf, compare, isTradable, isExDividend, indexChangePct, bottomZone, nowIso, rules = CLAUDE_RULES } = ctx;
  if (!book.startedAt) book.startedAt = nowIso;
  const today = jstDate(nowIso);
  const closedToday = new Set(book.history.filter((h) => jstDate(h.exitAt) === today).map((h) => h.code));

  const candidates = [];
  for (const [code, target] of Object.entries(targets)) {
    if (book.positions[code] || !rules.categories.includes(categoryOf(target.signal)) || !isTradable(code)) continue;
    const price = Number(priceMap[code]);
    const atr = (Number(target.tp) - Number(target.sl)) / TARGET_ATR_SPAN;
    if (!(price > 0) || !(atr > 0) || !(price <= thresholdOf(target))) continue;
    if (price <= Number(target.sl)) continue; // 目標の損切ラインまで崩れている銘柄は押し目とみなさない
    candidates.push({ code, name: target.name || code, signal: target.signal, price, atr });
  }
  candidates.sort((a, b) => compare(a.code, b.code));

  const bought = [];
  for (const item of candidates) {
    if (Number.isFinite(indexChangePct) && indexChangePct <= rules.indexDropPct) {
      recordSkip(book, item, `指数が${Math.abs(rules.indexDropPct)}%以上下げた日`, nowIso);
      continue;
    }
    if (isExDividend(item.code)) {
      recordSkip(book, item, "権利落ち日", nowIso);
      continue;
    }
    if (closedToday.has(item.code)) {
      recordSkip(book, item, "当日に手仕舞い済み", nowIso);
      continue;
    }
    if (Object.keys(book.positions).length >= rules.maxPositions) {
      recordSkip(book, item, `同時保有上限（${rules.maxPositions}件）`, nowIso);
      continue;
    }
    const equity = Number(book.equity);
    const share = Math.min(rules.maxPositionPct, rules.positionPct * (bottomZone ? rules.bottomZoneBoost : 1));
    const budget = Math.floor(Math.min(equity * share, Number(book.cash)));
    if (budget < rules.minBudget) {
      recordSkip(book, item, "資金不足", nowIso);
      continue;
    }
    book.cash = Math.round(Number(book.cash) - budget);
    book.positions[item.code] = {
      name: item.name,
      shares: Number((budget / item.price).toFixed(4)),
      entryPrice: item.price,
      investedAmount: budget,
      signal: item.signal,
      entryAt: nowIso,
      tp: round2(item.price + rules.tpAtr * item.atr),
      sl: round2(item.price - rules.slAtr * item.atr),
      atr: round2(item.atr),
      high: item.price
    };
    bought.push({ code: item.code, name: item.name, price: item.price, cost: budget });
  }
  return bought;
}

module.exports = {
  CLAUDE_KEY,
  CLAUDE_RULES,
  makeEmptyClaudeBook,
  normalizeClaudeBook,
  settleClaudeBook,
  enterClaudeBook
};
