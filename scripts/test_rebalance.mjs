// node --test scripts/test_rebalance.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { number, rebalance, readFile, join, merge, readSaved, readMatches, PRICES, priceQuery, readPrices, nameQuery, readTicker, readRates, readCells, toTheCent, holding, priced, longFrom, isTaxed, taxSaved, rateOf, shortRateOf, soldThisYear, barredFunds, guessClass, readListing, homeQuery, readHome, byMarketSize, moveHome, shortOf, isEmerging, choices, sizesOf, targetsOf, paysIncome, isForeign, isBond, typeOf, CLASSES, OWN, COUNTRIES, TYPES } from '../assets/rebalance.js';

const NAMES = Object.values(CLASSES).flat().flatMap(name => sizesOf(name).length ? sizesOf(name).map(([name]) => name) : name);   // each class in each size
const fund = (fund, cls, value, cost = null) => ({ fund, cls, value, cost });
const account = (type, cash, ...holdings) => ({ type, cash, holdings });
const near = (got, want, what) => {
  assert.equal(got.length, want.length, what);
  got.forEach((v, i) => assert.ok(Math.abs(v - want[i]) < 0.01, `${what}: ${got} instead of ${want}`));
};
const sum = list => list.reduce((s, t) => s + t.amount, 0);
const trades = list => list.map(t => [t.fund ?? (t.cash ? 'cash' : `any ${t.cls}`), Math.round(t.amount)]);

test('cash goes to the classes that miss the most, and the split of a tie is fair', () => {
  const plan = rebalance([0, 0.6, 0.3, 0.1], [account('taxable', 20000, fund('A', 1, 80000, 10000))], 'rebalance');
  near(plan.after, [0, 80000, 15000, 5000], 'after');
  near([plan.driftBefore, plan.driftAfter], [0.4, 0.2], 'drift');
});

test('mode cash sells nothing', () => {
  const plan = rebalance([0, 0.5, 0.5], [account('ira', 1000, fund('A', 1, 9000))], 'cash');
  near(plan.after, [0, 9000, 1000], 'after');
  assert.deepEqual(trades(plan.sells), [['cash', 1000]]);
});

test('a target for cash sells a fund', () => {
  const plan = rebalance([0.2, 0.8], [account('ira', 0, fund('A', 1, 10000))], 'rebalance');
  near(plan.after, [2000, 8000], 'after');
});

test('a taxable gain stays, up to the losses that offset it', () => {
  const gain = fund('A', 1, 10000, 5000);
  near(rebalance([0, 0.5, 0.5], [account('taxable', 0, gain)], 'rebalance').after, [0, 10000, 0], 'gain alone');
  near(rebalance([0, 0.5, 0.5], [account('taxable', 0, fund('A', 1, 10000))], 'rebalance').after, [0, 10000, 0], 'no cost');
  // Two accounts: a loss of 500 in one pays for a gain of 500 (1000 of A) in the other.
  const plan = rebalance([0, 0, 1], [account('taxable', 0, gain), account('taxable', 0, fund('B', 1, 2000, 2500))], 'rebalance');
  near([...plan.after, plan.gain], [0, 9000, 3000, 0], 'offset');
  near(rebalance([0, 0, 1], [account('taxable', 0, gain)], 'rebalance', 1500).after, [0, 7000, 3000], 'past losses');
});

test('an account at 0% is tax free, and one with a rate is not, whatever its type', () => {
  const held = fund('A', 1, 10000, 5000), half = [0, 0.5, 0.5];
  near(rebalance(half, [{ ...account('taxable', 0, held), rate: 0 }], 'rebalance').after, [0, 5000, 5000], 'taxable at 0%');
  near(rebalance(half, [{ ...account('ira', 0, held), rate: 9.3 }], 'rebalance').after, [0, 10000, 0], 'a rate in an IRA');
  near(rebalance(half, [{ ...account('taxable', 0, held), rate: null }], 'rebalance').after, [0, 10000, 0], 'empty rate');
});

test('mode taxed reaches the target with the smallest tax', () => {
  const go = (losses, ...accounts) => rebalance([0, 0.5, 0.5], accounts, 'taxed', losses);
  const at = (rate, ...holdings) => ({ ...account('taxable', 0, ...holdings), rate });
  const held = fund('A', 1, 10000, 5000);                   // selling 5000 brings a gain of 2500
  const one = go(0, account('taxable', 0, held));
  near([...one.after, one.gain, one.tax], [0, 5000, 5000, 2500, 375], 'the usual 15%');
  near([go(0, at(20, held)).tax, go(500, at(20, held)).tax, go(2500, at(20, held)).tax], [500, 400, 0], 'typed rate, past losses');
  // The sale comes from the account with the lower rate.
  const two = go(0, at(30, held), at(10, fund('C', 1, 10000, 5000)));
  near([two.tax, two.sells.find(t => t.fund === 'C').amount], [500, 10000], 'lower rate first');
  // A loss at 30% cancels a gain at 10%, and a loss at 10% does not cancel one at 30%.
  const gain = fund('A', 1, 5000, 4000), loss = fund('B', 1, 5000, 6000);
  near([rebalance([0, 0, 1], [at(10, gain), at(30, loss)], 'taxed').tax, rebalance([0, 0, 1], [at(30, gain), at(10, loss)], 'taxed').tax], [0, 300], 'losses');
  near(rebalance([0, 0, 1], [at(30, gain), at(10, loss)], 'rebalance').after, [0, 5000, 5000], 'without tax');
  near(go(0, account('taxable', 0, fund('A', 1, 10000))).after, [0, 10000, 0], 'no cost, no sale');
});

test('the plan sells the lots with the highest cost first', () => {
  const lots = [[10000, 2000], [10000, 9900], [1000, 1100]].map(([value, cost], i) => ({ value, cost, date: `2020-01-0${i + 1}` }));
  const held = { ...fund('A', 1, 21000, 13000), lots };
  // The loss of 100 pays for the gain of 100 in the second lot. One average lot stays.
  const plan = rebalance([0, 0.2, 0.8], [account('taxable', 0, held)], 'rebalance');
  near([...plan.after, plan.gain], [0, 10000, 11000, 0], 'by lot');
  near([plan.sells[0].amount, plan.sells[0].loss], [11000, 100], 'one line for the fund');
  assert.deepEqual(plan.sells[0].lots.map(l => [l.date, Math.round(l.amount), Math.round(l.gain)]), [['2020-01-02', 10000, 100], ['2020-01-03', 1000, -100]], 'and one for each purchase');
  near(rebalance([0, 0.2, 0.8], [account('taxable', 0, fund('A', 1, 21000, 13000))], 'rebalance').after, [0, 21000, 0], 'average');
  // Without a limit from the tax, the choice of the lots still gives the smallest gain.
  near([rebalance([0, 0.5, 0.5], [account('taxable', 0, held)], 'rebalance', 1e6).gain], [95 - 100], 'smallest gain');
});

test('a purchase is long-term after more than a year', () => {
  // Publication 550: bought on January 31, sold on January 29 a year later is short-term, on February 6 long-term.
  const days = { '2024-01-31': '2025-02-01', '2023-02-28': '2024-03-01', '2024-02-28': '2025-03-01', '2024-02-29': '2025-03-01', '2025-12-31': '2027-01-01' };
  for (const [bought, long] of Object.entries(days)) assert.equal(longFrom(bought), long);
  const h = { value: 300, lots: [{ date: '2025-06-01', shares: 1, cost: 90 }, { date: null, shares: 2, cost: 100 }] };
  assert.deepEqual(priced(h, '2026-06-01').map(l => [l.value, l.short]), [[100, true], [200, false]]);
  assert.deepEqual(priced(h, '2026-06-02').map(l => l.short), [false, false]);
});

// The federal tax of one person: past losses lower the long-term result, then a net loss of one kind lowers the other.
function lawTax(short, long, losses, S, L) {
  long -= losses;
  return short >= 0 && long >= 0 ? S * short + L * long : Math.max(0, short + long) * (short >= 0 ? S : L);
}

test('short-term and long-term results are netted as the law says', () => {
  const lot = (short, value, cost) => ({ short, value, cost }), sum = (lots, k) => lots.reduce((s, l) => s + l[k], 0);
  const sellAll = (losses, ...lots) => rebalance([0, 0, 1], [account('taxable', 0, { ...fund('A', 1, sum(lots, 'value'), sum(lots, 'cost')), lots })], 'taxed', losses);
  const cases = [[0, 500, 400], [0, 500, -400], [0, 400, -500], [0, -500, 400], [0, -400, 500], [0, -5, -5], [200, 500, 400], [700, 500, 400], [1000, 500, 400]];
  for (const [losses, short, long] of cases) {
    const plan = sellAll(losses, lot(true, 5000, 5000 - short), lot(false, 5000, 5000 - long));
    near([plan.driftAfter, plan.tax], [0, lawTax(short, long, losses, 0.24, 0.15)], `past losses ${losses}, short ${short}, long ${long}`);
  }
  // Without tax, a long-term loss pays for a short-term gain, and a 0% rate frees the long-term gain only.
  const held = { ...fund('A', 1, 10000, 9900), lots: [lot(true, 5000, 4600), lot(false, 5000, 5300)] };
  near(rebalance([0, 0, 1], [account('taxable', 0, held)], 'rebalance').after, [0, 5000 - 5000 * 300 / 400, 5000 + 5000 * 300 / 400], 'a loss of 300 pays for a gain of 300');
  const free = { ...fund('A', 1, 10000, 2000), lots: [lot(true, 5000, 1000), lot(false, 5000, 1000)] };
  near(rebalance([0, 0, 1], [{ ...account('taxable', 0, free), rate: 0 }], 'rebalance').after, [0, 5000, 5000], '0% on long-term gains');
  near(rebalance([0, 0, 1], [{ ...account('taxable', 0, free), rate: 0, short: 0 }], 'rebalance').after, [0, 0, 10000], '0% on both');
  // The sale takes the long-term purchase, although its gain is larger: 0.15 * 1000 < 0.24 * 800.
  const both = { ...fund('A', 1, 4000, 2200), lots: [lot(true, 2000, 1200), lot(false, 2000, 1000)] };
  const plan = rebalance([0, 0.5, 0.5], [account('taxable', 0, both)], 'taxed');
  near([plan.tax, plan.sells[0].lots.length], [150, 1], 'the cheaper tax');
});

test('the sales of this year count in the tax of a plan', () => {
  const sold = (short, long) => [{ short: true, gain: short }, { short: false, gain: long }];
  const lot = (short, value, cost) => ({ short, value, cost });
  const S = 0.24, L = 0.15, past = [[0, 0], [300, 0], [0, 300], [-300, 0], [0, -300], [500, -200], [100, -100], [-200, 500], [-400, -100]];
  for (const [s0, l0] of past) for (const losses of [0, 150]) {
    const owed = lawTax(s0, l0, losses, S, L), run = (mode, target, ...lots) => rebalance([0, 1 - target, target], [{ ...account('taxable', 0,
      { ...fund('A', 1, lots.reduce((s, l) => s + l.value, 0), 0), lots }), sold: sold(s0, l0) }], mode, losses), name = `short ${s0}, long ${l0}, past losses ${losses}`;
    // Everything is sold: the tax is the difference that the law gives.
    for (const [s, l] of [[100, 100], [100, -100], [-100, 100], [-100, -100], [700, -300], [-300, 700]])
      near([run('taxed', 1, lot(true, 5000, 5000 - s), lot(false, 5000, 5000 - l)).tax], [lawTax(s0 + s, l0 + l, losses, S, L) - owed], `${name}: sells ${s} and ${l}`);
    // No tax is added, and no sale that adds none is missed: every split of two sales in steps of 2%.
    for (const [s, l] of [[1000, 1000], [1000, -1000], [-1000, 1000]]) {
      let most = 0;
      for (let i = 0; i <= 50; i++) for (let j = 0; j <= 50; j++) if (lawTax(s0 + s * i / 50, l0 + l * j / 50, losses, S, L) <= owed + 1e-6) most = Math.max(most, 100 * (i + j));
      const plan = run('rebalance', 1, lot(true, 5000, 5000 - s), lot(false, 5000, 5000 - l)), sales = plan.sells[0]?.lots ?? [], part = short => sales.filter(x => x.short === short).reduce((t, x) => t + x.gain, 0);
      assert.ok(plan.after[2] > most - 0.01 && plan.after[2] < most + 300, `${name}: ${plan.after[2]} sold, ${most} on the grid`);
      assert.ok(lawTax(s0 + part(true), l0 + part(false), losses, S, L) < owed + 0.01 && plan.tax < 0.01, `${name}: no tax`);
      near([plan.tax], [lawTax(s0 + part(true), l0 + part(false), losses, S, L) - owed], `${name}: tax of the plan`);
    }
  }
  // A gain already taken: a loss saves its tax. Without "harvest", nothing is sold for that.
  const accounts = [{ ...account('taxable', 0, fund('A', 1, 5000, 6000)), sold: sold(0, 800) }];
  near([rebalance([0, 1], accounts, 'harvest').tax, rebalance([0, 1], accounts, 'rebalance').sells.length, rebalance([0, 1], accounts, 'cash').tax], [-120, 0, 0], 'harvest');
});

test('the sales that count: this year in accounts with a tax, and no purchase for 30 days after a loss', () => {
  const sale = (date, gain, fund = 'A') => ({ date, fund, gain, short: true }), today = '2027-01-10';
  const a = { type: 'taxable', sold: [sale('2026-12-31', -5), sale('2027-01-01', 7)] };
  assert.deepEqual([soldThisYear(a, today).map(s => s.gain), soldThisYear({ ...a, type: 'ira' }, today), soldThisYear({ type: 'taxable' }, today)], [[7], [], []]);
  // Sold on December 11: the 30th day is January 10, so January 11 is free.
  const at = (...sold) => barredFunds([{ type: 'taxable', sold }], today);
  assert.deepEqual(at(sale('2026-12-11', -5), sale('2026-12-10', -5, 'B'), sale('2027-01-02', 5, 'C'), sale('2026-12-20', -5, 'D'), sale('2026-12-15', -1, 'D')), { A: '2027-01-11', D: '2027-01-20' });
  assert.deepEqual(barredFunds([{ type: 'ira', sold: [sale('2027-01-02', -5)] }], today), {});
  // No account buys the fund, and a free choice of a fund names it.
  const run = (barred, ...funds) => rebalance([0, 1], [account('taxable', 1000, fund('A', 1, 500, 500)), account('plan', 1000, ...funds)], 'cash', 0, 0, [], [], barred).buys.map(b => [b.k, b.fund, b.not]);
  assert.deepEqual(run([], fund('A', 1, 1)), [[0, 'A', []], [1, 'A', []]]);
  assert.deepEqual(run(['A'], fund('A', 1, 1), fund('B', 1, 1)), [[0, undefined, ['A']], [1, 'B', ['A']]]);
  assert.deepEqual(run(['A'], fund('A', 1, 1)), [[0, undefined, ['A']]]);
});

test('the short-term rate', () => {
  assert.deepEqual([{ type: 'taxable' }, { type: 'taxable', rate: 30 }, { type: 'taxable', short: 12 }, { type: 'ira' }, { type: 'hsa', rate: 9.3 }].map(shortRateOf), [24, 30, 12, 0, 9.3]);
});

test('money stays in its account, and a menu account buys only its list', () => {
  const plan = rebalance([0, 0.5, 0.3, 0.2],
    [account('ira', 0, fund('A', 1, 5000)), account('plan', 0, fund('B', 1, 5000), fund('C', 2, 0))], 'rebalance');
  near(plan.after, [0, 5000, 3000, 2000], 'after');
  near(plan.buys.filter(b => b.k === 1 && b.cls === 3).map(b => b.amount), [], 'the menu has no fund of class 3');
});

test('harvest realises the loss and keeps the allocation', () => {
  const accounts = [account('taxable', 0, fund('A', 1, 5000, 4000), fund('B', 2, 5000, 7000))];
  assert.equal(rebalance([0, 0.5, 0.5], accounts, 'rebalance').sells.length, 0);
  const plan = rebalance([0, 0.5, 0.5], accounts, 'harvest');
  near([...plan.after, plan.gain], [0, 5000, 5000, -2000], 'after');
  assert.deepEqual(plan.buys.map(b => [b.fund, b.not]), [[undefined, ['B']]]);
});

test('a mixed fund counts in each of its classes', () => {
  const world = (value, cost) => fund('W', [0, 0.6, 0.4], value, cost), targets = [0, 0.5, 0.3, 0.2];
  const ira = rebalance(targets, [account('ira', 0, world(10000))], 'rebalance');
  near(ira.before, [0, 6000, 4000, 0], 'before');
  near(ira.after, [0, 5000, 3000, 2000], 'after');
  assert.deepEqual(trades(ira.sells), [['W', 2500]]);
  assert.deepEqual(trades(ira.buys), [['any 1', 500], ['any 3', 2000]]);
  // A plan with a short list can buy the mix. $2,500 gives 7500 and 5000, against 7500 and 4500 wanted.
  const menu = rebalance(targets, [account('plan', 5000, world(10000))], 'cash');
  near([menu.driftAfter], [0.2], 'drift');
  assert.ok(menu.buys.every(b => b.fund === 'W') && Math.abs(sum(menu.buys) - (menu.after[1] - 6000) / 0.6) < 0.01);
  // The sale of W at a loss: a purchase of either of its classes must name W as the fund to avoid.
  const loss = rebalance(targets, [account('taxable', 0, world(10000, 12000))], 'harvest');
  assert.deepEqual(loss.buys.filter(b => b.cls === 1 || b.cls === 2).map(b => b.not), [['W'], ['W']]);
  assert.deepEqual(loss.buys.filter(b => b.cls === 3).map(b => b.not), [[]]);
});

test('no plan is a wash sale', () => {
  const taxable = account('taxable', 0, fund('T', 1, 4000, 5000));
  // The menu buys T, so the loss of T stays.
  const kept = rebalance([0, 1, 0], [taxable, account('plan', 0, fund('T', 1, 0), fund('B', 2, 6000))], 'harvest');
  near([...kept.after, kept.gain], [0, 10000, 0, 0], 'kept');
  assert.deepEqual([...kept.kept], ['T']);
  // Only the sale of T brings the target closer, so the menu does not buy T.
  const sold = rebalance([0, 0.1, 0.9], [taxable, account('plan', 0, fund('T', 1, 0), fund('B', 2, 6000))], 'rebalance');
  near([...sold.after, sold.gain], [0, 1000, 9000, -750], 'sold');
  // A second fund of the class in the menu makes both possible.
  const both = rebalance([0, 1, 0], [taxable, account('plan', 0, fund('T', 1, 0), fund('U', 1, 0), fund('B', 2, 6000))], 'harvest');
  near([...both.after, both.gain], [0, 10000, 0, -1000], 'both');
  assert.ok(both.buys.every(b => b.fund !== 'T'));
});

test('many shared funds: the search for the best wash sale choice does not stop too early', () => {
  const funds = make => Array.from({ length: 8 }, (_, i) => fund(`F${i}`, 1 + i % 4, ...make(i)));
  const plan = rebalance([0, 0.1, 0.2, 0.3, 0.4], [account('taxable', 0, ...funds(i => [1000 + 100 * i, 1500 + 170 * i])),
    account('plan', 9000, ...funds(() => [500]))], 'harvest');
  near([plan.driftAfter, plan.gain], [0, -4680], 'the best of all choices');
});

test('random portfolios: every plan obeys the rules and is not worse than no trade', () => {
  let seed = 7;
  const random = n => (seed = seed * 48271 % 2147483647) / 2147483647 * n | 0;
  let taxed = 0, washed = 0, paid = 0, mixed = 0, lowered = 0;
  for (let run = 0; run < 400; run++) {
    const weights = Array.from({ length: 4 }, () => random(5) + 1), all = weights.reduce((a, b) => a + b);
    const targets = weights.map(w => w / all);
    const some = () => 1000 * random(9);
    const accounts = Array.from({ length: 1 + random(3) }, () => ({ ...[{}, {}, { rate: 0 }, { rate: 10 }, { rate: 30, short: 40 }][random(5)], ...account(Object.keys(TYPES)[1 + random(4)], some(),
      ...Array.from({ length: 1 + random(4) }, () => {
        const f = random(5), lots = Array.from({ length: 1 + random(3) }, () => ({ value: some(), cost: some(), short: random(2) > 0 }));
        return { ...fund(`F${f}`, 1 + f % 3, lots.reduce((s, l) => s + l.value, 0), 0), lots };
      })) }));
    const losses = random(2) * some();
    if (run % 2) accounts.filter(isTaxed).forEach((a, i) => a.sold = [true, false].map(short => ({ short, gain: ((run * 5 + i * 3 + short * 7) % 9 - 4) * 500 })));
    for (const mode of ['cash', 'rebalance', 'harvest', 'taxed']) {
      const plan = rebalance(targets, accounts, mode, losses);
      if (!plan) continue;
      const amount = (list, k) => list.filter(t => t.k === k).reduce((s, t) => s + t.amount, 0);
      accounts.forEach((_, k) => assert.ok(Math.abs(amount(plan.buys, k) - amount(plan.sells, k)) < 2, `account in run ${run}`));
      const loss = plan.sells.filter(s => s.taxed && s.loss > 0.01).map(s => s.fund);
      // The tax again, for the portfolios in which every taxed account has the same rates.
      const parts = plan.sells.filter(s => s.taxed).flatMap(s => s.lots.map(l => ({ ...l, rates: `${shortRateOf(accounts[s.k])} ${rateOf(accounts[s.k])}` })));
      const result = short => parts.filter(l => l.short === short).reduce((s, l) => s + l.gain, 0);
      const rates = [...new Set(accounts.filter(isTaxed).map(a => `${shortRateOf(a)} ${rateOf(a)}`))];
      let tax = plan.tax;
      if (rates.length === 1) {
        const [S, L] = rates[0].split(' '), year = short => accounts.flatMap(a => a.sold ?? []).filter(s => s.short === short).reduce((s, l) => s + l.gain, 0);
        const law = (short, long) => lawTax(short, long, losses, S / 100, L / 100);
        tax = law(year(true) + result(true), year(false) + result(false)) - law(year(true), year(false));
        lowered += tax < -1;
        assert.ok(Math.abs(plan.tax - tax) < 1, `tax in run ${run}: ${plan.tax}, not ${tax}`);
        mixed += result(true) > 1 && result(false) < -1 && tax > 1;
      }
      assert.ok(mode === 'taxed' || tax < 1, `tax in run ${run}`);
      paid += tax > 1;
      assert.ok(plan.driftAfter < plan.driftBefore + 1e-4, `run ${run}`);
      assert.ok(plan.sells.every(s => s.amount <= s.value + 0.01 && (s.cash || mode !== 'cash')), `run ${run}`);
      assert.ok(plan.buys.every(b => !loss.includes(b.fund)), `wash sale in run ${run}`);
      for (const b of plan.buys.filter(b => TYPES[accounts[b.k].type].menu)) assert.ok(accounts[b.k].holdings.some(h => h.fund === b.fund && h.cls === b.cls));
      taxed += loss.length > 0;
      washed += plan.kept.size > 0;
    }
  }
  assert.ok(taxed > 50 && washed > 5 && paid > 20 && mixed > 5 && lowered > 20, `too few cases: ${taxed} with a loss sale, ${washed} with a wash sale, ${paid} with a tax, ${mixed} with a short-term gain and a long-term loss, ${lowered} with a lower tax`);
});

test('IBKR activity statement', () => {
  const [a] = readFile(`\uFEFF${[
    'Account Information,Header,Field Name,Field Value', 'Account Information,Data,Account,U0001234', 'Account Information,Data,Base Currency,USD',
    'Cash Report,Header,Currency Summary,Currency,Total,Securities,Futures,', 'Cash Report,Data,Ending Cash,Base Currency Summary,"1,234.5",1234.5,0,',
    'Open Positions,Header,DataDiscriminator,Asset Category,Currency,Symbol,Open,Quantity,Mult,Cost Price,Cost Basis,Close Price,Value,Unrealized P/L,Code',
    'Open Positions,Data,Summary,Stocks,USD,VTI,-,30,1,,7000,300,9000,2000,', 'Open Positions,Data,Lot,Stocks,USD,VTI,"2020-01-09, 10:09:00",10,1,,1000,300,3000,2000,',
    'Open Positions,Data,Lot,Stocks,USD,VTI,2026-04-01 (Vesting: 2026-05-15),20,1,,6000,300,6000,0,', 'Open Positions,Data,Summary,Stocks,USD,VXUS,-,10,1,,800,70,700,-100,',
    'Open Positions,Data,Lot,Stocks,USD,VXUS,2026-04-01,4,1,,300,70,280,-20,', 'Open Positions,Data,Summary,Stocks,EUR,SAP,-,1,1,,100,100,100,0,',
    'Open Positions,Data,Summary,Equity and Index Options,USD,VTI C,-,1,100,,100,1,100,0,', 'Open Positions,SubTotal,,Stocks,USD,,,,,,7800,,9700,1900,',
    'Trades,Header,DataDiscriminator,Asset Category,Currency,Symbol,Date/Time,Quantity,T. Price', 'Trades,Data,Order,Stocks,USD,VTI,"2026-01-09, 10:09:00",20,300',
    'Trades,Data,Order,Stocks,USD,VTI,"2026-02-09, 10:09:00",-1,300'].join('\r\n')}`);
  assert.equal(a.id, 'IBKR U0001234');
  assert.equal(a.cash, 1234.5);
  assert.deepEqual(a.funds, {
    VTI: [{ date: '2020-01-09', shares: 10, value: 3000, cost: 1000 }, { date: '2026-05-15', shares: 20, value: 6000, cost: 6000 }],
    VXUS: [{ date: null, shares: 10, value: 700, cost: 800 }],             // the file lists only one of its lots
    SAP: [{ date: null, shares: 1, value: 100, cost: null }],              // its cost in dollars is not in the file
  });
  assert.deepEqual(a.currencies, { SAP: 'EUR' });
  assert.deepEqual(a.bought, { VTI: '2026-01-09' });
  assert.match(a.notes.join(), /SAP is in EUR\..* VTI C\./);
});

test('Robinhood activity report', () => {
  const [a] = readFile(['"Activity Date","Process Date","Settle Date","Instrument","Description","Trans Code","Quantity","Price","Amount"',
    '"11/25/2026","","","VTI","Vanguard","Sell","1.5","$300.00","$450.00"', '"11/24/2026","","","","Interest","INT","","","$3.43"',
    '"11/23/2026","","","VTI","Vanguard\nDividend Reinvestment","Buy","1","$290.00","($290.00)"', '"9/3/2026","","","NEW","Referral","REC","1","",""',
    '"2/3/2026","","","VTI","Vanguard","Buy","2","$1,000.00","-$2,000.00"', '"2/2/2026","","","OLD","Old fund","Sell","1","$9.00","$9.00"',
    '"","","","","","","","",""', '"","The data provided is for informational purposes only."'].join('\n'));
  // Sold: 1.5 shares for 450 that cost 1500. The share bought two days before replaces one of them.
  // Its cost gets the loss of 700, and its date moves back by 295 days.
  assert.deepEqual(a.funds, { VTI: [{ date: '2026-02-03', shares: 0.5, value: null, cost: 500 }, { date: '2026-02-01', shares: 1, value: null, cost: 990 }], NEW: [{ date: '2026-09-03', shares: 1, value: null, cost: null }] });
  assert.deepEqual(a.sold, [{ date: '2026-11-25', gain: -350, short: true, fund: 'VTI' }]);
  assert.deepEqual(a.bought, { VTI: '2026-11-23', NEW: '2026-09-03' });
  assert.match(a.notes.join(), /what each buy of NEW cost.*OLD is not imported/s);
  assert.deepEqual([a.cash, a.names, a.type, a.to], [null, { VTI: 'Vanguard', NEW: 'Referral', OLD: 'Old fund' }, undefined, '2026-11-25']);   // a sale without its buy: the sum is not the cash
  assert.deepEqual(a.prices, { VTI: { price: 300, date: '2026-11-25' }, OLD: { price: 9, date: '2026-02-02' } });   // the last trade, and free shares have none
  const two = readFile('Activity Date,Instrument,Trans Code,Quantity,Amount,Account Type\n1/2/2026,A,Buy,1,($5),Individual\n1/2/2026,A,Buy,2,($9),Roth IRA');
  assert.deepEqual(two.map(a => [a.id, a.name, a.funds.A[0].shares]), [['Robinhood Roth IRA', 'Robinhood Roth IRA', 2], ['Robinhood Individual', 'Robinhood Individual', 1]]);
});

test('a Robinhood report from the first day: the cash, and the IRA', () => {
  const read = (...lines) => readFile(['Activity Date,Process Date,Settle Date,Instrument,Description,Trans Code,Quantity,Price,Amount', ...lines].join('\n'))[0];
  const lines = ['3/9/2026,,,VT,Total World,Sell,1,$120.00,$120.00', '3/3/2026,,,VT,Total World,Buy,2,$100.00,($200.00)', '3/2/2026,,,,ACH Deposit,ACH,,,$500.25'];
  const a = read(...lines);
  assert.deepEqual([a.name, a.type, a.cash], ['Robinhood', undefined, 420.25]);
  assert.match(a.notes.join(), /The cash is the sum of all lines, and the newest one is from 2026-03-09/);
  assert.equal(read(...lines, '3/1/2026,,,,Fee,FEE,,,($420.26)').cash, null);   // below zero: some lines are missing
  // Without a name, the first day tells if two reports are of one account.
  // The rule that takes the oldest shares matters only if a sale leaves some of several purchases.
  const rule = (...more) => read(...more, ...lines).oldest.join();
  const more = '3/5/2026,,,VT,Total World,Buy,2,$100.00,($200.00)';
  assert.deepEqual([rule(), rule(more), rule('3/10/2026,,,VT,Total World,Sell,3,$120.00,$360.00', more)], ['', 'VT', 'VT']);
  assert.deepEqual(read('3/10/2026,,,VT,Total World,Sell,4,$120.00,$480.00', more, ...lines.slice(1)).oldest, []);   // it sold all
  const later = read('4/1/2026,,,VT,Total World,Buy,1,$100.00,($100.00)', ...lines);
  for (const files of [[a, later], [later, a]]) assert.deepEqual(join(files.map(f => structuredClone(f))).map(f => [f.cash, f.funds.VT.length]), [[320.25, 2]]);
  assert.equal(join([a, read(...lines.slice(0, 2), '3/2/2026,,,,ACH Deposit,ACH,,,$500.26')]).length, 2);
  for (const line of ['3/2/2026,,,,ACH Deposit (IRA Match),MTCH,,,$1.00', '3/2/2026,,,,Contribution,CFIR,,,$1.00']) {
    const ira = read(...lines, line);
    assert.deepEqual([ira.name, ira.type, ira.cash], ['Robinhood IRA', 'ira', 421.25]);
  }
});

const tiaa = (...lines) => ['AccountId,Date,Action,Security,Price,Quantity,Amount', ...lines].join('\r\n');
const BIG = 'Big Company Index Fund', BONDS = 'Core Bond Fund';
const TIAA25 = tiaa(`P100-77,12/15/2025,Buy,${BIG},$20.00,5.0000,$100.00`, `P100-77,11/14/2025,Buy,${BONDS},$10.00,4,$40.00`, `P100-77,11/14/2025,Buy,${BIG},$10.00,10,$100.00`);
const TIAA26 = tiaa(`P100-77,03/16/2026,Dividend Reinvestment,${BIG},$30.00,0.5,$15.00`, `P100-77,02/13/2026,Sell,${BONDS},$11.00,-4,-$44.00`, `P100-77,02/13/2026,Buy,${BIG},$22.00,2,$44.00`,
  `P100-77,12/15/2025,Buy,${BIG},$20.00,5.0000,$100.00`);

test('the TIAA list of transactions, of one year or of more', () => {
  const [a] = readFile(TIAA25), shares = a => Object.fromEntries(Object.entries(a.funds).map(([name, lots]) => [name, lots.reduce((s, l) => s + l.shares, 0)]));
  assert.deepEqual([a.id, a.name, typeOf(a.name), a.cash, a.from, a.to], ['TIAA P100-77', 'TIAA …0-77', undefined, null, '2025-11-14', '2025-12-15']);
  assert.deepEqual(a.funds, { [BIG]: [{ date: '2025-11-14', shares: 10, value: null, cost: 100 }, { date: '2025-12-15', shares: 5, value: null, cost: 100 }], [BONDS]: [{ date: '2025-11-14', shares: 4, value: null, cost: 40 }] });
  // The trade of 15 December is in both files. It counts once, in each order of the files.
  for (const files of [[TIAA25, TIAA26], [TIAA26, TIAA25], [TIAA25, TIAA26, TIAA25], [TIAA26, TIAA25, TIAA26]]) {
    const all = join(files.flatMap(f => readFile(f)));
    assert.equal(all.length, 1);
    assert.deepEqual(shares(all[0]), { [BIG]: 17.5 });
    assert.deepEqual(all[0].sold.map(s => [s.date, s.fund, s.gain]), [['2026-02-13', BONDS, 4]]);
    assert.deepEqual([all[0].from, all[0].to, all[0].prices[BIG]], ['2025-11-14', '2026-03-16', { price: 30, date: '2026-03-16' }]);
    assert.equal(all[0].notes.filter(n => n.startsWith('The shares come from')).length, 1);
  }
  // The cost is the amount in the file, also where the rounded price gives another one.
  assert.equal(readFile(tiaa(`P1,01/05/2026,Buy,${BIG},$33.33,3,$100.00`))[0].funds[BIG][0].cost, 100);
  // The oldest line can come first, and a file can start before the other one and end after it.
  const [buy, sale, late] = [`P1,01/05/2026,Buy,${BIG},$1.00,3,$3.00`, `P1,02/05/2026,Sell,${BIG},$2.00,-2,-$4.00`, `P1,03/05/2026,Buy,${BIG},$2.00,1,$2.00`];
  for (const files of [[tiaa(buy, sale, late)], [tiaa(sale), tiaa(late, sale, buy)]]) {
    const [one] = join(files.flatMap(f => readFile(f)));
    assert.deepEqual([shares(one), one.from, one.to, one.prices[BIG].price], [{ [BIG]: 2 }, '2026-01-05', '2026-03-05', 2]);
  }
  // Two equal trades on one day in one file are two trades.
  const twice = tiaa(...Array(2).fill(`P1,01/05/2026,Buy,${BIG},$1.00,3,$3.00`));
  assert.deepEqual([twice, `${twice}`].map(f => shares(join([...readFile(twice), ...readFile(f)])[0])), [{ [BIG]: 6 }, { [BIG]: 6 }]);
  // The sale is in the file, and its purchase is in the file of another year.
  assert.match(readFile(TIAA26)[0].notes.join(), /Core Bond Fund is not imported: the file has more sales than buys/);
  assert.throws(() => readFile(tiaa()), /no buys or sales/);
  // After a save and a load, the next year still joins.
  const saved = JSON.parse(JSON.stringify(readFile(TIAA25)[0]));
  assert.deepEqual(shares(merge(saved, readFile(TIAA26)[0])), { [BIG]: 17.5 });
});

test('IBKR statements of two periods', () => {
  const file = (period, cash, trades, positions = []) => readFile(['Statement,Header,Field Name,Field Value', `Statement,Data,Period,"${period}"`, 'Account Information,Header,Field Name,Field Value', 'Account Information,Data,Account,U0001234',
    'Account Information,Data,Account Type,Individual', 'Account Information,Data,Base Currency,USD', 'Cash Report,Header,Currency Summary,Currency,Total', `Cash Report,Data,Ending Cash,Base Currency Summary,${cash}`,
    'Financial Instrument Information,Header,Asset Category,Symbol,Description,Type', 'Financial Instrument Information,Data,Stocks,VT,Vanguard Total World Stock ETF,ETF', 'Financial Instrument Information,Data,Stocks,XYZ,XYZ CORP,COMMON',
    'Open Positions,Header,DataDiscriminator,Asset Category,Currency,Symbol,Open,Quantity,Mult,Cost Price,Cost Basis,Close Price,Value', ...positions,
    'Trades,Header,DataDiscriminator,Asset Category,Currency,Symbol,Date/Time,Quantity,T. Price,Realized P/L,Code', ...trades].join('\n'))[0];
  const old = () => file('March 3, 2025 - December 31, 2025', 10, ['Trades,Data,Order,Stocks,USD,VT,"2025-12-20, 10:00:00",3,100,0,O', 'Trades,Data,Order,Stocks,USD,VT,"2025-12-22, 10:00:00",-1,90,-10,C', 'Trades,Data,ClosedLot,Stocks,USD,VT,"2025-12-20, 10:00:00",1,,-10,ST'],
    ['Open Positions,Data,Summary,Stocks,USD,VT,-,2,1,100,200,95,190']);
  const now = () => file('January 1, 2026 - June 30, 2026', 250, ['Trades,Data,Order,Stocks,USD,VT,"2026-02-02, 10:00:00",-2,120,40,C', 'Trades,Data,ClosedLot,Stocks,USD,VT,"2025-12-20, 10:00:00",2,,40,ST']);
  assert.deepEqual([old().type, old().names, old().from, old().to], ['taxable', { VT: 'Vanguard Total World Stock ETF' }, '2025-03-03', '2025-12-31']);
  for (const files of [[old(), now()], [now(), old()]]) {
    const [a, ...more] = join(files);
    assert.deepEqual([more.length, a.cash, a.funds, a.bought, a.from, a.to], [0, 250, {}, { VT: '2025-12-20' }, '2025-03-03', '2026-06-30']);
    assert.deepEqual(a.sold.map(s => [s.date, s.gain]), [['2025-12-22', -10], ['2026-02-02', 40]]);
  }
  assert.equal(join([now(), now()])[0].sold.length, 1);
  // A statement that starts in the year: the note goes only if another file has the days before.
  const spring = () => file('March 1, 2026 - June 30, 2026', 9, []), winter = to => file(`January 1, 2026 - ${to}`, 8, []);
  const starts = a => /The statement starts on/.test(a.notes.join());
  assert.deepEqual([spring(), join([spring(), winter('February 28, 2026')])[0], join([winter('February 26, 2026'), spring()])[0]].map(starts), [true, false, true]);
  // Different accounts, and files without a number, stay apart.
  assert.equal(join([{ id: 'A' }, { id: 'B' }, { id: '' }, { id: '' }]).length, 4);
});

// The result of a list of trades: the open purchases, then the sales.
const history = (...lines) => {
  const [a] = readFile(['Account,Action,Date,Symbol,Shares,Amount,Current price', ...lines.map(l => `Main,${l}`)].join('\n')), r = v => v === null ? v : +v.toFixed(4);
  return [Object.fromEntries(Object.entries(a.funds).map(([fund, lots]) => [fund, lots.map(l => [l.date, r(l.shares), r(l.cost)])])), a.sold.map(s => [s.date, s.fund, r(s.gain), s.short]), a.notes.join()];
};

test('a history of buys and sells: the oldest purchase goes first', () => {
  assert.deepEqual(history('Sell,2026-02-01,VTI,15,3000', 'Buy,1/31/2025,vti,10,1000', 'Buy,2025-02-01,VTI,10,1500', 'Buy,,Bond fund,3,'),
    [{ 'Bond fund': [[null, 3, null]], VTI: [['2025-02-01', 5, 750]] }, [['2026-02-01', 'VTI', 1000, false], ['2026-02-01', 'VTI', 250, true]],
      'The file does not show what each buy of Bond fund cost. Without the cost, the plan does not sell it in a taxable account.']);
  // A sale with an unknown gain matters only in the last year of the file, and 30 days before it.
  const unknown = day => /VTI is not imported/.test(history('Buy,2024-01-02,VTI,1,', `Sell,${day},VTI,1,100`, 'Buy,2026-03-01,VT,1,9')[2]);
  assert.deepEqual(['2025-12-01', '2025-12-02', '2026-02-01'].map(unknown), [false, true, true]);
  // A crumb of a share that a rounded sale leaves is no holding.
  assert.deepEqual(history('Buy,2026-01-02,VTI,10.00005,100', 'Sell,2026-01-05,VTI,10,120')[0], {});
  const [a] = readFile('account,action,date,symbol,shares,amount,current price\nMain,Buy,2025-01-02,VTI,2,100,60\nMain,Buy,2025-01-03,VTI,1,55,\nMain,Buy,2025-01-03,VT,1,55,\n,,,,,\nMain,Cash,,,,"1,000"\nMain,Cash,,,,-1');
  assert.deepEqual([a.id, a.name, a.cash, a.funds.VTI.map(l => l.value), a.funds.VT[0].value, a.bought], ['Main', 'Main', 999, [120, 60], null, { VTI: '2025-01-03', VT: '2025-01-03' }]);
  assert.match(history('Sell,2026-01-02,VTI,1,100')[2], /VTI is not imported: the file has more sales than buys/);
  assert.match(history('Buy,2026-01-02,VTI,1,', 'Sell,2026-01-03,VTI,1,100')[2], /no amount/);
  for (const line of ['Bought,2026-01-02,VTI,1,1', 'Sell,,VTI,1,1', 'Buy,2026-13-02,VTI,1,1', 'Buy,2026-01-02,VTI,,1', 'Buy,2026-01-02,,1,1', 'Cash,,,,']) assert.throws(() => history('Buy,2026-01-02,VTI,1,1', line), /line 3 is not clear/, line);
});

test('a wash sale in the history moves the loss to the new shares', () => {
  // Publication 550, example 1: 100 shares for 1000, sold for 750, and 100 bought for 800 within 30 days.
  const buy = ['Buy,2025-09-24,X,100,1000'];
  assert.deepEqual(history(...buy, 'Sell,2025-12-19,X,100,750', 'Buy,2025-12-26,X,100,800'), [{ X: [['2025-10-01', 100, 1050]] }, [['2025-12-19', 'X', 0, true]], '']);
  // Example 2: 75 bought and 100 sold, so the loss on 25 counts.
  assert.deepEqual(history(...buy, 'Buy,2025-12-01,X,75,600', 'Sell,2025-12-19,X,100,750'), [{ X: [['2025-09-06', 75, 787.5]] }, [['2025-12-19', 'X', -62.5, true]], '']);
  // More bought than sold: only as many shares as the sale had take the loss.
  assert.deepEqual(history(...buy, 'Sell,2025-12-19,X,50,375', 'Buy,2025-12-26,X,80,800'), [{ X: [['2025-09-24', 50, 500], ['2025-10-01', 50, 625], ['2025-12-26', 30, 300]] }, [['2025-12-19', 'X', 0, true]], '']);
  // The 30th day counts and the 31st does not, before and after the sale.
  const gains = (...lines) => history(...lines)[1].map(s => s[2]);
  assert.deepEqual(['2025-11-19', '2025-11-18', '2026-01-18', '2026-01-19'].map(day => gains(...buy, 'Sell,2025-12-19,X,100,750', `Buy,${day},X,100,800`)), [[0], [-250], [0], [-250]]);
  // One purchase replaces the shares of one sale only, and not its own rest (Revenue Ruling 56-602).
  // A gain is never moved.
  assert.deepEqual(gains(...buy, 'Sell,2025-12-01,X,50,375', 'Sell,2025-12-02,X,50,375', 'Buy,2025-12-10,X,60,480'), [0, -100]);
  assert.deepEqual(gains('Buy,2025-12-01,X,100,1000', 'Sell,2025-12-10,X,50,375'), [-125]);
  assert.deepEqual(gains(...buy, 'Sell,2025-12-01,X,50,900', 'Buy,2025-12-10,X,60,480'), [400]);
});

test('TIAA Quicken file, with and without closing tags', () => {
  const body = end => `OFXHEADER:100\r\n<OFX><SONRS><FI><ORG>TIAA${end('ORG')}</FI></SONRS><INVSTMTRS><INVACCTFROM><ACCTID>123456${end('ACCTID')}</INVACCTFROM>
<DTASOF>20261130170000.000[-5:EST]${end('DTASOF')}
<INVPOSLIST><POSOTHER><INVPOS><SECID><UNIQUEID>1${end('UNIQUEID')}</SECID><UNITS>2${end('UNITS')}<MKTVAL>250.5${end('MKTVAL')}</INVPOS></POSOTHER>
<POSOTHER><INVPOS><SECID><UNIQUEID>2${end('UNIQUEID')}</SECID><UNITS>7${end('UNITS')}<MKTVAL>70${end('MKTVAL')}</INVPOS></POSOTHER></INVPOSLIST>
<INVBAL><AVAILCASH>0${end('AVAILCASH')}</INVBAL></INVSTMTRS><SECLIST><OTHERINFO><SECINFO><SECID><UNIQUEID>1${end('UNIQUEID')}</SECID>
<SECNAME>Stocks &amp; Co${end('SECNAME')}</SECINFO></OTHERINFO></SECLIST></OFX>`;
  for (const end of [() => '\r\n', tag => `</${tag}>`]) {
    const [a] = readFile(body(end));
    assert.deepEqual([a.name, a.to], ['TIAA …3456', '2026-11-30']);
    assert.equal(a.cash, 0);
    assert.deepEqual(a.funds, { 'Stocks & Co': [{ date: null, shares: 2, value: 250.5, cost: null }], 2: [{ date: null, shares: 7, value: 70, cost: null }] });
  }
});

// What a file gives: name, cash, and [date, shares, value, cost] for each purchase of a fund.
const read = (...lines) => readFile(lines.join('\n')).map(a => [a.name, a.cash, Object.fromEntries(Object.entries(a.funds).map(([fund, lots]) => [fund, lots.map(l => [l.date, l.shares, l.value, l.cost])]))]);

test('IBKR Flex Query, as XML and as CSV', () => {
  const position = (symbol, level, open, shares, value, cost, more = '') => `<OpenPosition accountId="U0001234" currency="USD" fxRateToBase="1" assetCategory="STK" symbol="${symbol}" reportDate="20261229" position="${shares}" positionValue="${value}" costBasisMoney="${cost}" levelOfDetail="${level}" openDateTime="${open}" ${more}/>`;
  const xml = lines => `<FlexQueryResponse><FlexStatements><FlexStatement>${lines.join('\n')}</FlexStatement></FlexStatements></FlexQueryResponse>`;
  const lines = [position('BRK B', 'SUMMARY', '', 3, 1500, 900), position('BRK B', 'LOT', '20200109;100900', 1, 500, 200), position('BRK B', 'LOT', '20260401;100900', 2, 1000, 700),
    position('X&amp;Y', 'SUMMARY', '', 1, 10, 5), position('VXUS', 'SUMMARY', '', 9, 900, 800).replace('20261229', '20261228'), position('SAP', 'SUMMARY', '', 1, 9, 9).replace('"USD"', '"EUR"'),
    '<CashReportCurrency accountId="U0001234" currency="BASE_SUMMARY" endingCash="12.5" />', '<Trade accountId="U0001234" symbol="BRK B" buySell="BUY" tradeDate="20260401" />'];
  const [a] = readFile(xml(lines));
  assert.deepEqual([a.id, a.name, a.cash, a.bought, a.to], ['IBKR U0001234', 'IBKR …1234', 12.5, { 'BRK.B': '2026-04-01' }, '2026-12-29']);
  // The position of the day before is not there.
  assert.deepEqual(a.funds, { 'BRK.B': [{ date: '2020-01-09', shares: 1, value: 500, cost: 200 }, { date: '2026-04-01', shares: 2, value: 1000, cost: 700 }], 'X&Y': [{ date: null, shares: 1, value: 10, cost: 5 }], SAP: [{ date: null, shares: 1, value: 9, cost: null }] });
  assert.deepEqual([a.currencies, a.cashIn], [{ SAP: 'EUR' }, undefined]);
  const [euro] = readFile(xml([...lines, '<AccountInformation accountId="U0001234" accountType="Individual" currency="EUR" />']));
  assert.deepEqual([euro.cash, euro.cashIn], [12.5, 'EUR']);
  assert.deepEqual(read('"ClientAccountID","CurrencyPrimary","FXRateToBase","AssetClass","Symbol","ReportDate","Quantity","PositionValue","CostBasisMoney","LevelOfDetail","OpenDateTime"',
    '"U1","USD","1","STK","VTI","20261229","2","600","400","SUMMARY",""', '"U2","USD","1","STK","VTI","20261229","1","300","250","LOT","20260401;100900"', '"ClientAccountID","CurrencyPrimary","EndingCash"', '"U1","BASE_SUMMARY","7"'),
  [['IBKR U1', 7, { VTI: [[null, 2, 600, 400]] }], ['IBKR U2', null, { VTI: [['2026-04-01', 1, 300, 250]] }]].map(([name, ...rest]) => [name.replace(' ', ' …'), ...rest]));
  assert.throws(() => readFile(xml(lines.slice(-1))), /Add the section "Open Positions"/);
});

test('the sales in the files of IBKR', () => {
  const head = ['Statement,Header,Field Name,Field Value', 'Statement,Data,Period,"January 1, 2026 - May 15, 2026"', 'Account Information,Header,Field Name,Field Value', 'Account Information,Data,Account,U0001234',
    'Realized & Unrealized Performance Summary,Header,Asset Category,Symbol,Cost Adj.,Realized S/T Profit,Realized S/T Loss,Realized L/T Profit,Realized L/T Loss,Realized Total',
    ...['VTI,0,0,0,90,0,90', 'VT,0,20,-50,70,0,40', 'BND,0,0,-9,0,0,-9'].map(r => `Realized & Unrealized Performance Summary,Data,Stocks,${r}`), 'Trades,Header,DataDiscriminator,Asset Category,Currency,Symbol,Date/Time,Quantity,T. Price,Realized P/L,Code'];
  const line = (level, symbol, date, quantity, result, code, kind = 'Stocks,USD') => `Trades,Data,${level},${kind},${symbol},"${date}, 10:00:00",${quantity},1,${result},${code}`;
  const sales = (...lines) => { const [a] = readFile([...head, ...lines].join('\n')); return [a.sold?.map(s => [s.date, s.fund, s.gain, s.short]), a.notes.join()]; };
  assert.deepEqual(sales(), [undefined, '']);
  // Closed lots win over the summary. The other fund and the option have no part in it.
  assert.deepEqual(sales(line('Order', 'VTI', '2026-02-03', 5, 0, 'O'), line('Order', 'VTI', '2026-03-04', -5, 60, 'C'), line('Trade', 'VTI', '2026-03-04', -5, 60, 'C'), line('ClosedLot', 'VTI', '2020-01-02', 3, 70, 'LT'), line('ClosedLot', 'VTI', '2026-02-03', 2, -10, 'ST'),
    line('Order', 'VTI C', '2026-03-05', -1, 99, 'C', 'Equity and Index Options,USD'), line('Order', 'SAP', '2026-03-05', -1, 99, 'C', 'Stocks,EUR')), [[['2026-03-04', 'VTI', 70, false], ['2026-03-04', 'VTI', -10, true]], 'The sales of SAP are not in dollars, so the page does not count their gains. The US tax takes the exchange rate of each day.']);
  assert.deepEqual(sales(line('Order', 'VTI', '2026-03-04', -5, 60, 'C'), line('Order', 'VTI', '2026-03-05', -5, 30, 'C'), line('Order', 'VT', '2026-03-04', -5, 60, 'C'), line('Order', 'VT', '2026-03-09', -5, -20, 'C'), line('Order', 'BND', '2026-04-04', -5, -9, 'C')),
    [[['2026-03-04', 'VTI', 60, false], ['2026-03-05', 'VTI', 30, false], ['2026-03-09', 'VT', -30, true], ['2026-03-09', 'VT', 70, false], ['2026-04-04', 'BND', -9, true]], '']);
  const [[, unknown], note] = sales(line('ClosedLot', 'VTI', '2020-01-02', 3, 70, 'LT'), line('Order', 'BND', '2026-04-04', -5, -9, 'C'), line('Order', 'NEW', '2026-04-04', -5, 7, 'C'));
  assert.deepEqual([unknown, /closed lots of VTI/.test(note), /the sales of NEW were short-term/.test(note)], [['2026-04-04', 'NEW', 7, true], true, true]);
  head[1] = 'Statement,Data,Period,"March 19, 2026 - April 15, 2026"';
  assert.match(sales()[1], /starts on 2026-03-19/);

  const flex = (...lines) => readFile(`<FlexQueryResponse><OpenPosition accountId="U1" currency="USD" assetCategory="STK" symbol="VTI" position="1" positionValue="9" costBasisMoney="5" levelOfDetail="SUMMARY" />${lines.join('')}</FlexQueryResponse>`)[0];
  const row = (tag, level, symbol, gain, more) => `<${tag} accountId="U1" currency="USD" assetCategory="STK" symbol="${symbol}" levelOfDetail="${level}" fifoPnlRealized="${gain}" ${more} />`;
  const a = flex(row('Trade', 'EXECUTION', 'VTI', -25, 'buySell="SELL" tradeDate="20260304"'), row('Lot', 'CLOSED_LOT', 'VTI', -30, 'tradeDate="20260304" buySell="SELL" notes="ST"'), row('WashSale', 'WASH_SALE', 'VTI', 12.5, 'notes="ST;W"'), row('Lot', 'CLOSED_LOT', 'VTI', 5, 'tradeDate="2026-03-04;10:00:00" notes="LT"'),
    row('Trade', 'EXECUTION', 'BRK B', 8, 'buySell="SELL" tradeDate="20260305"'));
  assert.deepEqual(a.sold.map(s => [s.date, s.fund, s.gain, s.short]), [['2026-03-04', 'VTI', -30, true], ['2026-03-04', 'VTI', 12.5, true], ['2026-03-04', 'VTI', 5, false], ['2026-03-05', 'BRK.B', 8, true]]);
  assert.match(a.notes.join(), /the sales of BRK\.B were short-term/);
  assert.equal(flex().sold, undefined);
});

test('lists of positions from US brokers', () => {
  // Fidelity: "**" marks the cash fund, and the text below the table is not a position.
  assert.deepEqual(read('Account Number,Account Name,Symbol,Description,Quantity,Last Price,Last Price Change,Current Value,Today\'s Gain/Loss Dollar,Cost Basis Total,Average Cost Basis,Type',
    'X00000001,Individual,FCASH**,HELD IN FCASH,,,,$70.50,,,,Cash,', 'X00000001,Individual,VTI,VANGUARD TOTAL STOCK MKT,10,$300.00,+$1.00,$3000.00,+$1.00,$2500.00,$250.00,Cash,', 'X00000001,Individual, -VTI270115C300,VTI JAN 15 2027 $300 CALL,1,$1.00,,$100.00,,$90.00,,Margin,',
    '200000002,Roth IRA,Pending Activity,,,,,$5.00,,,,,', '200000002,Roth IRA,FXAIX,FIDELITY 500 INDEX FUND,1,$200.00,,$200.00,,--,--,Cash,', '"The data and information in this spreadsheet is provided to you solely for your use."', '"Date downloaded 12/29/2026 5:00 p.m ET"'),
  [['Individual …0001', 70.5, { VTI: [[null, 10, 3000, 2500]] }], ['Roth IRA …0002', 5, { FXAIX: [[null, 1, 200, null]] }]]);
  // Schwab: the name of the account is a line above its table.
  assert.deepEqual(read('"Positions for All-Accounts as of 05:00 PM ET, 2026/12/29"', '', '"Individual ...111"', '"Symbol","Description","Qty (Quantity)","Price","Mkt Val (Market Value)","Cost Basis","Gain $ (Gain/Loss $)"', '"VTI","VANGUARD TOTAL","10","300.00","$3,000.00","$2,500.00","$500.00"',
    '"Cash & Cash Investments","--","--","--","$12.25","--","--"', '"Account Total","","--","--","$3,012.25","$2,500.00","$500.00"', '', '"Roth_IRA ...222"', '"Symbol","Description","Qty (Quantity)","Price","Mkt Val (Market Value)","Cost Basis"', '"BRK/B","BERKSHIRE","1","500","$500.00","$90.00"', '"Account Total","","","","$500.00","$90.00"'),
  [['Individual …111', 12.25, { VTI: [[null, 10, 3000, 2500]] }], ['Roth_IRA …222', null, { 'BRK.B': [[null, 1, 500, 90]] }]]);
  assert.equal(read('"Positions for account Joint ...333 as of 05:00 PM ET, 2026/12/29"', 'Symbol,Quantity,Price', 'VTI,1,300')[0][0], 'Joint …333');
  // Vanguard: the positions, then the transactions.
  assert.deepEqual(read('Account Number,Investment Name,Symbol,Shares,Share Price,Total Value,', '12345678,VANGUARD TOTAL BOND MARKET ETF,BND,10,70,700,', '12345678,VANGUARD FEDERAL MONEY MARKET,VMFXX,5,1,5,', '', 'Account Number,Trade Date,Settlement Date,Transaction Type,Investment Name,Symbol,Shares,Share Price', '12345678,2026-01-02,2026-01-05,Buy,VANGUARD TOTAL BOND MARKET ETF,BND,10,70'),
    [['Account …5678', 5, { BND: [[null, 10, 700, null]] }]]);
  // E*TRADE: the cost is the price paid for one share.
  assert.deepEqual(read('Account Summary', 'Account,Net Account Value,Total Gain $', '"Individual Brokerage -0000",812.20,0', '', 'View Summary - All Positions', 'Filters applied:', 'Symbol,Last Price $,Quantity,Price Paid $,Total Gain $,Value $', 'VTI,300,2,200,200,600', 'CASH,,,,,212.20', 'TOTAL,,,,200,812.20', 'Generated at Dec 29 2026'),
    [['Individual Brokerage -0000', 212.2, { VTI: [[null, 2, 600, 400]] }]]);
  // Merrill has the gain, Webull the cost of one share, and J.P. Morgan notes below the table.
  assert.deepEqual(read('Symbol,Description,Quantity,Value,Unrealized Gain/Loss ($)', 'VTI,VANGUARD TOTAL,2,"$600.00","$200.00"'), [['Imported account', null, { VTI: [[null, 2, 600, 400]] }]]);
  assert.deepEqual(read('Symbol,Name,Quantity,Last_Price,Average Cost', 'VTI,Vanguard Total,2,300,150'), [['Imported account', null, { VTI: [[null, 2, 600, 300]] }]]);
  assert.deepEqual(read('Description,Ticker,Quantity,Value,Cost', 'VANGUARD TOTAL,VTI,2,600,400', 'FOOTNOTES', 'M,"Some shares are not available."'), [['Imported account', null, { VTI: [[null, 2, 600, 400]] }]]);
  // TIAA: the ticker is inside the name.
  assert.deepEqual(read('EXAMPLE 403(B) PLAN', 'Your Investments,Shares,Market Value', 'Vanguard Institutional Index (VIIIX),2,"$1,000.50"', 'Total,,"$1,000.50"'), [['EXAMPLE 403(B) PLAN', null, { VIIIX: [[null, 2, 1000.5, null]] }]]);
});

test('a spreadsheet of the visitor, with a line for each purchase', () => {
  assert.deepEqual(read('Account,Symbol,Shares,Value,Cost,Purchase date', 'Brokerage,VTI,10,3000,2000,2020-01-09', 'Brokerage,VTI,1,300,290,4/1/2026', 'Brokerage,Cash,,50,,', 'My IRA,A fund without a ticker,1,99,,'),
    [['Brokerage', 50, { VTI: [['2020-01-09', 10, 3000, 2000], ['2026-04-01', 1, 300, 290]] }], ['My IRA', null, { 'A fund without a ticker': [[null, 1, 99, null]] }]]);
  assert.deepEqual(read('Ticker,Quantity,Price', 'vti,2,300', 'VTI,2,300', 'SAP.DE,1,100', 'VXUS,3,'), [['Imported account', null, { vti: [[null, 2, 600, null]], VTI: [[null, 2, 600, null]], VXUS: [[null, 3, null, null]] }]]);   // the page asks for the price of VXUS
  const [mixed] = readFile('Symbol,Shares,Value,Cost,Currency\nSAP,1,9,5,EUR\nVXUS,,,,USD\nVTI,1,300,200,USD\nCash,,7,,EUR\nCash,,8,,USD\nABC,1,9,5,XXX');
  assert.deepEqual([mixed.funds, mixed.currencies, mixed.cash, mixed.cashIn], [{ SAP: [{ date: null, shares: 1, value: 9, cost: null }], VTI: [{ date: null, shares: 1, value: 300, cost: 200 }] }, { SAP: 'EUR' }, 7, 'EUR']);
  assert.match(mixed.notes.join(), /SAP is in EUR.* VXUS, Cash in USD, ABC\./);
});

test('another file is refused, with the reason', () => {
  for (const [text, why] of [['a,b\n1,2', /this is not a file/], ['', /this is not a file/], ['PK\u0003\u0004', /cannot read Excel or PDF/], ['%PDF-1.7', /cannot read Excel or PDF/],
    ['Run Date,Action,Symbol,Quantity,Price,Amount\n12/01/2026,BOUGHT,VTI,1,300,-300', /lists trades/]]) assert.throws(() => readFile(text), why, text);
});

test('the name of an account shows its type', () => {
  const types = { plan: ['ACME 401(K) …2', 'X 403(B) PLAN', 'X 457(B) PLAN', 'Y 401(A) RETIREMENT PLAN', 'Roth 401(k)', 'His 401k', 'BrokerageLink …3'], ira: ['Roth IRA …2', 'Traditional IRA', 'ROTH …1'],
    hsa: ['His HSA …7', 'Health Savings Account'], taxable: ['Individual …1', 'Joint WROS', 'Robinhood Individual'], undefined: ['TIAA …3456', 'IBKR …4567', 'Account …1', 'Fund 4015', 'Miranda'] };
  for (const [type, names] of Object.entries(types)) for (const name of names) assert.equal(String(typeOf(name)), type, name);
});

test('a holding keeps its lots only if every cost is known', () => {
  const lots = [{ date: null, shares: 1, value: 10, cost: 5 }, { date: '2026-01-02', shares: 1, value: 10, cost: 12 }];
  const kept = lots.map(({ value, ...l }) => l);
  assert.deepEqual(holding('A', lots), { fund: 'A', value: 20, cost: 17, lots: kept });
  assert.deepEqual(holding('A', [lots[1]]), { fund: 'A', value: 10, cost: 12, lots: [kept[1]] });
  assert.deepEqual(holding('A', [lots[0]]), { fund: 'A', value: 10, cost: 5, shares: 1 });   // it says no more than the cost
  assert.deepEqual(holding('A', [lots[0], { shares: 2, value: 3, cost: null }]), { fund: 'A', value: 13, cost: null, shares: 3 });
  assert.deepEqual(holding('A', [{ ...lots[1], value: null }]), { fund: 'A', value: null, cost: 12, lots: [kept[1]] });
});

test('a holding is in whole cents', () => {
  const h = holding('F', [{ date: '2026-01-02', shares: 3, value: 0.1, cost: 1.005 }, { date: null, shares: 1, value: 0.2, cost: 1234.56789 }]);
  assert.deepEqual([h.value, h.cost], [0.3, 1235.57]);
  assert.equal(h.lots[1].cost, 1234.56789);
});

test('a saved file comes back the same, and a damaged one is refused', () => {
  const state = { clean: true, mode: 'harvest', losses: null, band: 5, smallest: 50, home: 'Japan', homeOnly: true, currency: 'EUR', rates: { EUR: { rate: 1.1, at: '2026-02-01' } }, use: { funds: true, rates: false }, keys: { marketdata: 'k' }, known: { G: 1, H: null }, names: { F: 'F Fund' }, classes: [{ name: 'Cash', target: 0, dollars: true, bonds: true }, { name: 'Stocks', target: 100, dollars: true, buy: [{ fund: 'F', price: 3, at: '2026-02-01', currency: 'EUR' }] }],
    accounts: [{ name: 'A', type: 'ira', rate: 9.3, short: 12, cash: 5, leave: true, cashIn: 'GBP', notes: ['n'], oldest: ['F'], sold: [{ date: '2026-01-02', fund: 'F', gain: -3.5, short: true }], bought: { F: '2026-01-02' }, prices: { X: { price: 3, date: '2026-01-02' } },
      from: '2026-01-01', to: '2026-02-01', trades: [{ date: '2026-01-02', fund: 'F', buy: true, shares: 1, amount: 2, price: null }],
      holdings: [{ fund: 'F', cls: 1, auto: true, check: true, value: 3, cost: 2, shares: 1, price: 3, at: '2026-02-01', currency: 'EUR', lots: [{ date: '2026-01-02', shares: 1, cost: 2 }, { date: null, shares: null, cost: null }] }, { fund: '', cls: null, value: null, cost: null }] }] };
  assert.deepEqual(readSaved(JSON.stringify(state)), state);
  for (const cls of [[60, 40], [null, 100], []]) {
    const mixed = structuredClone(state);
    mixed.accounts[0].holdings[0].cls = cls;
    assert.deepEqual(readSaved(JSON.stringify(mixed)), mixed);
  }
  const damage = [s => delete s.classes, s => s.classes = [], s => s.mode = 'x', s => s.losses = '1', s => s.band = '1', s => s.smallest = '1', s => s.home = 'Atlantis', s => s.home = null, s => s.homeOnly = 'yes', s => s.classes[1].target = 'a', s => s.accounts = {},
    s => s.accounts[0].type = 'toString', s => s.accounts[0].cash = '5', s => s.accounts[0].rate = '5', s => s.accounts[0].short = '5', s => s.accounts[0].holdings[0].cls = 2, s => s.accounts[0].holdings[0].cls = 'length', s => s.accounts[0].holdings[0].cls = ['60', 40], s => s.accounts[0].holdings[0].cls = [50, 25, 25], s => s.known.G = 2, s => s.accounts[0].bought.F = '1/2/26', s => s.accounts[0].holdings[0].fund = 1,
    s => s.accounts[0].holdings[0].lots = [], s => s.accounts[0].holdings[0].lots[0].shares = '3', s => s.accounts[0].holdings[0].lots[0].date = '1/2/26', s => s.accounts[0].notes = [{}], s => s.accounts[0].oldest = [1], ...[null, { date: '1/2/26' }, { gain: '3' }, { short: null }, { fund: 1 }].map(wrong => s => s.accounts[0].sold = [wrong && { ...s.accounts[0].sold[0], ...wrong }]), s => s.accounts[0].wait = { X: [{}] }, s => s.accounts[0].holdings[1] = null];
  damage.push(...['auto', 'check'].map(key => s => s.accounts[0].holdings[0][key] = 'yes'), ...[null, 3, { price: '3', date: '2026-01-02' }, { price: 0, date: '2026-01-02' }, { price: 3, date: '1/2/26' }].map(v => s => s.accounts[0].prices.X = v),
    s => s.names.F = 1, ...['1/2/26', null, 5].flatMap(v => [s => s.accounts[0].from = v, s => s.accounts[0].to = v]), ...[null, [], {}, [null]].map(v => s => s.accounts[0].trades = v),
    ...[{ date: '1/2/26' }, { fund: null }, { buy: 'yes' }, { shares: 0 }, { shares: null }, { amount: '2' }, { price: '2' }].map(v => s => Object.assign(s.accounts[0].trades[0], v)));
  damage.push(...['bonds', 'dollars', 'leave', 'currency', 'cashIn'].flatMap(key => [s => s, s => s.classes[0], s => s.classes[1], s => s.accounts[0], s => s.accounts[0].holdings[0]].filter(at => key in at(state)).map(at => s => at(s)[key] = { amount: 'x' })),
    ...['shares', 'price', 'at'].map(key => s => s.accounts[0].holdings[0][key] = 'x'), s => s.classes[1].buy = {}, s => s.classes[1].buy[0].fund = 1, s => s.classes[1].buy[0].price = 'x',
    s => s.rates.EUR.rate = 0, s => s.rates.EUR = 1.1, s => s.rates.EUR.at = 'x', s => s.rates.XXX = s.rates.EUR, s => s.use.funds = 1, s => s.keys.marketdata = 1, s => s.keys = { a: {} });
  for (const change of damage) {
    const bad = structuredClone(state);
    change(bad);
    assert.throws(() => readSaved(JSON.stringify(bad)), /damaged/, String(change));
  }
  // The first version of the page saved the lots without shares.
  const old = structuredClone(state);
  old.accounts[0].holdings[0].lots = [{ value: 3, cost: 2 }];
  const read = readSaved(JSON.stringify(old)).accounts[0];
  assert.deepEqual([read.holdings[0].lots, read.notes.length], [undefined, 2]);
  // An older version had the emergency fund apart from the cash.
  for (const [emergency, cash, now] of [[{ amount: 900 }, { target: 100, dollars: true }, { target: 1000, dollars: true, bonds: true }], [{ amount: 900, cash: true }, { target: 5 }, { target: 900, dollars: true }], [{ amount: null }, { target: 5 }, { target: 5 }], [{ amount: '9' }, { target: 5 }, { target: 5 }]]) {
    const apart = { ...structuredClone(state), emergency };
    apart.classes[0] = { name: 'Cash', ...cash };
    const back = readSaved(JSON.stringify(apart));
    assert.deepEqual([back.emergency, back.classes[0]], [undefined, { name: 'Cash', ...now }]);
  }
  // An older version had the funds without a price in a list of their own.
  const waiting = structuredClone(state);
  waiting.accounts[0].wait = { G: [{ shares: 1, value: null, cost: 2, date: '2026-01-02' }, { date: null, shares: 2, value: null, cost: 3 }], X: [{ shares: 4, value: null, cost: null }] };
  const [moved] = readSaved(JSON.stringify(waiting)).accounts;
  assert.deepEqual([moved.wait, ...moved.holdings.slice(2)], [undefined, { fund: 'G', value: null, cost: 5, cls: 1, lots: [{ date: '2026-01-02', shares: 1, cost: 2 }, { date: null, shares: 2, cost: 3 }] }, { fund: 'X', value: null, cost: null, cls: null, shares: 4 }]);
  for (const text of [null, '', 'null', '[]', '{"a":']) assert.throws(() => readSaved(text), /damaged/);
});

test('the invented accounts of older versions do not come back, and what the visitor typed stays', () => {
  const held = (fund, value, more) => ({ fund, cls: 0, value, cost: null, ...more });
  const vti = [held('VTI', 60000, { cost: 39000, lots: [{ date: '2021-10-31', shares: 120, cost: 18000 }] }), held('VTI', 71000, { cost: 35000 })], vxus = held('VXUS', 9000, { cost: 11000 });
  const roth = [held('VTI', 20000), held('VTI', 23858.8, { shares: 66.6667, price: 357.882 })];
  const work = [held('S&P 500 fund', 10000), held('Foreign stock fund', 0), held('Bond fund', 30000)], mine = held('BND', 700, { shares: 10 });
  const account = (name, cash, ...holdings) => ({ name, type: 'ira', cash, holdings });
  const read = (...accounts) => readSaved(JSON.stringify({ example: true, mode: 'rebalance', classes: [{ name: 'Cash', target: 100 }], accounts }));
  for (const [v, r] of [[vti[0], roth[1]], [vti[1], roth[0]]]) {
    const back = read(account('Brokerage', 5000, v, vxus), account('Mine', 1, mine), account('Roth IRA', 0, r), account('401(k) at work', 0, ...work));
    assert.deepEqual([back.example, back.accounts], [undefined, [account('Mine', 1, mine)]]);
  }
  // A holding, the cash or a number that the visitor typed stays, and the invented holdings next to it go.
  assert.deepEqual(read(account('Brokerage', 5000, vti[0], mine), account('Roth IRA', 12, roth[1])).accounts, [account('Brokerage', 5000, mine), account('Roth IRA', 12)]);
  const typed = [account('Brokerage', 5000, held('VTI', 60000, { cost: 39001 })), account('Mine', 5000, vti[0]), account('Roth IRA', 0), account('constructor', 0, roth[0])];
  assert.deepEqual(read(...typed).accounts, typed);
  // The page saves `clean`, so a visitor who owns exactly these numbers keeps them, also after a second visit.
  const own = [account('Brokerage', 5000, vti[1], vxus)], again = text => readSaved(JSON.stringify(text));
  const saved = { clean: true, mode: 'rebalance', classes: [{ name: 'Cash', target: 100 }], accounts: own };
  assert.deepEqual(again(again(saved)).accounts, own);
  assert.deepEqual(again({ ...again({ ...saved, clean: undefined }), accounts: own }).accounts, own);
});

test('the class of a fund comes from its name, and only if one class fits best', () => {
  const plain = ['Cash', 'US stocks', 'International stocks', 'Bonds'], sizes = ['Cash', 'Large US', 'Small US', 'Global Large', 'Global Small'];
  const fine = ['Cash', 'US stocks', 'Developed markets', 'Emerging markets', 'US bonds', 'International bonds', 'TIPS', 'Real estate', 'Gold'];
  const all = [null, 91, 9, null, null], abroad = [null, null, null, 91, 9];   // small companies too
  const names = {   // the class in each of the three lists, null: the visitor picks it
    'Vanguard Total Stock Market ETF': [1, all, 1],
    'Vanguard 500 Index Fund Admiral Shares': [1, 1, 1],
    'Invesco QQQ Trust, Series 1': [1, null, 1],   // the name does not say the size
    'Nuveen Equity Index Fund': [null, null, null],   // nor the market
    'Fidelity ZERO Total Market Index Fund': [null, null, null],
    'Avantis U.S. Equity ETF': [1, null, 1],
    'Avantis International Equity ETF': [2, null, 2],
    'Avantis U.S. Small Cap Value ETF': [1, 2, 1],
    'iShares Latin America 40 ETF': [2, null, 3],
    'iShares S&P/TSX 60 Index ETF': [null, null, null],
    'iShares Russell 2000 ETF': [1, 2, 1],
    'iShares Micro-Cap ETF': [null, null, null],
    'State Street SPDR S&P MIDCAP 400 ETF Trust': [1, null, 1],
    'Vanguard Extended Market ETF': [1, null, 1],
    'Vanguard FTSE Developed Markets ETF': [2, abroad, 2],
    'iShares Core MSCI EAFE ETF': [2, abroad, 2],
    'iShares MSCI EAFE ETF': [2, null, 2],
    'Vanguard FTSE All-World ex-US Small-Cap ETF': [2, 4, [null, null, 73, 27, null, null, null, null, null]],
    'Vanguard FTSE Emerging Markets ETF': [2, abroad, 3],
    'Vanguard Total Bond Market ETF': [3, null, 4],
    'Vanguard Short-Term Treasury ETF': [3, null, 4],
    'Vanguard Total International Bond ETF': [3, null, 5],
    'Schwab U.S. TIPS ETF': [3, null, 6],
    'Vanguard Real Estate ETF': [null, null, 7],
    'iShares Gold Trust': [null, null, 8],
    'Bond fund': [3, null, null],
  };
  for (const [name, want] of Object.entries(names)) assert.deepEqual([plain, sizes, fine].map(list => guessClass({ name }, list)), want, name);
  for (const name of ['Vanguard Target Retirement 2055 Fund', 'iShares Core 60/40 Balanced Allocation ETF', 'ProShares UltraPro QQQ', 'ProShares Short S&P500',
    'Direxion Daily S&P 500 Bull 3X ETF', 'JPMorgan Equity Premium Income ETF', 'iShares 0-3 Month Treasury Bond ETF', 'ProShares VIX Short-Term Futures ETF', 'WisdomTree Bloomberg US Dollar Bullish Fund', 'iShares Bitcoin Trust ETF', 'Friends and family', '']) {
    for (const list of [plain, sizes, fine]) assert.equal(guessClass({ name }, list), null, name);
  }
  const world = { name: 'Vanguard Total World Stock ETF' }, us = { name: 'Vanguard Total Stock Market ETF' };
  assert.deepEqual([world, us].map(f => guessClass(f, ['Cash', 'Global stocks', 'Fixed income'])), [1, 1]);
  assert.equal(guessClass(us, ['Cash', 'US growth', 'US value']), null);
  // A name without a size gives no split.
  assert.deepEqual([us, { name: 'iShares MSCI USA ETF' }].map(f => guessClass(f, ['Cash', 'US stocks', 'US small cap'])), [[null, 91, 9], null]);
  const company = type => ({ name: 'Pacific Bond', type });   // the name of a company says nothing
  assert.deepEqual(['Common Stock', 'American Depositary Receipt', 'REIT'].map(t => [plain, sizes, fine].map(list => guessClass(company(t), list))), [[1, null, 1], [2, null, null], [1, null, 7]]);
});

test('the listing comes from the exact ticker in the US', () => {
  const row = (symbol, instrument_name, country = 'United States', instrument_type = 'Common Stock', exchange = 'NYSE') => ({ symbol, instrument_name, country, instrument_type, exchange });
  const read = (ticker, ...data) => readListing({ data }, ticker);
  assert.deepEqual(read('VO', row('VO', 'Other', 'Canada'), row('VOO', 'Longer'), row('VO', 'Mid', 'United States', 'ETF')), { name: 'Mid', type: 'ETF', doubt: false });
  assert.equal(read('VO', row('VOO', 'Longer'), row('VO', 'Other', 'Canada')), null);
  const toronto = (name, type, exchange = 'TSX') => row('S', name, 'Canada', type, exchange);
  assert.deepEqual([
    read('S', row('S', 'Shop Inc.'), toronto('Shop Inc.', 'Common Stock')), read('S', row('S', 'Holding N.V.')), read('S', row('S', 'Service plc')),
    read('S', row('S', 'Apple'), toronto('Apple', 'Depositary Receipt')), read('S', row('S', 'Shop Inc.'), toronto('Other Inc.', 'Common Stock')), read('S', row('S', 'AGCO Selection')),
  ].map(r => r.doubt), [true, true, true, false, false, false]);
  assert.equal(guessClass(read('S', row('S', 'Service plc')), ['Cash', 'US stocks']), null);
  for (const reply of [null, {}, { data: 'x' }, { data: [null, { symbol: 'S' }] }, { code: 429, status: 'error' }]) assert.equal(readListing(reply, 'S'), null);
});

test('the funds that a search finds, and the prices', () => {
  const row = (symbol, instrument_name, country = 'United States') => ({ symbol, instrument_name, country });
  assert.deepEqual(readMatches({ data: [row('VTI', 'Total Stock Market ETF'), row('VTI', 'Total Stock Market ETF', 'Mexico'), row('SMCPBX', 'A trust'), row('BRK.B', 'Berkshire'), row('VT', 7), null] }), { VTI: 'Total Stock Market ETF', 'BRK.B': 'Berkshire' });
  for (const reply of [null, {}, { data: 'x' }, { status: 'error' }]) assert.deepEqual(readMatches(reply), {});
});

test('the prices of CNBC', () => {
  const got = (symbol, last, last_time = '2026-12-30', more) => ({ symbol, code: 0, type: 'STOCK', currencyCode: 'USD', last, last_time, ...more });
  const reply = (...rows) => ({ FormattedQuoteResult: { FormattedQuote: rows } }), price = (price, at) => ({ price, at, currency: 'USD' });
  assert.deepEqual(readPrices(reply(got('VTI', '359.52', '2026-12-30T19:59:59.000-0500'), got('BRK.A', '880,123.50', '2026-12-31T10:00:00.000-0500'), got('VTSAX', '175.10', '2026-12-29', { type: 'FUND' }), got('SPY', '700.00')), ['VTI', 'BRK.A', 'VTSAX']),
    { VTI: price(359.52, '2026-12-30'), 'BRK.A': price(880123.5, '2026-12-31'), VTSAX: price(175.1, '2026-12-29') });
  const bad = [got('A', '0.00'), got('A', null), got('A', 'N/A'), got('A', '5', null), got('A', '5', undefined, { type: 'INDEX' }), got('A', '5', undefined, { currencyCode: 'GBP' }), { symbol: 'A', code: 1 }, null];
  for (const row of bad) assert.deepEqual(readPrices(reply(row), ['A']), {});
  for (const wrong of [null, {}, { error: 'x' }, { FormattedQuoteResult: { FormattedQuote: 'x' } }]) assert.throws(() => readPrices(wrong, ['VTI']), /no prices/);
  assert.equal(new URL(priceQuery(['VTI', 'BRK.B'])).searchParams.get('symbols'), 'VTI|BRK.B');
  for (const no of ["X') OR 1", 'vti', '', 'TOOLONG', 'A&b=1']) assert.throws(() => priceQuery(['VTI', no]), /not a ticker/);
});

test('the prices of the services with a key', () => {
  const [market, alpha, cnbc] = PRICES, price = (price, at) => ({ price, at, currency: 'USD' }), late = Date.UTC(2027, 0, 1, 4, 59) / 1000;   // still Dec 31 in New York
  assert.deepEqual(PRICES.map(s => [s.id, !!s.key]), [['marketdata', true], ['alphavantage', true], ['cnbc', false]]);
  const stocks = market.query(['VTSAX', 'VTI', 'BRK.B'], 'k-1'), funds = market.query(['VTSAX', 'VFINX'], 'k-1');
  assert.deepEqual([stocks.tickers, new URL(stocks.url).searchParams.get('symbols'), new URL(stocks.url).searchParams.get('extended')], [['VTI', 'BRK.B'], 'VTI,BRK.B', 'false']);
  assert.deepEqual([funds.tickers, new URL(funds.url).pathname], [['VTSAX'], '/v1/funds/candles/D/VTSAX/']);   // one fund in one request
  for (const q of [stocks, funds]) { assert.equal(q.headers.Authorization, 'Bearer k-1'); assert.ok(!q.url.includes('k-1')); }
  assert.deepEqual(market.read({ s: 'ok', symbol: ['VTI', 'SPY', 'BRK.B'], mid: [359.5, 700, null], updated: [late, late, late] }, ['VTI', 'BRK.B']), { VTI: price(359.5, '2026-12-31'), 'BRK.B': null });
  assert.deepEqual(market.read({ s: 'ok', t: [late - 1e5, late], c: [174, 175.1] }, ['VTSAX']), { VTSAX: price(175.1, '2026-12-31') });
  assert.deepEqual(market.read({ s: 'no_data' }, ['VTSAX']), {});
  for (const wrong of [null, {}, { s: 'error' }]) assert.throws(() => market.read(wrong, ['VTI']), /no prices/);
  const q = alpha.query(['BRK.B', 'VTI'], 'a&b'), quote = (symbol, last, at = '2026-12-31') => ({ 'Global Quote': { '01. symbol': symbol, '05. price': last, '07. latest trading day': at } });
  assert.deepEqual([q.tickers, new URL(q.url).searchParams.get('symbol'), new URL(q.url).searchParams.get('apikey')], [['BRK.B'], 'BRK.B', 'a&b']);
  assert.deepEqual(alpha.read(quote('VTI', '359.5200'), ['VTI']), { VTI: price(359.52, '2026-12-31') });
  for (const none of [{ 'Global Quote': {} }, quote('SPY', '700')]) assert.deepEqual(alpha.read(none, ['VTI']), {});
  for (const bad of [quote('VTI', '0'), quote('VTI', 'x'), quote('VTI', '5', 'x')]) assert.deepEqual(alpha.read(bad, ['VTI']), { VTI: null });
  for (const [reply, status] of [[{ 'Error Message': 'the key a&b is invalid' }, 401], [{ Information: 'the limit of the key a&b' }, 429], [{ Note: 'slower' }, 429]])
    assert.throws(() => alpha.read(reply, ['VTI']), e => e.status === status && !e.message.includes('a&b'));
  for (const wrong of [null, {}]) assert.throws(() => alpha.read(wrong, ['VTI']), /no prices/);
  assert.equal(new URL(cnbc.query(['VTI', 'VTSAX']).url).searchParams.get('symbols'), 'VTI|VTSAX');
});

test('the ticker of a fund that a file only names', () => {
  const row = (symbolName, companyName, countryCode = 'US') => ({ symbolName, companyName, countryCode });
  const reply = [{ TotalMatchAvailable: '4' }, row('AAAAX', 'Acme S&P 500 Index Fund (I)'), row('AAARX', 'Acme S&P 500 Index Fund (R6)'), row('AAA', 'Acme S&P 500 Index Fund ETF Shares'), row('0AAA-GB', 'Acme S&P 500 Index Fund Admiral Shares', 'GB'), row('AAADX', 'Acme S&P 500 Index Fund Admiral Shares')];
  assert.deepEqual(['Acme S&P 500 Index Fund R6', 'ACME S&P 500 Index Fund Class I', 'Acme S&P 500 Index Fund Admiral Cl Shares', 'Acme S&P 500 Index Fund', 'Acme S&P 500 Index Fund R5'].map(name => readTicker(reply, name)), ['AAARX', 'AAAAX', 'AAADX', null, null]);
  assert.equal(readTicker([row('AX', 'One Fund'), row('BX', 'One Fund Shares')], 'One Fund'), null);   // two funds have that name
  assert.equal(readTicker([row('AX', 'One Fund of Two')], 'One Fund'), null);   // only the start is the same
  for (const wrong of [null, {}, [], [null], [{}]]) assert.equal(readTicker(wrong, 'One Fund'), null);
  const asked = name => new URL(nameQuery(name)).searchParams.get('prefix');
  assert.deepEqual([asked('Acme S&P 500 Index Fund R6'), asked('Acme Real Estate Account')], ['Acme S&P 500 Index Fund', 'Acme Real Estate Account']);
});

test('the home country of a company picks its class', () => {
  const row = (name, country) => ({ name: { value: name }, country: { value: country } });
  const read = (name, ...bindings) => readHome({ results: { bindings } }, name);
  const canada = row('Shopify', 'Canada'), us = row('Apple', 'United States');
  assert.deepEqual([read('Shopify Inc.', canada), read('Apple Inc.', canada, us), read('Other', canada, us, us)], [['Canada'], ['United States'], ['Canada', 'United States']]);
  for (const reply of [null, {}, { results: {} }, { results: { bindings: [] } }]) assert.equal(readHome(reply, 'X'), null);
  assert.ok(homeQuery('BRK.B').includes('pq:P249 "BRK.B"'));
  const pick = (home, classes, country) => guessClass({ name: 'X', type: 'Common Stock', doubt: true, home }, ['Cash', ...classes], country);
  for (const pair of [['Home country', 'Global'], ['US stocks', 'International stocks'], ['Domestic equity', 'Foreign equity']]) {
    assert.deepEqual([['United States'], ['Canada'], ['Argentina'], ['Ireland', 'United Kingdom']].map(home => pick(home, pair)), [1, 2, 2, 2], pair[0]);
  }
  const fine = ['US stocks', 'International developed', 'Emerging markets'];
  assert.deepEqual([['United States of America'], ['Kingdom of the Netherlands'], ["People's Republic of China"], ['South Korea'], ['Argentina'], ['Ireland', 'China'], null].map(home => pick(home, fine)), [1, 2, 3, 2, null, null, null]);
  assert.equal(pick(['Canada'], ['US stocks']), null);
  // The same companies for a visitor who lives in Germany, and in a country on neither list.
  assert.deepEqual([['Germany'], ['United States'], ['India']].map(home => pick(home, ['Domestic stocks', 'International stocks'], 'Germany')), [1, 2, 2]);
  assert.deepEqual([['Germany'], ['United States'], ['India']].map(home => pick(home, ['German stocks', 'International developed', 'Emerging markets'], 'Germany')), [1, 2, 3]);
  assert.deepEqual([['Argentina'], ['United States']].map(home => pick(home, ['Home country', 'International'], 'Another country')), [1, 2]);
  assert.deepEqual([COUNTRIES.length, isEmerging('South Korea'), isEmerging('Taiwan'), isEmerging('Argentina')], [51, false, true, undefined]);
});

test('the classes of the home country follow the home country', () => {
  const move = (names, from, to) => { const { classes, into } = moveHome(names.map(name => ({ name })), from, to); return [classes.map(c => c.name), into]; };
  const us = ['Cash', 'US stocks', 'International stocks', 'Bonds'], at = short => us.map(name => name.replace('US', short)), other = at('Home country');
  assert.deepEqual(move(us, 'United States', 'Australia'), [at('AU'), { 1: 2 }]);
  assert.deepEqual(move(at('AU'), 'Australia', 'United States'), [us, { 1: 2 }]);
  assert.deepEqual(move(at('AU'), 'Australia', 'Japan'), [at('JP'), { 1: 2 }]);
  assert.deepEqual(move(us, 'United States', 'Another country'), [other, { 1: 2 }]);
  // No market is known for "Another country", and without an international class the visitor picks.
  assert.deepEqual(move(other, 'Another country', 'Japan'), [at('JP'), { 1: null }]);
  assert.deepEqual(move(['Cash', 'US stocks', 'Bonds'], 'United States', 'Australia'), [['Cash', 'AU stocks', 'Bonds'], { 1: null }]);
  // Each size stays, bonds stay, and Australian funds are developed markets for a visitor in India.
  assert.deepEqual(move(['Cash', 'US large cap', 'US small cap', 'International large cap', 'International small cap', 'US bonds'], 'United States', 'Italy'),
    [['Cash', 'IT large cap', 'IT small cap', 'International large cap', 'International small cap', 'US bonds'], { 1: 3, 2: 4 }]);
  assert.deepEqual(move(['Cash', 'AU stocks', 'International developed stocks', 'Emerging markets stocks'], 'Australia', 'India')[1], { 1: 2 });
  assert.deepEqual(move(['Cash', 'IN stocks', 'International developed stocks', 'Emerging markets stocks'], 'India', 'Australia')[1], { 1: 3 });
  // A name that is in use stays with its class.
  assert.deepEqual(move(['Cash', 'US stocks', 'AU stocks', 'International stocks'], 'Australia', 'United States'), [['Cash', 'US stocks', 'AU stocks', 'International stocks'], {}]);
  assert.deepEqual(move(['US stocks', 'Home country stocks'], 'Another country', 'United States'), [['US stocks', 'Home country stocks'], { 1: null }]);
});

test('a new home country drops the tickers to buy, and bonds are found by their name', () => {
  const { classes } = moveHome([{ name: 'US stocks', target: 60, buy: [{ fund: 'VTI' }] }, { name: 'Bonds', target: 40, buy: [{ fund: 'BND' }] }], 'United States', 'Japan');
  assert.deepEqual(classes, [{ name: 'JP stocks', target: 60 }, { name: 'Bonds', target: 40, buy: [{ fund: 'BND' }] }]);
  assert.deepEqual(NAMES.filter(isBond), ['Bonds', 'US bonds']);
});

test('the short name of each country is its class', () => {
  assert.equal(new Set(COUNTRIES.map(shortOf)).size, COUNTRIES.length);
  assert.deepEqual(['United States', 'Australia', 'United Kingdom', 'Another country'].map(shortOf), ['US', 'AU', 'UK', 'Home country']);
  const stock = (home, classes, country) => guessClass({ name: 'X', type: 'Common Stock', home: [home] }, classes, country);
  for (const country of COUNTRIES.slice(0, -1)) {
    const classes = [`${shortOf(country)} stocks`, 'International stocks'];
    assert.deepEqual([stock(country, classes, country), stock(country === 'United States' ? 'Japan' : 'United States', classes, country)], [0, 1], country);
    assert.deepEqual([isForeign(classes[0], country), paysIncome(classes[0])], [country !== 'United States', false], country);
  }
  assert.equal(guessClass({ name: 'iShares MSCI Netherlands ETF', type: 'ETF' }, ['Crypto', 'International stocks', 'NL stocks'], 'Netherlands'), 2);
  assert.equal(guessClass({ name: 'Ether Trust', type: 'ETF' }, ['Crypto', 'US stocks']), 0);
  assert.deepEqual(byMarketSize([{ name: 'International stocks', target: 80 }], 'Australia').map(c => c.name), ['International stocks', 'AU stocks']);
  // A file of an older version, and one that has both names.
  const names = (home, ...classes) => readSaved(JSON.stringify({ mode: 'cash', home, classes: classes.map(name => ({ name, target: 0 })), accounts: [] })).classes.map(c => c.name);
  assert.deepEqual([names('Australia', 'Cash', 'Home country large cap'), names('Another country', 'Home country stocks'), names(undefined, 'US stocks', 'Home country stocks')],
    [['Cash', 'AU large cap'], ['Home country stocks'], ['US stocks', 'Home country stocks']]);
});

test('an index fund in several classes is split by market size', () => {
  const split = (name, classes, country) => guessClass({ name }, classes, country);
  const world = 'Vanguard Total World Stock ETF', abroad = 'Vanguard Total International Stock ETF';
  assert.deepEqual(split(world, ['Cash', 'US stocks', 'International stocks', 'Bonds']), [null, 63, 37, null]);
  assert.deepEqual(split(world, ['US stocks', 'Developed markets', 'Emerging markets']), [63, 27, 10]);
  assert.deepEqual(split(world, ['Large US', 'Small US', 'Global Large', 'Global Small']), [57, 6, 34, 3]);
  assert.deepEqual(split(world, ['Large cap', 'Mid cap', 'Small cap']), [73, 18, 9]);
  assert.deepEqual(split(world, ['Japan', 'UK', 'China', 'Rest of the world']), [6, 3, 3, 88]);
  assert.deepEqual(split(world, ['Home country', 'International'], 'Germany'), [2, 98]);
  assert.deepEqual(split(abroad, ['Canadian stocks', 'International stocks'], 'Canada'), [8, 92]);
  assert.deepEqual(split(abroad, ['US stocks', 'International developed', 'Emerging markets']), [null, 73, 27]);
  assert.deepEqual(split('iShares MSCI World ETF', ['US stocks', 'International stocks']), [70, 30]);
  assert.deepEqual(split('iShares MSCI EAFE ETF', ['Japan', 'Developed markets', 'Emerging markets']), [25, 75, null]);
  // Not an index fund, not covered, or in two classes that are equal.
  for (const [name, ...classes] of [['Vanguard Global Equity Fund', 'US stocks', 'International stocks'], ['iShares Global Tech Index', 'US stocks', 'International stocks'],
    [world, 'US stocks', 'Emerging markets'], [world, 'US growth', 'US value', 'International stocks']]) assert.equal(split(name, classes), null, name);
  assert.equal(split('iShares MSCI Emerging Markets ex China ETF', ['China', 'Emerging markets', 'US stocks']), 1);
});

test('the stock classes can take the shares of the world market', () => {
  const share = (country, ...classes) => byMarketSize(classes.map(([name, target]) => ({ name, target })), country).map(c => [c.name, c.target]);
  assert.deepEqual(share('United States', ['Cash', 5], ['US stocks', 80], ['International stocks', null], ['Bonds', 15]), [['Cash', 5], ['US stocks', 50], ['International stocks', 30], ['Bonds', 15]]);
  assert.deepEqual(share('United States', ['Large US', 62.5], ['Small US', 0], ['Global Large', 0], ['Global Small', 0], ['Bonds', 37.5]).map(c => c[1]), [35.5, 4, 21, 2, 37.5]);
  assert.deepEqual(share('United States', ['US stocks', 100]), [['US stocks', 63], ['International stocks', 37]]);
  assert.deepEqual(share('Canada', ['Canadian stocks', 80], ['International stocks', 0], ['Bonds', 20]).map(c => c[1]), [2, 78, 20]);
  assert.deepEqual(share('India', ['US stocks', 60], ['Developed markets', 0], ['Emerging markets', 0]).map(c => c[1]), [38, 16, 6]);
  assert.deepEqual(share('United States', ['Global stocks', 60], ['Bonds', 40]).map(c => c[1]), [60, 40]);
  assert.throws(() => share('United States', ['Cash', 10], ['US stocks', 0], ['Bonds', 90]), /percent you want in stocks/);
  assert.throws(() => share('United States', ['US growth', 50], ['US value', 50]), /same stocks/);
});

test('the class list: each name is read right, no class twice, own picks are never guessed', () => {
  const names = NAMES.filter(n => !n.startsWith('Home')), at = (name, type) => names[guessClass({ name, type }, names)];
  const markets = [['US', 'U.S. '], ['International developed', 'International Developed '], ['Emerging markets', 'Emerging Markets ']];
  for (const [market, text] of markets) for (const size of ['large', 'mid', 'small']) assert.equal(at(`${text}${size}-cap ETF`), `${market} ${size} cap`);
  assert.deepEqual(['Total Bond Market ETF', 'International Bond ETF', 'U.S. TIPS ETF', 'Real Estate ETF', 'Gold Trust', 'Bitcoin Trust', 'Commodity Index'].map(n => at(n)),
    ['US bonds', 'International bonds', 'TIPS (inflation-protected bonds)', 'Real estate', 'Gold', 'Crypto', 'Commodities']);
  for (const size of ['stocks', 'large cap', 'mid cap', 'small cap']) {
    const pair = ['Home country', 'International'].map(m => `${m} ${size}`), stock = { name: 'X', type: 'Common Stock' };
    assert.deepEqual(['Germany', 'United States', 'India'].map(home => guessClass({ ...stock, home: [home] }, pair, 'Germany')), size === 'stocks' ? [0, 1, 1] : [null, null, null]);
    assert.equal(guessClass({ name: 'Total World Stock Index' }, [`Global ${size}`, ...OWN]), size === 'stocks' ? 0 : null);
  }
  for (const own of OWN) for (const type of ['ETF', 'Common Stock', 'REIT']) assert.equal(guessClass({ name: 'My picks stock index', type }, [own]), null);
  const offered = (list, own, country = 'United States') => choices(list.map(name => ({ name })), own, country).groups.flatMap(g => g[1].map(([name]) => name));
  assert.deepEqual([offered(['Cash', 'US stocks', 'My picks'], 'US stocks').filter(n => /^(US stocks|Cash|My|Home)/.test(n)), offered(['US stocks', 'My picks'], 'My picks').filter(n => /^(US stocks|My)/.test(n))], [['US stocks', 'My picks 2'], ['My picks']]);
  assert.deepEqual([offered([], null), offered([], null, 'Canada'), offered([], null, 'Another country')].map(list => [list.filter(n => / stocks$/.test(n)).slice(0, 3), new Set(list).size === list.length]),
    [[['US stocks', 'International stocks', 'International developed stocks'], true], [['US stocks', 'CA stocks', 'International stocks'], true], [['US stocks', 'Home country stocks', 'International stocks'], true]]);
  assert.deepEqual(choices(OWN.map(name => ({ name })), null, 'Canada').groups.at(-1)[0], 'Other');
  // The size is a list of its own. A new market keeps the size, or takes a free one.
  const all = ['Cash', 'US large cap', 'US stocks', 'International large cap', 'Bonds'].map(name => ({ name })), of = own => choices(all, own);
  assert.deepEqual(of('US large cap').sizes, [['US large cap', 'Large cap'], ['US mid cap', 'Mid cap'], ['US small cap', 'Small cap']]);
  assert.deepEqual(of('US large cap').groups[0], ['Stocks', [['US large cap', 'US stocks'], ['International stocks', 'International stocks'], ['International developed large cap', 'International developed stocks'],
    ['Emerging markets large cap', 'Emerging markets stocks'], ['Global large cap', 'Global stocks']]]);
  assert.deepEqual(['Bonds', 'My picks', 'Large US', undefined].map(own => of(own).sizes), [[], [], [], []]);
  assert.deepEqual(of('Bonds').groups.at(-1), ['Your own choice', [['My picks', 'My picks (discretionary)']]]);
  const full = ['stocks', 'large cap', 'mid cap', 'small cap'].map(size => ({ name: `US ${size}` }));
  assert.ok(!choices(full, 'Bonds').groups[0][1].some(([, text]) => text === 'US stocks'));
});

test('own picks above their percentage are sold, first the one at a loss', () => {
  const picks = [{ fund: 'VTI', cls: 1, value: 80, cost: 80 }, { fund: 'AAPL', cls: 2, value: 12, cost: 5 }, { fund: 'SHOP', cls: 2, value: 8, cost: 11 }];
  const sold = (type, mode, holdings) => rebalance([0, 0.9, 0.1], [{ type, cash: 0, holdings }], mode).sells.map(s => [s.fund, +s.amount.toFixed(6)]);
  assert.deepEqual(sold('taxable', 'rebalance', picks), [['AAPL', 2], ['SHOP', 8]]);   // the loss of 3 covers the gain of 7 in 12
  assert.deepEqual(sold('taxable', 'cash', picks), []);
  assert.deepEqual(sold('ira', 'rebalance', [{ fund: 'VTI', cls: 1, value: 80 }, { fund: 'AAPL', cls: 2, value: 20 }]), [['AAPL', 10]]);
});

test('the last empty percentage gets what the others leave', () => {
  const run = (...targets) => targetsOf(targets.map(target => ({ target })));
  assert.deepEqual([run(0, 50, 30, null), run(33.3, null, 33.3), run(null, 60, undefined), run(90, 30, null), run(60, 30), run(null, 100)],
    [[0, 50, 30, 20], [33.3, 33.4, 33.3], [0, 60, 40], [90, 30, 0], [60, 30], [0, 100]]);
  // A class that waits for its first target does not take the rest away from another one.
  assert.deepEqual(targetsOf([{ target: 60 }, { target: null }, { target: null, ask: true }]), [60, 40, 0]);
  const split = byMarketSize([['US stocks', 50], ['International stocks', null], ['Bonds', 15], ['My picks', 5]].map(([name, target]) => ({ name, target })), 'United States');
  assert.deepEqual(split.map(c => c.target), [50, 30, 15, 5]);
  assert.deepEqual(byMarketSize([{ name: 'US stocks', target: 80 }, { name: 'International stocks', target: 0 }, { name: 'Bonds', target: null }], 'United States').map(c => c.target), [50, 30, null]);
  // No country is the US, for the split and for the list.
  assert.deepEqual(byMarketSize([{ name: 'Home country', target: 50 }, { name: 'International', target: 30 }]).map(c => c.target), [50, 30]);
  assert.deepEqual(byMarketSize([{ name: 'International stocks', target: 80 }]).map(c => c.name), ['International stocks', 'US stocks']);
  assert.ok(!choices([], null).groups.flat(3).some(name => name.startsWith('Home')));
});

test('a net loss lowers up to $3,000 of other income, after the past losses', () => {
  const accounts = [{ type: 'ira' }, { type: 'taxable' }, { type: 'taxable', short: 32 }], one = accounts.slice(0, 2);
  assert.deepEqual([[1000, 0], [5000, 0], [1000, 2500], [1000, 4000], [0, 0]].map(([loss, past]) => taxSaved(loss, past, one)), [240, 720, 120, 0, 0]);
  // A net gain of this year takes its part of the loss first.
  assert.deepEqual([[1000, -400], [1000, -1000], [5000, -1000]].map(([loss, past]) => taxSaved(loss, past, one)), [144, 0, 720]);
  assert.deepEqual([taxSaved(1000, 0, accounts), taxSaved(1000, 0, [{ type: 'ira' }]), taxSaved(1000, 0, [])], [320, 0, 0]);
});

test('tax-loss harvesting comes as close to the target, with a larger net loss', () => {
  const accounts = [{ type: 'taxable', cash: 0, holdings: [{ fund: 'A', cls: 1, value: 60, cost: 80 }, { fund: 'B', cls: 2, value: 40, cost: 30 }] }, { type: 'ira', cash: 10, holdings: [] }];
  const [plain, harvest] = ['rebalance', 'harvest'].map(mode => rebalance([0, 0.5, 0.5], accounts, mode));
  assert.equal(harvest.driftAfter.toFixed(9), plain.driftAfter.toFixed(9));
  assert.deepEqual([Math.round(harvest.gain), harvest.tax, plain.gain > harvest.gain + 1], [-20, 0, true]);
});

test('bonds go to the accounts that are not taxable, if nothing else changes', () => {
  const accounts = [{ type: 'taxable', cash: 10, holdings: [{ fund: 'A', cls: 1, value: 50, cost: 30 }] }, { type: 'ira', cash: 10, holdings: [{ fund: 'B', cls: 3, value: 10, cost: null }] }];
  const run = (income, mode = 'cash', list = accounts) => rebalance([0, 0.5, 0.3, 0.2], list, mode, 0, 0, income), bonds = (p, k) => sum(p.buys.filter(b => b.k === k && b.cls === 3));
  assert.deepEqual([bonds(run([3]), 0), Math.round(bonds(run([3]), 1))], [0, 2]);
  assert.equal(run([3]).driftAfter.toFixed(9), run([]).driftAfter.toFixed(9));
  // An account at 0% on gains still pays tax on interest.
  assert.equal(bonds(run([3], 'cash', [{ ...accounts[0], rate: 0, short: 0 }, accounts[1]]), 0), 0);
  // The target needs more bonds than the IRA can buy, so the taxable account buys the rest.
  const many = rebalance([0, 0.4, 0, 0.6], accounts, 'cash', 0, 0, [3]);
  assert.deepEqual([Math.round(bonds(many, 0)), Math.round(bonds(many, 1))], [10, 10]);
  // Bonds that are in the taxable account stay there: a move would be one more sale.
  const there = [{ type: 'taxable', cash: 0, holdings: [{ fund: 'B', cls: 3, value: 50, cost: 50 }] }, { type: 'ira', cash: 0, holdings: [{ fund: 'A', cls: 1, value: 50, cost: null }] }];
  assert.equal(rebalance([0, 0.5, 0, 0.5], there, 'rebalance', 0, 0, [3]).sells.length, 0);
  assert.deepEqual(['Bonds', 'International bonds', 'TIPS (inflation-protected bonds)', 'Real estate', 'US stocks', 'Gold', 'My picks', 'Cash'].map(paysIncome), [true, true, true, true, false, false, false, false]);
});

test('international stocks only in the taxable accounts', () => {
  const abroad = country => NAMES.filter(name => isForeign(name, country));
  assert.deepEqual(abroad().map(name => name.split(' ')[0]).filter((v, i, all) => all.indexOf(v) === i), ['International', 'Emerging', 'Global']);
  assert.ok(abroad('Japan').includes('Home country stocks') && !abroad().some(name => /^US|TIPS|^Bonds|picks|cash/i.test(name)));
  // Cash, US, international, bonds
  const accounts = [{ type: 'taxable', cash: 20, holdings: [] }, { type: 'ira', cash: 30, holdings: [{ fund: 'I', cls: 2, value: 10, cost: null }, { fund: 'U', cls: 1, value: 40, cost: null }] },
    { type: 'plan', cash: 0, holdings: [{ fund: 'M', cls: [0, 0.6, 0.4, 0], value: 0, cost: null }] }];
  const run = (targets, foreign, mode = 'rebalance', list = accounts) => rebalance(targets, list, mode, 0, 0, [], foreign), there = p => sum(p.buys.filter(b => b.k > 0 && (b.cls === 2 || Array.isArray(b.cls))));
  const [free, rule] = [[], [2]].map(f => run([0, 0.6, 0.3, 0.1], f)), left = p => p.sells.filter(s => s.fund === 'I').map(s => Math.round(s.amount));
  // What is in the IRA goes, also if the taxable account has too little cash to buy it back.
  assert.deepEqual([free.driftAfter < 1e-9, free.abroad, rule.driftAfter.toFixed(3), there(rule), left(rule), rule.abroad.toFixed(6)], [true, 0, '0.100', 0, [10], '0.000000']);
  // The target needs more than the taxable account holds, so the rule costs 20 points.
  const [more, less] = [[], [2]].map(f => run([0, 0.3, 0.6, 0.1], f, 'cash'));
  assert.deepEqual([there(more) > 1, there(less), (less.driftAfter - more.driftAfter).toFixed(3), less.abroad], [true, 0, '0.200', 10]);   // without sales, the 10 stay
  const swap = run([0, 0.7, 0.2, 0.1], [2]);
  assert.deepEqual([swap.sells.find(s => s.fund === 'I')?.amount, swap.buys.filter(b => b.cls === 2).map(b => [b.k, Math.round(b.amount)])], [10, [[0, 20]]]);
  // A fund that is only in part abroad goes too, and a limit in points does not keep it.
  const mixed = [{ type: 'taxable', cash: 5, holdings: [] }, { type: 'ira', cash: 0, holdings: [{ fund: 'W', cls: [0, 0.6, 0.4, 0], value: 20, cost: null }, { fund: 'U', cls: 1, value: 75, cost: null }] }];
  for (const band of [0, 0.2]) assert.deepEqual(trades(rebalance([0, 0.92, 0.08, 0], mixed, 'rebalance', 0, band, [], [2]).sells), [['cash', 5], ['W', 20]], band);
  // A fund with a part abroad counts too.
  const plan = [{ type: 'plan', cash: 10, holdings: [{ fund: 'M', cls: [0, 0.6, 0.4, 0], value: 0, cost: null }] }];
  assert.deepEqual([there({ buys: run([0, 0.6, 0.4, 0], [], 'cash', plan).buys.map(b => ({ ...b, k: 1 })) }), run([0, 0.6, 0.4, 0], [2], 'cash', plan).buys], [10, []]);
});

test('cash with a target of 0 goes to the other classes when its own class cannot be bought', () => {
  const ira = account('ira', 1000);
  near(rebalance([0, 0.6, 0.4], [ira], 'cash', 0, 0, [], [2]).after, [0, 1000, 0], 'the IRA may not buy class 2');
  near(rebalance([0, 0.4, 0.4, 0.2], [ira], 'cash', 0, 0, [], [2]).after, [0, 2000 / 3, 0, 1000 / 3], 'the others share it fairly');
  near(rebalance([0.1, 0.5, 0.4], [ira], 'cash', 0, 0, [], [2]).after, [1000 / 6, 5000 / 6, 0], 'cash with a target gets its part');
});

test('money set aside comes first, in the accounts it may be in', () => {
  // Cash, stocks, bonds. 30 of bonds for an emergency, in the taxable account.
  const accounts = [account('taxable', 10, fund('A', 1, 40, 40)), account('ira', 10, fund('B', 2, 40))];
  const run = (aside, mode = 'rebalance', targets = [0, 1, 0]) => rebalance(targets, accounts, mode, 0, 0, [2], [], [], aside);
  const safe = run([{ cls: 2, amount: 30, at: [0] }]);
  near([...safe.after, safe.missing], [0, 70, 0, 30, 0], 'bonds in the taxable account');
  near([safe.driftAfter, sum(safe.buys.filter(b => b.k === 0 && b.cls === 2)), sum(safe.sells.filter(s => s.fund === 'B'))], [0, 30, 40], 'the bonds of the IRA are not for the emergency');
  near(safe.targets, [0, 0.7, 0, 0.3], 'the percentages split the rest');
  // Only the cash of that account can buy them, so 20 are missing.
  near([run([{ cls: 2, amount: 30, at: [0] }], 'cash').missing], [20], 'only buys');
  // The rest of the bonds keeps its own target.
  near(run([{ cls: 2, amount: 20, at: [0] }], 'rebalance', [0, 0.5, 0.5]).after, [0, 40, 40, 20], 'with a target for bonds');
  // More than there is.
  const poor = run([{ cls: 2, amount: 500, at: [0] }]);
  near([poor.missing, poor.after[3], poor.targets[1]], [450, 50, 0], 'more than the account has');
  // A 401(k) that lists only bonds cannot sell the ones above the emergency fund.
  const stuck = [{ type: 'plan', cash: 0, holdings: [{ fund: 'B', cls: 2, value: 100, cost: null }] }];
  near(rebalance([0, 0.5, 0.5], stuck, 'rebalance', 0, 0, [], [], [], [{ cls: 2, amount: 20, at: [0] }]).after, [0, 0, 80, 20], 'no more than the wanted amount is set aside');
  // 15 in cash for an emergency in the taxable account, and 5 in cash anywhere: 20 of cash in all.
  const both = run([{ cls: 0, amount: 15, at: [0] }, { cls: 0, amount: 5, at: [0, 1] }]);
  near([...both.after, both.missing], [0, 80, 0, 15, 5, 0], 'two amounts of cash');
  near([10 - sum(both.sells.filter(s => s.k === 0 && s.cash)) + sum(both.buys.filter(b => b.k === 0 && b.cls === 0))], [15], 'the cash in the taxable account');
  // A limit in points does not keep money away from an emergency.
  assert.ok(rebalance([0, 1, 0], accounts, 'rebalance', 0, 1, [], [], [], [{ cls: 2, amount: 30, at: [0] }]).missing < 0.01);
  const plain = rebalance([0, 0.5, 0.5], accounts, 'rebalance');
  assert.deepEqual([plain.missing, plain.abroad, plain.after.length], [0, 0, 3]);
});

test('the cash of an account that keeps it', () => {
  const accounts = [account('taxable', 30), { ...account('taxable', 20), leave: true }, account('ira', 0, fund('A', 1, 50))];
  const run = (targets, aside = []) => rebalance(targets, accounts, 'rebalance', 0, 0, [], [], [], aside);
  for (const targets of [[0, 0.5, 0.5], [0.1, 0.45, 0.45], [{ amount: 5 }, 0.5, 0.5]]) {
    const plan = run(targets);
    near([...plan.after, ...plan.targets, plan.driftAfter, plan.extra], [20, 40, 40, 0.2, 0.4, 0.4, 0, targets[0] === 0 ? 20 : targets[0] === 0.1 ? 10 : 15], `more cash than ${JSON.stringify(targets[0])} wants`);
    assert.ok(![...plan.sells, ...plan.buys].some(t => t.k === 1), 'no trade in that account');
  }
  near([...run([0.3, 0.35, 0.35]).after, run([0.3, 0.35, 0.35]).extra], [30, 35, 35, 0], 'less cash than the target: another account adds 10');
  near(run([0, { amount: 40 }, 1]).after, [20, 40, 40], 'the amounts of the other classes stay');
  // For an emergency, the cash of the first two accounts counts. The one of the IRA does not.
  const both = plan => [...plan.after, plan.driftAfter];
  near(both(run([0, 0.5, 0.5], [{ cls: 0, amount: 25, at: [0, 1] }])), [0, 37.5, 37.5, 25, 0], 'part of the emergency fund');
  near(both(run([0, 0.5, 0.5], [{ cls: 0, amount: 5, at: [0, 1] }])), [15, 40, 40, 5, 0], 'more than the emergency fund');
  const apart = [account('taxable', 30), { ...account('ira', 20), leave: true }, account('ira', 0, fund('A', 1, 50))];
  near(both(rebalance([0, 0.5, 0.5], apart, 'rebalance', 0, 0, [], [], [], [{ cls: 0, amount: 10, at: [0] }])), [20, 35, 35, 10, 0], 'an IRA is not for the emergency');
  near(rebalance([0, 0.5, 0.5], [accounts[1]], 'rebalance').after, [20, 0, 0], 'nothing else');
  near(run([0, { amount: 100 }, 1]).after, [20, 80, 0], 'an amount that leaves nothing for the percentages');
});

test('a target in dollars, and the percentages of the rest', () => {
  const accounts = [account('ira', 100, fund('A', 1, 900))];
  near(rebalance([{ amount: 50 }, 0.6, 0.4], accounts, 'rebalance').after, [50, 570, 380], 'cash of 50');
  near(rebalance([0, { amount: 200 }, 1], accounts, 'rebalance').after, [0, 200, 800], 'stocks of 200');
  near(rebalance([0, { amount: 200 }, 1], accounts, 'rebalance', 0, 0, [], [], [], [{ cls: 0, amount: 100, at: [0] }]).after, [0, 200, 700, 100], 'and cash set aside');
  assert.deepEqual(targetsOf([{ target: 50, dollars: true }, { target: 60 }, { target: null }]), [0, 60, 40]);
  assert.throws(() => byMarketSize([{ name: 'US stocks', target: 500, dollars: true }, { name: 'International stocks', target: 50 }]), /amount as its target/);
});

test('the trades to the cent: each account buys for what it has', () => {
  const accounts = [account('ira', 100.01, fund('A', 1, 900)), account('taxable', 33.34, fund('C', 3, 20, 20))], plan = rebalance([0, 1 / 3, 1 / 3, 1 / 3], accounts, 'rebalance');
  for (const rate of [1, 0.94172, 162.6]) {
    const { sells, buys } = toTheCent(plan, rate);
    for (const k of [0, 1]) assert.equal(Math.round(100 * sum(sells.filter(s => s.k === k))), Math.round(100 * sum(buys.filter(b => b.k === k))), `account ${k} at ${rate}`);
    for (const [list, exact] of [[sells, plan.sells], [buys, plan.buys]]) list.forEach((t, i) => assert.ok(Math.abs(t.amount - exact[i].amount * rate) < 0.02 && Math.abs(t.amount * 100 - Math.round(t.amount * 100)) < 1e-6));
  }
  assert.equal(toTheCent(plan).sells[0].from, plan.sells[0].from);
});

test('cells from a spreadsheet', () => {
  const row = (fund, cls, shares, price, value, cost) => Object.fromEntries(Object.entries({ fund, cls, shares, price, value, cost }).filter(([, v]) => v !== undefined));
  assert.deepEqual(readCells('Ticker\tClass\tShares\nVTI\tUS stocks\t1,000.5\r\nBND\tBonds\t\n', 'fund'), [row('VTI', 'US stocks', 1000.5), row('BND', 'Bonds', null)]);
  assert.deepEqual(readCells('VTI\t2\t$300\t600\t$500.25', 'fund'), [row('VTI', undefined, 2, 300, 600, 500.25)]);
  assert.deepEqual(readCells('2\t300\n3\t70', 'shares'), [row(undefined, undefined, 2, 300), row(undefined, undefined, 3, 70)]);
  assert.throws(() => readCells('VTI\tUS stocks\tmany', 'fund'), /"many" is not a number/);
  for (const [text, value] of [['$1,234,567.50', 1234567.5], ['(1,234.5)', -1234.5], ['-$1,234', -1234], ['.5', 0.5], ['1234,56', NaN], ['1.234,56', NaN], ['1,23', NaN], ['12,34,567', NaN], ['', NaN]]) assert.equal(number(text), value, text);
  assert.throws(() => readCells('VTI\t2\t300\t900', 'fund'), /VTI: .* are not the value/);
});

test('the exchange rates', () => {
  const reply = [{ date: '2026-12-31', base: 'USD', quote: 'EUR', rate: 0.8 }, { date: '2026-12-31', base: 'USD', quote: 'JPY', rate: 160 }];
  assert.deepEqual(readRates(reply, 'USD'), { EUR: { rate: 1.25, at: '2026-12-31' }, JPY: { rate: 0.00625, at: '2026-12-31' } });
  for (const wrong of [null, {}, { status: 422, message: 'invalid currency: XXQ' }, [null], [{ ...reply[0], base: 'GBP' }], [{ ...reply[0], rate: 0 }], [{ ...reply[0], date: 'x' }], [{ ...reply[0], quote: 'XXQ' }]]) assert.deepEqual(readRates(wrong, 'USD'), {}, JSON.stringify(wrong));
});

test('a limit in points stops the sales if the cash alone brings each class close enough', () => {
  const accounts = [{ type: 'ira', cash: 5, holdings: [{ fund: 'A', cls: 1, value: 60, cost: null }, { fund: 'B', cls: 2, value: 35, cost: null }] }];
  const run = (band, mode = 'rebalance', targets = [0, 0.56, 0.44]) => rebalance(targets, accounts, mode, 0, band);   // the cash alone leaves 4 points
  assert.deepEqual([run(0.04).within, sum(run(0.04).sells.filter(s => !s.cash)), run(0.04).buys.map(b => [b.cls, b.amount])], [true, 0, [[2, 5]]]);
  for (const band of [0, 0.039]) assert.deepEqual([run(band).within, Math.round(sum(run(band).sells.filter(s => !s.cash)))], [undefined, 4], band);
  assert.deepEqual([run(0.04, 'taxed').within, run(0.04, 'harvest').within, run(0.04, 'cash').within], [true, undefined, undefined]);
  assert.equal(rebalance([0, 1], [{ type: 'ira', cash: 0, holdings: [] }], 'rebalance', 0, 0.05), null);
});

test('the plan leaves out the trades below the smallest one, and comes as close as it can with the others', () => {
  const fund = (name, cls, value) => ({ fund: name, cls, value, cost: null });
  const accounts = [{ type: 'ira', cash: 30, holdings: [fund('A', 1, 5000), fund('B', 2, 4000), fund('C', 3, 970)] }];
  const run = (smallest, mode = 'rebalance', band = 0) => rebalance([0, 0.45, 0.45, 0.1], accounts, mode, 0, band, [], [], [], [], smallest);
  const trades = plan => [...plan.sells.filter(s => !s.cash), ...plan.buys].map(t => [t.fund ?? t.cls, Math.round(t.amount)]);
  assert.deepEqual([run(0).skipped, trades(run(0))], [0, [['A', 500], ['B', 500], ['C', 30]]]);
  assert.deepEqual([run(30).skipped, trades(run(30))], [0, trades(run(0))]);
  assert.equal(run(30.004).skipped, 0);   // the page shows cents, so $30.00 is not below it
  // Without the purchase of $30, the other two classes share its $30.
  assert.deepEqual([run(31).skipped, trades(run(31))], [1, [['A', 485], ['B', 515]]]);
  assert.ok(Math.abs(run(31).driftAfter - 0.003) < 1e-9);
  // Too high for each trade: the cash stays.
  assert.deepEqual([trades(run(600)), run(600).after[0], run(600).driftAfter === run(600).driftBefore], [[], 30, true]);
  // The limit in points and the other rules get it too.
  assert.deepEqual([trades(run(31, 'cash')), trades(run(31, 'cash', 0.2)), trades(run(31, 'rebalance', 0.2))], [[], [], []]);
  // Cash that stays is no trade.
  const keep = rebalance([0.002, 0.998], [{ type: 'ira', cash: 0, holdings: [fund('A', 1, 1000)] }], 'rebalance', 0, 0, [], [], [], [], 1.5);
  assert.deepEqual([trades(keep), keep.skipped], [[['A', 2], [0, 2]], 0]);
});
