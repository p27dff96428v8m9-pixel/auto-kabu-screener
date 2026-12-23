// 株式分割・併合の補正。
// J-Quants の日足は、分割の権利落ち日の夜に過去の終値まで分割後の水準へ書き換わる。一方、保存してある
// 取得値・利確・損切は分割前のままなので、直さないと 1:2 の分割が「-50%の損切り」として記録される
// （実例: 2026-09-29 三井住友FG 取得6,805円 → 3,357円で損切り扱い）。
//
// 前回の実行で控えた「ある日付の終値」と、いまの履歴にある同じ日付の終値を比べる。過去の終値は
// 分割以外では変わらないので、ずれていればその倍率で保存値を直す。

const MIN_GAP = 0.04; // これ未満のずれは端数処理とみなす
const LOG_LIMIT = 20;

function closeOn(quote, date) {
  const row = ((quote && quote.history) || []).find((r) => r.date === date);
  const close = Number(row && row.close);
  return close > 0 ? close : null;
}

function forEachBook(obs, visit) {
  for (const books of Object.values(obs.portfolio || {})) {
    for (const book of Object.values(books || {})) if (book && book.positions) visit(book);
  }
}

function divide(target, keys, factor) {
  for (const key of keys) {
    if (Number(target[key]) > 0) target[key] = Number((Number(target[key]) / factor).toFixed(2));
  }
}

// 保存済みの目標・観測中の銘柄・全口座の保有を、分割後の水準に直す。戻り値は直した銘柄。
function applySplitAdjustments(obs, quotes, nowIso) {
  const adjusted = [];
  for (const [code, ref] of Object.entries(obs.priceRefs || {})) {
    const now = closeOn(quotes[code], ref.date);
    if (!now || !(Number(ref.close) > 0)) continue;
    const raw = Number(ref.close) / now;
    if (Math.abs(raw - 1) < MIN_GAP) continue;
    const factor = Number(raw.toFixed(raw > 1 ? 2 : 3));

    if (obs.targets[code]) divide(obs.targets[code], ["buy", "price", "tp", "sl"], factor);
    for (const mode of ["standard", "relax"]) {
      for (const item of obs[mode].active) {
        if (String(item.code) === code) divide(item, ["buy", "tp", "sl", "hitPrice"], factor);
      }
    }
    forEachBook(obs, (book) => {
      const pos = book.positions[code];
      if (!pos) return;
      divide(pos, ["entryPrice", "tp", "sl", "atr", "high"], factor);
      pos.shares = Number((Number(pos.shares) * factor).toFixed(4));
    });
    adjusted.push({ code, factor, at: nowIso });
  }
  if (adjusted.length) obs.splitAdjustments = [...adjusted, ...(obs.splitAdjustments || [])].slice(0, LOG_LIMIT);
  return adjusted;
}

// 次回の比較用に、いま追っている銘柄の最新の日足終値を控える。
function rememberPriceRefs(obs, quotes) {
  const codes = new Set(Object.keys(obs.targets));
  for (const mode of ["standard", "relax"]) for (const item of obs[mode].active) codes.add(String(item.code));
  forEachBook(obs, (book) => Object.keys(book.positions).forEach((code) => codes.add(code)));
  const refs = {};
  for (const code of codes) {
    const latest = quotes[code] && quotes[code].latest;
    if (latest && latest.date && Number(latest.close) > 0) refs[code] = { date: latest.date, close: Number(latest.close) };
    else if (obs.priceRefs && obs.priceRefs[code]) refs[code] = obs.priceRefs[code];
  }
  obs.priceRefs = refs;
}

module.exports = { applySplitAdjustments, rememberPriceRefs };
