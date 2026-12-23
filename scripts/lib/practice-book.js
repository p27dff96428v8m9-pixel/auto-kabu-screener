// 観測と別に売買する仮想口座の共通処理。買い条件・配分・決済判断は各プログラムで定義する。
const HISTORY_LIMIT = 200;
const SKIPPED_LIMIT = 40;
// 買い目標の利確/損切は「買い目標 +3.5×ATR / -2×ATR」で作られているので、その幅からATRを逆算する
const TARGET_ATR_SPAN = 5.5;

function jstDate(iso) {
  const t = Date.parse(iso);
  return Number.isFinite(t) ? new Date(t + 9 * 3600 * 1000).toISOString().slice(0, 10) : null;
}

function round2(n) {
  return Number(Number(n).toFixed(2));
}

function makePracticeBook(initialCapital, variant) {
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
    variant
  };
}

// 保存データの欠けを補う。初期資金の設定が変わった時は、Grok と同じくその口座を作り直す。
function normalizePracticeBook(book, initialCapital, variant) {
  const empty = makePracticeBook(initialCapital, variant);
  if (!book || typeof book !== "object" || Number(book.initialCapital) !== initialCapital) return empty;
  for (const key of ["positions"]) if (!book[key] || typeof book[key] !== "object") book[key] = {};
  for (const key of ["history", "skipped"]) if (!Array.isArray(book[key])) book[key] = [];
  for (const key of ["cash", "realizedPnl", "tpCount", "slCount", "breakevenCount", "timeoutCount", "equity"]) {
    if (!Number.isFinite(Number(book[key]))) book[key] = empty[key];
  }
  book.variant = variant;
  return book;
}

function closePosition(book, code, exitType, exitPrice, nowIso) {
  const pos = book.positions[code];
  const proceeds = Math.round(Number(pos.shares) * exitPrice);
  const pnl = proceeds - Number(pos.investedAmount);
  book.cash = Math.round(Number(book.cash) + proceeds);
  book.realizedPnl = Math.round(Number(book.realizedPnl) + pnl);
  const counter = { tp: "tpCount", sl: "slCount", breakeven: "breakevenCount", trail: "trailCount", timeout: "timeoutCount" }[exitType];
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

// 同じ銘柄・同じ理由の見送りは1日1件だけ残す（毎回の判定で同じ行が並ぶのを防ぐ）
function recordSkip(book, item, reason, nowIso) {
  const today = jstDate(nowIso);
  if (book.skipped.some((s) => s.code === item.code && s.reason === reason && jstDate(s.at) === today)) return;
  book.skipped.unshift({ code: item.code, name: item.name, signal: item.signal, price: item.price, at: nowIso, reason });
  if (book.skipped.length > SKIPPED_LIMIT) book.skipped.length = SKIPPED_LIMIT;
}

function targetCandidates(book, { targets, priceMap, thresholdOf, categoryOf, compare, isTradable }, rules) {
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

  return candidates;
}

function openPosition(book, item, rules, share, nowIso) {
  if (Object.keys(book.positions).length >= rules.maxPositions) {
    recordSkip(book, item, `同時保有上限（${rules.maxPositions}件）`, nowIso);
    return null;
  }
  const equity = Number(book.equity);
  const budget = Math.floor(Math.min(equity * share, Number(book.cash)));
  if (budget < rules.minBudget) {
    recordSkip(book, item, "資金不足", nowIso);
    return null;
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
  return { code: item.code, name: item.name, price: item.price, cost: budget };
}

module.exports = {
  makePracticeBook, normalizePracticeBook, closePosition, openPosition, recordSkip,
  targetCandidates, jstDate, round2
};
