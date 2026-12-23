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
const {
  makePracticeBook, normalizePracticeBook, closePosition, openPosition, recordSkip,
  targetCandidates, jstDate
} = require("./practice-book");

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

function makeEmptyClaudeBook(initialCapital) {
  return makePracticeBook(initialCapital, CLAUDE_KEY);
}

function normalizeClaudeBook(book, initialCapital) {
  return normalizePracticeBook(book, initialCapital, CLAUDE_KEY);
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

// 新規の買い。市場時間中にだけ呼ぶこと。戻り値は今回買った銘柄。
//   targets       : その日に固定した買い目標 { code: { name, buy, tp, sl, signal } }
//   thresholdOf   : 目標 → そのモードで買ってよい上限価格
//   categoryOf    : シグナル → 区分名
//   compare       : 候補の優先順（コード2つの比較関数）
//   isTradable    : 検証済みの銘柄か
//   isExDividend  : 今日が権利落ち日で、かつ配当月の銘柄か
//   indexChangePct: 指数の前日比(%)。取れない時は null（見送り判定をしない）
function enterClaudeBook(book, ctx) {
  const { isExDividend, indexChangePct, bottomZone, nowIso, rules = CLAUDE_RULES } = ctx;
  if (!book.startedAt) book.startedAt = nowIso;
  const today = jstDate(nowIso);
  const closedToday = new Set(book.history.filter((h) => jstDate(h.exitAt) === today).map((h) => h.code));

  const bought = [];
  for (const item of targetCandidates(book, ctx, rules)) {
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
    const share = Math.min(rules.maxPositionPct, rules.positionPct * (bottomZone ? rules.bottomZoneBoost : 1));
    const order = openPosition(book, item, rules, share, nowIso);
    if (order) bought.push(order);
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
