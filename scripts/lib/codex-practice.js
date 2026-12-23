// 実践(Codex推奨)。同じ候補・時刻・価格を使い、値幅に応じて投入額と撤退ラインを決める。
// 係数は比較開始時の仮説。損切想定額は目安で、判定間の急落によって実損は大きくなり得る。
const { targetCandidates, openPosition, closePosition, recordSkip, jstDate, round2 } = require("./practice-book");

const CODEX_KEY = "codex";
const CODEX_RULES = {
  label: "実践(Codex推奨)",
  categories: ["統合買い候補"],
  positionPct: 0.15,
  maxPositions: 6,
  minBudget: 10000,
  riskPct: 0.0075,
  tpAtr: 4,
  slAtr: 2,
  trailAtr: 2,
  lossCooldownDays: 14,
  holdLimitDays: 126
};

function enterCodexBook(book, ctx) {
  const { nowIso, rules = CODEX_RULES } = ctx;
  if (!book.startedAt) book.startedAt = nowIso;
  const today = jstDate(nowIso);
  const cutoff = Date.parse(nowIso) - rules.lossCooldownDays * 86400000;
  const bought = [];
  for (const item of targetCandidates(book, ctx, rules)) {
    const { code, price, atr } = item;
    const stopDistance = rules.slAtr * atr;
    if (!(Number(ctx.targets[code].sl) > 0 && round2(atr) > 0 && stopDistance < price)) continue;
    let reason;
    if (ctx.isExDividend(code)) reason = "権利落ち日";
    else if (book.history.some((h) => h.code === code && jstDate(h.exitAt) === today)) reason = "当日に手仕舞い済み";
    else if (book.history.some((h) => h.code === code && h.pnl < 0 && Date.parse(h.exitAt) > cutoff)) {
      reason = `損失後${rules.lossCooldownDays}日間の見送り`;
    }
    if (reason) {
      recordSkip(book, item, reason, nowIso);
      continue;
    }
    // 想定損失 = 投入額 × 損切幅 / 株価。資金の配分上限と想定損失の両方を守る。
    const share = Math.min(rules.positionPct, rules.riskPct * price / stopDistance);
    const order = openPosition(book, item, rules, share, nowIso);
    if (order) bought.push(order);
  }
  return bought;
}

function settleCodexBook(book, { priceMap, nowIso, rules = CODEX_RULES }) {
  const closed = [];
  for (const [code, pos] of Object.entries(book.positions)) {
    const price = Number(priceMap[code]);
    if (!Number.isFinite(price) || price <= 0) continue;
    pos.high = Math.max(Number(pos.high) || pos.entryPrice, price);
    // +2ATRから高値を追う。判定間で逆指値を飛び越えた場合も実際の観測価格で記録する。
    const trail = round2(pos.high - rules.trailAtr * pos.atr);
    if (trail >= pos.entryPrice) pos.sl = Math.max(pos.sl, trail);
    let exitType;
    if (price >= pos.tp) exitType = "tp";
    else if (price <= pos.sl) exitType = pos.sl >= pos.entryPrice ? "trail" : "sl";
    else if (Date.parse(nowIso) - Date.parse(pos.entryAt) > rules.holdLimitDays * 86400000) exitType = "timeout";
    if (exitType) closed.push(closePosition(book, code, exitType, price, nowIso));
  }
  return closed;
}

module.exports = { CODEX_KEY, CODEX_RULES, enterCodexBook, settleCodexBook };
