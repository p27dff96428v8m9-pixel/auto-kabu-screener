// 実践(Grok推奨) と 実践(Claude Code推奨) の成績比較。
// Grok の口座は先に動き始めているので、評価額をそのまま並べても比べられない。比較を始めた時点の
// 評価額を両方とも控え、そこからの増減率で比べる。TOPIX連動ETFも同じ日を起点にした参考として残す。
// 推移は1日1点（同じ日の中では最新の値で上書き）。勝敗や平均損益はページ側で決済履歴から数える。

const DUEL_MODES = ["standard", "relax"];
const DAILY_LIMIT = 750; // 約3年分

function isJstWeekend(dateKey) {
  const day = new Date(`${dateKey}T00:00:00Z`).getUTCDay();
  return day === 0 || day === 6;
}

// capital（両方の元手の設定）が変わると口座が作り直されるので、比較も新しい起点から始める。
function updateProgramDuel(obs, { today, nowIso, indexPrice, capital }) {
  if (!obs.duel || typeof obs.duel !== "object") obs.duel = {};
  const index = Number(indexPrice) > 0 ? Number(indexPrice) : null;
  for (const mode of DUEL_MODES) {
    const grok = obs.portfolio[mode].practice;
    const claude = obs.portfolio[mode].claude;
    let duel = obs.duel[mode];
    if (!duel || duel.capital !== capital || !duel.start || !Array.isArray(duel.daily)) {
      duel = {
        startedAt: nowIso,
        capital,
        start: { grok: grok.equity, claude: claude.equity, index },
        grokHeldAtStart: Object.keys(grok.positions).length,
        daily: []
      };
      obs.duel[mode] = duel;
    }
    if (duel.start.index == null) duel.start.index = index;
    // 土日は値が動かないので点を増やさない（起点の1点目だけは曜日に関係なく残す）
    if (duel.daily.length && isJstWeekend(today)) continue;
    const row = { d: today, grok: grok.equity, claude: claude.equity, index };
    const last = duel.daily[duel.daily.length - 1];
    if (last && last.d === today) duel.daily[duel.daily.length - 1] = row;
    else duel.daily.push(row);
    if (duel.daily.length > DAILY_LIMIT) duel.daily.splice(0, duel.daily.length - DAILY_LIMIT);
  }
}

module.exports = { updateProgramDuel };
