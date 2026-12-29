// node --test scripts/test_rebalance.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { rebalance, readFile, readSaved, holding, rateOf, TYPES } from '../assets/rebalance.js';

const fund = (fund, cls, value, cost = null) => ({ fund, cls, value, cost });
const account = (type, cash, ...holdings) => ({ type, cash, holdings });
const near = (got, want, what) => {
  assert.equal(got.length, want.length, what);
  got.forEach((v, i) => assert.ok(Math.abs(v - want[i]) < 0.01, `${what}: ${got} instead of ${want}`));
};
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
  const lots = [[10000, 2000], [10000, 9900], [1000, 1100]].map(([value, cost]) => ({ value, cost }));
  const held = { cls: 1, ...holding('A', lots) };
  // The loss of 100 pays for the gain of 100 in the second lot. One average lot stays.
  const plan = rebalance([0, 0.2, 0.8], [account('taxable', 0, held)], 'rebalance');
  near([...plan.after, plan.gain], [0, 10000, 11000, 0], 'by lot');
  near([plan.sells[0].amount, plan.sells[0].loss], [11000, 100], 'one line for the fund');
  near(rebalance([0, 0.2, 0.8], [account('taxable', 0, fund('A', 1, 21000, 13000))], 'rebalance').after, [0, 21000, 0], 'average');
  // Without a limit from the tax, the choice of the lots still gives the smallest gain.
  near([rebalance([0, 0.5, 0.5], [account('taxable', 0, held)], 'rebalance', 1e6).gain], [95 - 100], 'smallest gain');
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
  let taxed = 0, washed = 0, paid = 0;
  for (let run = 0; run < 400; run++) {
    const weights = Array.from({ length: 4 }, () => random(5) + 1), all = weights.reduce((a, b) => a + b);
    const targets = weights.map(w => w / all);
    const some = () => 1000 * random(9);
    const accounts = Array.from({ length: 1 + random(3) }, () => ({ rate: [null, null, 0, 10, 30][random(5)], ...account(Object.keys(TYPES)[random(4)], some(),
      ...Array.from({ length: 1 + random(4) }, () => { const f = random(5); return { cls: 1 + f % 3, ...holding(`F${f}`, Array.from({ length: 1 + random(3) }, () => ({ value: some(), cost: some() }))) }; })) }));
    const losses = random(2) * some();
    for (const mode of ['cash', 'rebalance', 'harvest', 'taxed']) {
      const plan = rebalance(targets, accounts, mode, losses);
      if (!plan) continue;
      const amount = (list, k) => list.filter(t => t.k === k).reduce((s, t) => s + t.amount, 0);
      accounts.forEach((_, k) => assert.ok(Math.abs(amount(plan.buys, k) - amount(plan.sells, k)) < 2, `account in run ${run}`));
      const loss = plan.sells.filter(s => s.taxed && s.loss > 0.01).map(s => s.fund);
      // The tax again, from the highest rate to the lowest: what the losses so far do not cancel.
      let left = losses, tax = 0;
      for (const rate of [30, 15, 10]) {
        const at = plan.sells.filter(s => !s.cash && rateOf(accounts[s.k]) === rate);
        const over = at.reduce((s, t) => s + t.gain, 0) - left;
        tax += Math.max(0, over) * rate / 100;
        left = Math.max(0, -over);
      }
      assert.ok(Math.abs(plan.tax - tax) < 1 && (mode === 'taxed' || tax < 1), `tax in run ${run}: ${plan.tax}, not ${tax}`);
      paid += tax > 1;
      assert.ok(plan.driftAfter < plan.driftBefore + 1e-4, `run ${run}`);
      assert.ok(plan.sells.every(s => s.amount <= s.value + 0.01 && (s.cash || mode !== 'cash')), `run ${run}`);
      assert.ok(plan.buys.every(b => !loss.includes(b.fund)), `wash sale in run ${run}`);
      for (const b of plan.buys.filter(b => TYPES[accounts[b.k].type].menu)) assert.ok(accounts[b.k].holdings.some(h => h.fund === b.fund && h.cls === b.cls));
      taxed += loss.length > 0;
      washed += plan.kept.size > 0;
    }
  }
  assert.ok(taxed > 50 && washed > 5 && paid > 20, `too few cases: ${taxed} with a loss sale, ${washed} with a wash sale, ${paid} with a tax`);
});

test('IBKR activity statement', () => {
  const [a] = readFile(`\uFEFF${[
    'Account Information,Header,Field Name,Field Value', 'Account Information,Data,Account,U0001234', 'Account Information,Data,Base Currency,USD',
    'Cash Report,Header,Currency Summary,Currency,Total,Securities,Futures,', 'Cash Report,Data,Ending Cash,Base Currency Summary,"1,234.5",1234.5,0,',
    'Open Positions,Header,DataDiscriminator,Asset Category,Currency,Symbol,Quantity,Mult,Cost Price,Cost Basis,Close Price,Value,Unrealized P/L,Code',
    'Open Positions,Data,Summary,Stocks,USD,VTI,30,1,,7000,300,9000,2000,', 'Open Positions,Data,Lot,Stocks,USD,VTI,10,1,,1000,300,3000,2000,',
    'Open Positions,Data,Lot,Stocks,USD,VTI,20,1,,6000,300,6000,0,', 'Open Positions,Data,Summary,Stocks,USD,VXUS,10,1,,800,70,700,-100,',
    'Open Positions,Data,Lot,Stocks,USD,VXUS,4,1,,300,70,280,-20,', 'Open Positions,Data,Summary,Stocks,EUR,SAP,1,1,,100,100,100,0,',
    'Open Positions,Data,Summary,Equity and Index Options,USD,VTI C,1,100,,100,1,100,0,', 'Open Positions,SubTotal,,Stocks,USD,,,,,7800,,9700,1900,',
    'Trades,Header,DataDiscriminator,Asset Category,Currency,Symbol,Date/Time,Quantity,T. Price', 'Trades,Data,Order,Stocks,USD,VTI,"2026-01-09, 10:09:00",20,300',
    'Trades,Data,Order,Stocks,USD,VTI,"2026-02-09, 10:09:00",-1,300'].join('\r\n')}`);
  assert.equal(a.id, 'IBKR U0001234');
  assert.equal(a.cash, 1234.5);
  assert.deepEqual(a.funds, {
    VTI: [{ shares: 10, value: 3000, cost: 1000 }, { shares: 20, value: 6000, cost: 6000 }],
    VXUS: [{ shares: 10, value: 700, cost: 800 }],             // the file lists only one of its lots
  });
  assert.deepEqual(a.bought, { VTI: '2026-01-09' });
  assert.match(a.notes.join(), /SAP, VTI C/);
});

test('Robinhood activity report', () => {
  const [a] = readFile(['"Activity Date","Process Date","Settle Date","Instrument","Description","Trans Code","Quantity","Price","Amount"',
    '"11/25/2026","","","VTI","Vanguard","Sell","1.5","$300.00","$450.00"', '"11/24/2026","","","","Interest","INT","","","$3.43"',
    '"11/23/2026","","","VTI","Vanguard\nDividend Reinvestment","Buy","1","$290.00","($290.00)"', '"9/3/2026","","","NEW","Referral","REC","1","",""',
    '"2/3/2026","","","VTI","Vanguard","Buy","2","$1,000.00","-$2,000.00"', '"2/2/2026","","","OLD","Old fund","Sell","1","$9.00","$9.00"',
    '"","","","","","","","",""', '"","The data provided is for informational purposes only."'].join('\n'));
  assert.deepEqual(a.funds, { VTI: [{ shares: 0.5, value: null, cost: 500 }, { shares: 1, value: null, cost: 290 }] });
  assert.deepEqual(a.bought, { VTI: '2026-11-23' });
  assert.match(a.notes.join(), /OLD is not imported.*REC/s);
  const two = readFile('Activity Date,Instrument,Trans Code,Quantity,Amount,Account Type\n1/2/2026,A,Buy,1,($5),Individual\n1/2/2026,A,Buy,2,($9),Roth IRA');
  assert.deepEqual(two.map(a => [a.id, a.name, a.funds.A[0].shares]), [['Robinhood Roth IRA', 'Robinhood Roth IRA', 2], ['Robinhood Individual', 'Robinhood Individual', 1]]);
});

test('TIAA Quicken file, with and without closing tags', () => {
  const body = end => `OFXHEADER:100\r\n<OFX><SONRS><FI><ORG>TIAA${end('ORG')}</FI></SONRS><INVSTMTRS><INVACCTFROM><ACCTID>123456${end('ACCTID')}</INVACCTFROM>
<INVPOSLIST><POSOTHER><INVPOS><SECID><UNIQUEID>1${end('UNIQUEID')}</SECID><UNITS>2${end('UNITS')}<MKTVAL>250.5${end('MKTVAL')}</INVPOS></POSOTHER>
<POSOTHER><INVPOS><SECID><UNIQUEID>2${end('UNIQUEID')}</SECID><UNITS>7${end('UNITS')}<MKTVAL>70${end('MKTVAL')}</INVPOS></POSOTHER></INVPOSLIST>
<INVBAL><AVAILCASH>0${end('AVAILCASH')}</INVBAL></INVSTMTRS><SECLIST><OTHERINFO><SECINFO><SECID><UNIQUEID>1${end('UNIQUEID')}</SECID>
<SECNAME>Stocks &amp; Co${end('SECNAME')}</SECINFO></OTHERINFO></SECLIST></OFX>`;
  for (const end of [() => '\r\n', tag => `</${tag}>`]) {
    const [a] = readFile(body(end));
    assert.equal(a.name, 'TIAA …3456');
    assert.equal(a.cash, 0);
    assert.deepEqual(a.funds, { 'Stocks & Co': [{ shares: 2, value: 250.5, cost: null }], 2: [{ shares: 7, value: 70, cost: null }] });
  }
});

test('another file is refused', () => assert.throws(() => readFile('a,b\n1,2'), /this is not a file/));

test('a holding keeps its lots only if every cost is known', () => {
  const lots = [{ value: 10, cost: 5, shares: 1 }, { value: 10, cost: 12, shares: 1 }];
  assert.deepEqual(holding('A', lots), { fund: 'A', value: 20, cost: 17, lots: [{ value: 10, cost: 5 }, { value: 10, cost: 12 }] });
  assert.deepEqual(holding('A', [lots[0]]), { fund: 'A', value: 10, cost: 5 });
  assert.deepEqual(holding('A', [lots[0], { value: 3, cost: null }]), { fund: 'A', value: 13, cost: null });
});

test('a saved file comes back the same, and a damaged one is refused', () => {
  const state = { mode: 'harvest', losses: null, known: { G: 1, H: null }, classes: [{ name: 'Cash', target: 0 }, { name: 'Stocks', target: 100 }],
    accounts: [{ name: 'A', type: 'ira', rate: 9.3, cash: 5, notes: ['n'], bought: { F: '2026-01-02' }, wait: { X: [{ shares: 1, value: null, cost: 2 }] },
      holdings: [{ fund: 'F', cls: 1, value: 3, cost: 2, lots: [{ value: 3, cost: 2 }] }, { fund: '', cls: null, value: null, cost: null }] }] };
  assert.deepEqual(readSaved(JSON.stringify(state)), state);
  const damage = [s => delete s.classes, s => s.classes = [], s => s.mode = 'x', s => s.losses = '1', s => s.classes[1].target = 'a', s => s.accounts = {},
    s => s.accounts[0].type = 'toString', s => s.accounts[0].cash = '5', s => s.accounts[0].rate = '5', s => s.accounts[0].holdings[0].cls = 2, s => s.accounts[0].holdings[0].cls = 'length', s => s.known.G = 2, s => s.accounts[0].bought.F = '1/2/26', s => s.accounts[0].holdings[0].fund = 1,
    s => s.accounts[0].holdings[0].lots = [{ value: 3 }], s => s.accounts[0].notes = [{}], s => s.accounts[0].wait.X = [{}], s => s.accounts[0].holdings[1] = null];
  for (const change of damage) {
    const bad = structuredClone(state);
    change(bad);
    assert.throws(() => readSaved(JSON.stringify(bad)), /damaged/, String(change));
  }
  for (const text of [null, '', 'null', '[]', '{"a":']) assert.throws(() => readSaved(text), /damaged/);
});
