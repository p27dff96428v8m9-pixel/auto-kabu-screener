// 実践3口座の開始日は異なるため、3方式が揃った時点の評価額をそれぞれ起点にする。
// 同じ日を起点としたTOPIX連動ETFも参考として残す。
// 推移は1日1点（同じ日の中では最新の値で上書き）。勝敗や平均損益はページ側で決済履歴から数える。

const DUEL_MODES = ["standard", "relax"];
const DAILY_LIMIT = 750; // 約3年分

function isJstWeekend(dateKey) {
  const day = new Date(`${dateKey}T00:00:00Z`).getUTCDay();
  return day === 0 || day === 6;
}

// 元手の設定が変わると口座が作り直されるので、比較も新しい起点から始める。
function updateProgramDuel(obs, { today, nowIso, indexPrice, capital }) {
  if (!obs.duel || typeof obs.duel !== "object") obs.duel = {};
  const index = Number(indexPrice) > 0 ? Number(indexPrice) : null;
  for (const mode of DUEL_MODES) {
    const { practice: grok, claude, codex } = obs.portfolio[mode];
    const values = { grok: grok.equity, claude: claude.equity, codex: codex.equity, index };
    let duel = obs.duel[mode];
    const previousPair = duel?.capital === capital && duel.start && duel.start.codex == null ? duel : null;
    if (!duel || duel.capital !== capital || !duel.start || previousPair || !Array.isArray(duel.daily)) {
      duel = {
        startedAt: nowIso,
        capital,
        start: { ...values },
        heldAtStart: Object.fromEntries(Object.entries({ grok, claude, codex }).map(([key, book]) => [
          key, Object.values(book.positions).filter((p) => p.entryAt !== nowIso).length
        ])),
        ...(previousPair ? { previousPair } : {}),
        daily: []
      };
      obs.duel[mode] = duel;
    }
    if (duel.start.index == null) duel.start.index = index;
    // 土日は値が動かないので点を増やさない（起点の1点目だけは曜日に関係なく残す）
    if (duel.daily.length && isJstWeekend(today)) continue;
    const row = { d: today, ...values };
    const last = duel.daily[duel.daily.length - 1];
    if (last && last.d === today) duel.daily[duel.daily.length - 1] = row;
    else duel.daily.push(row);
    if (duel.daily.length > DAILY_LIMIT) duel.daily.splice(0, duel.daily.length - DAILY_LIMIT);
  }
}

module.exports = { updateProgramDuel };
