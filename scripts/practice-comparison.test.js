const test = require("node:test");
const assert = require("node:assert/strict");
const { makePracticeBook, normalizePracticeBook } = require("./lib/practice-book");
const { enterCodexBook, settleCodexBook } = require("./lib/codex-practice");
const { enterClaudeBook, settleClaudeBook } = require("./lib/claude-practice");
const { updateProgramDuel } = require("./lib/program-duel");
const { applySplitAdjustments } = require("./lib/split-adjust");

const capital = 1000000;
const nowIso = "2026-12-23T01:00:00.000Z";
const context = {
  nowIso,
  targets: { 1234: { buy: 1000, tp: 1140, sl: 920, signal: "統合買い候補" } },
  priceMap: { 1234: 1000 },
  isTradable: () => true,
  isExDividend: () => false,
  thresholdOf: (t) => t.buy,
  categoryOf: (s) => s,
  compare: (a, b) => a.localeCompare(b)
};
const fresh = () => makePracticeBook(capital, "codex");

test("標準とゆるめは別口座。目標・銘柄区分・権利落ち・同時保有数を守る", () => {
  const standard = fresh();
  const relax = fresh();
  const ctx = { ...context, priceMap: { 1234: 1010 } };
  assert.equal(enterCodexBook(standard, ctx).length, 0);
  assert.equal(enterCodexBook(relax, { ...ctx, thresholdOf: (t) => t.buy * 1.02 }).length, 1);
  assert.equal(standard.cash, capital);
  assert.equal(enterCodexBook(standard, { ...context, categoryOf: () => "確認候補" }).length, 0);
  assert.equal(enterCodexBook(standard, { ...context, isTradable: () => false }).length, 0);
  assert.equal(enterCodexBook(standard, { ...context, isExDividend: () => true }).length, 0);
  const codes = Array.from({ length: 7 }, (_, i) => String(2000 + i));
  const targets = Object.fromEntries(codes.map((code) => [code, { ...context.targets[1234], tp: 1070, sl: 960 }]));
  const priceMap = Object.fromEntries(codes.map((code) => [code, 1000]));
  assert.equal(enterCodexBook(standard, { ...context, targets, priceMap }).length, 6);
  assert.equal(standard.cash, 100000);
  assert.equal(standard.positions[2006], undefined);
});

test("Codexは値幅で購入額を調整。重複購入せず、高値に追随し観測価格で決済する", () => {
  const book = fresh();
  assert.equal(enterCodexBook(book, context)[0].cost, 93750);
  assert.equal(enterCodexBook(book, context).length, 0);
  const settle = (price) => settleCodexBook(book, { nowIso, priceMap: { 1234: price } });
  assert.equal(book.positions[1234].sl, 920);
  assert.equal(book.positions[1234].tp, 1160);
  settle(1120);
  assert.equal(book.positions[1234].sl, 1040);
  settle(1090);
  assert.equal(book.positions[1234].sl, 1040);
  const [trade] = settle(1032);
  assert.equal(trade.exitType, "trail");
  assert.equal(trade.pnl, 3000);
  assert.equal(book.cash, capital + 3000);
  assert.equal(book.trailCount, 1);
  assert.equal(enterCodexBook(book, context).length, 0);
});

test("利確・損切・期限と損失後の再購入制限。価格欠損で誤決済しない", () => {
  for (const [price, type] of [[1160, "tp"], [900, "sl"], [1000, "timeout"]]) {
    const book = fresh();
    enterCodexBook(book, context);
    assert.deepEqual(settleCodexBook(book, { nowIso, priceMap: {} }), []);
    const exit = type === "timeout" ? "2027-05-20T00:00:00Z" : nowIso;
    const [trade] = settleCodexBook(book, { nowIso: exit, priceMap: { 1234: price } });
    assert.equal(trade.exitType, type);
    assert.equal(book.cash, capital + trade.pnl);
    if (type === "sl") {
      assert.equal(enterCodexBook(book, { ...context, nowIso: "2026-12-30T01:00:00Z" }).length, 0);
      assert.equal(enterCodexBook(book, { ...context, nowIso: "2027-01-07T01:00:00Z" }).length, 1);
    }
  }
});

test("Claude Codeと同時保有しても、建値と決済は各方式に独立して記録する", () => {
  const claude = makePracticeBook(capital, "claude");
  const codex = fresh();
  enterClaudeBook(claude, context);
  enterCodexBook(codex, context);
  assert.equal(claude.positions[1234].tp, 1200);
  assert.equal(claude.positions[1234].sl, 900);
  assert.equal(claude.cash, 850000);
  const up = { nowIso, priceMap: { 1234: 1165 } };
  assert.equal(settleCodexBook(codex, up)[0].exitType, "tp");
  assert.equal(settleClaudeBook(claude, up).length, 0);
  assert.equal(settleClaudeBook(claude, context)[0].exitType, "breakeven");
  assert.equal(claude.cash, capital);
  assert.equal(codex.history.length, 1);
});

test("3方式の比較開始時に既存の2口座と過去の比較を残し、日中は同じ日の行を更新する", () => {
  const makeBooks = () => ({ practice: makePracticeBook(capital, "practice"), claude: makePracticeBook(capital, "claude"), codex: fresh() });
  const previous = { capital, start: { grok: 1030000, claude: capital }, daily: [{ d: "2026-12-22" }] };
  const obs = { portfolio: { standard: makeBooks(), relax: makeBooks() }, duel: { standard: previous } };
  const books = obs.portfolio.standard;
  books.practice.equity = 1050000;
  books.claude.positions[1234] = { entryAt: "2026-12-22T04:00:00Z" };
  const ctx = { capital, nowIso, today: "2026-12-23", indexPrice: 410 };
  updateProgramDuel(obs, ctx);
  const d = obs.duel.standard;
  assert.deepEqual(d.start, { grok: 1050000, claude: capital, codex: capital, index: 410 });
  assert.equal(d.previousPair, previous);
  assert.equal(d.heldAtStart.claude, 1);
  books.codex.equity += 1000;
  updateProgramDuel(obs, ctx);
  assert.equal(d.daily.length, 1);
  assert.equal(d.daily[0].codex, 1001000);
  assert.equal(obs.duel.relax.daily[0].codex, capital);
  updateProgramDuel(obs, { ...ctx, today: "2026-12-24" });
  assert.equal(d.daily.length, 2);
  assert.equal(d.start.codex, capital);
  assert.equal(normalizePracticeBook(books.codex, capital * 2, "codex").cash, capital * 2);
});

test("株式分割後もCodexの利確・追随ラインと投入額が整合する", () => {
  const codex = fresh();
  enterCodexBook(codex, context);
  const obs = {
    standard: { active: [] }, relax: { active: [] }, targets: {},
    portfolio: { standard: { codex } }, priceRefs: { 1234: { date: "2026-12-22", close: 1000 } }
  };
  applySplitAdjustments(obs, { 1234: { history: [{ date: "2026-12-22", close: 500 }] } }, nowIso);
  const p = codex.positions[1234];
  assert.equal(p.entryPrice * p.shares, p.investedAmount);
  assert.equal(p.tp, 580);
  assert.equal(p.sl, 460);
  assert.equal(p.atr, 20);
  assert.equal(settleCodexBook(codex, { nowIso, priceMap: { 1234: 500 } }).length, 0);
});
