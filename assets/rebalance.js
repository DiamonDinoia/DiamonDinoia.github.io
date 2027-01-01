// The solver and the broker file readers behind rebalance.html, without DOM.
// Test: node --test scripts/test_rebalance.mjs

export const TYPES = {
  '': { name: 'pick the type', rate: 15, short: 24 },   // no plan before the visitor picks one
  taxable: { name: 'Taxable account', rate: 15, short: 24 },
  ira: { name: 'IRA (traditional or Roth)', rate: 0 },
  plan: { name: '401(k), 403(b) or 457(b)', rate: 0, menu: true },   // buys only the funds in its list
  hsa: { name: 'HSA', rate: 0, menu: true },
};
// The tax on a gain in %: what the account says, or a usual federal rate for its type.
export const rateOf = account => account.rate ?? TYPES[account.type].rate;
export const shortRateOf = account => account.short ?? Math.max(TYPES[account.type].short ?? 0, rateOf(account));
export const isTaxed = account => rateOf(account) > 0 || shortRateOf(account) > 0;
// The tax that a loss saves this year: a net loss lowers up to $3,000 of income.
// past: the net loss before this one, below 0 for a net gain, which takes its part of the loss first.
export const taxSaved = (loss, past, accounts) => {
  const lowers = net => Math.min(3000, Math.max(0, net));
  return (lowers(past + loss) - lowers(past)) * Math.max(0, ...accounts.map(shortRateOf)) / 100;
};
export const CASH = 0;   // class 0 is always cash

/* --- Solver --- */

const EPS = 1e-9, PIVOT = 1e-7, SLACK = 1e-10;

// Lexicographic simplex: 0 <= x <= upper with sum(value * x[column]) = rhs for each row, that
// minimises costs[0]·x, then costs[1]·x among the minimisers of costs[0], and so on.
function lexmin(upper, rows, costs) {
  const n = upper.length, m = rows.length, end = n + m;   // one artificial column a row, then the rhs
  const T = rows.map(([terms, rhs], i) => {
    const row = new Float64Array(end + 1), side = rhs < 0 ? -1 : 1;
    for (const [j, v] of terms) row[j] += side * v;
    row[n + i] = 1;
    row[end] = side * rhs;
    return row;
  });
  const top = [...upper, ...rows.map(() => Infinity)];
  const sign = new Array(end).fill(1);               // -1: the table holds top - x instead of x
  const open = new Array(end).fill(true);            // columns that can still enter the basis
  const basis = rows.map((_, i) => n + i);
  // A rounding error that stays in the table as a small number can become a pivot, so it goes to 0.
  const subtract = (row, f, pivot) => {
    for (let j = 0; j <= end; j++) if (Math.abs(row[j] -= f * pivot[j]) < 1e-12) row[j] = 0;
  };
  let steps = 0;
  for (const cost of [Array.from({ length: end }, (_, j) => +(j >= n)), ...costs]) {
    const r = new Float64Array(end + 1);
    cost.forEach((v, j) => r[j] = sign[j] * v);
    basis.forEach((j, i) => { if (cost[j]) subtract(r, sign[j] * cost[j], T[i]); });
    for (;;) {
      let enter = -1;
      for (let j = 0, low = -EPS; j < end; j++) {
        if (open[j] && r[j] < low) { enter = j; if (steps < 1e4) low = r[j]; else break; }
      }
      if (enter < 0) break;
      if (++steps > 2e4) throw new Error('no solution found');
      // What stops the step: a variable in the basis at 0 or at its top, or the entering one at its top.
      const room = T.map((row, i) => row[enter] > PIVOT ? row[end] : row[enter] < -PIVOT ? top[basis[i]] - row[end] : Infinity);
      const step = Math.min(...room.map((v, i) => (v + SLACK) / Math.abs(T[i][enter])));
      if (top[enter] <= step) {
        if (top[enter] === Infinity) { open[enter] = false; continue; }   // r is a rounding error
        for (const row of T) { row[end] -= top[enter] * row[enter]; row[enter] *= -1; }
        r[enter] *= -1;
        sign[enter] *= -1;
        continue;
      }
      // Of the rows that stop the step, up to SLACK, take the one with the largest pivot (Harris).
      const size = i => Math.abs(T[i][enter]);
      const leave = room.reduce((a, v, i) => v <= step * size(i) && (a < 0 || size(i) > size(a)) ? i : a, -1);
      const pivot = T[leave], out = basis[leave];
      if (pivot[enter] < 0) {
        for (let j = 0; j <= end; j++) pivot[j] *= -1;
        pivot[out] = 1;
        pivot[end] += top[out];
        sign[out] *= -1;
      }
      const p = pivot[enter];
      for (let j = 0; j <= end; j++) pivot[j] /= p;
      T.forEach((row, i) => { if (i !== leave && row[enter]) subtract(row, row[enter], pivot); });
      subtract(r, r[enter], pivot);
      basis[leave] = enter;
    }
    // A column with a positive reduced cost has the same value in every minimiser of this cost.
    for (let j = 0; j < end; j++) if (r[j] > EPS) open[j] = false;
  }
  const at = new Float64Array(end);
  basis.forEach((j, i) => { at[j] = Math.max(0, T[i][end]); });
  const x = upper.map((u, j) => sign[j] > 0 ? Math.min(u, at[j]) : Math.max(0, u - at[j]));
  if (rows.some(([terms, rhs]) => Math.abs(terms.reduce((s, [j, v]) => s + v * x[j], -rhs)) > 1e-7)) throw new Error('no solution found');
  return x;
}

const sum = (list, value) => list.reduce((s, item, i) => s + value(item, i), 0);
export const addDays = (date, days) => new Date(Date.parse(date) + days * 864e5).toISOString().slice(0, 10);

// The day from which a sale is long-term: held for more than a year, counted from the day after the purchase.
export function longFrom(date) {
  const day = new Date(addDays(date, 1));
  day.setUTCFullYear(day.getUTCFullYear() + 1);
  return day.toISOString().slice(0, 10);
}

// The purchases of a holding as the solver needs them. All shares have one price today.
// A purchase without a date counts as long-term.
export function priced(h, today) {
  const all = sum(h.lots, l => l.shares);
  return h.lots.map(l => ({ ...l, value: h.value * l.shares / all, short: !!l.date && longFrom(l.date) > today }));
}

// The sales of this year that count for the tax.
export const soldThisYear = (account, today) => isTaxed(account) ? (account.sold ?? []).filter(s => s.date.slice(0, 4) === today.slice(0, 4)) : [];

// The funds sold at a loss in the last 30 days, and the first day to buy each without a wash sale.
export function barredFunds(accounts, today) {
  const until = {};
  for (const s of accounts.filter(isTaxed).flatMap(a => a.sold ?? [])) if (s.gain < -0.005 && s.date <= today) latest(until, s.fund, addDays(s.date, 31));
  return Object.fromEntries(Object.entries(until).filter(([, day]) => day > today));
}

// The part of a holding that is in class c. A mixed fund has a list with its fraction in each class.
const share = (cls, c) => Array.isArray(cls) ? cls[c] ?? 0 : +(cls === c);

// targets: for each class, cash first, a fraction of the rest or { amount } in dollars. The rest is
// what these amounts and `aside` leave. A holding is { fund, cls, value, cost, lots }, lots
// optional: { value, cost, short }. cost null in an account with a tax rate: never sold.
// An account can have sold: the results { gain, short } of its sales this year, before the plan.
// An account can have leave: true. Its cash stays, and counts for the cash that the targets want.
// losses: past losses that cancel gains, long-term ones first.
// band: if the cash alone brings each class this close to its target (0.05 is 5 points), nothing is sold.
// income: the classes to buy outside of taxable accounts, if that costs nothing else.
// foreign: the classes that only taxable accounts may hold. The others sell all they can of them.
// barred: the funds that no account buys.
// aside: what to hold before anything else, a list of { cls, amount, at }: dollars of a class in the
// accounts `at`, mixed funds not counted. Of two items with one class, the first has its accounts
// among those of the second.
// before, after and the targets of the result have one more entry for each item.
// smallest: the plan leaves out the trades below this many dollars, the smallest one first.
// shortcut: not always the best set to leave out (up to 1.4 times `smallest` off). If too far, compare sets.
// The tax of a plan is what it adds to the tax of the year, below 0 if it lowers that tax.
export function rebalance(targets, accounts, mode, losses = 0, band = 0, income = [], foreign = [], barred = [], aside = [], smallest = 0) {
  if (band > 0 && ['rebalance', 'taxed'].includes(mode)) {
    const [easy, full] = ['cash', mode].map(m => rebalance(targets, accounts, m, losses, 0, income, foreign, barred, aside, smallest));
    const near = easy?.after.every((v, c) => Math.abs(v / easy.total - easy.targets[c]) < band + 1e-9);
    return near && ['missing', 'abroad'].every(rest => easy[rest] < full[rest] + 0.5) ? { ...easy, within: true } : full;
  }
  // The law nets the short-term and the long-term results, then one with the other. That tax is not
  // convex, but it is the smaller one of two convex taxes, so the best of two plans is exact:
  // each lot at its own rate, where a loss cancels only gains at its rate or a lower one,
  // and each lot at the highest rate of its account, where a loss cancels every gain.
  const short = accounts.some(a => isTaxed(a) && (a.sold?.some(s => s.short) || a.holdings.some(h => h.lots?.some(l => l.short))));
  const ways = short ? [false, true] : [false];
  const task = { targets, accounts, mode, losses, income, foreign, barred, aside, skipped: [], owed: Math.min(...ways.map(merged => taxOwed(accounts, losses, merged))) };
  for (;;) {
    const plan = ways.reduce((best, merged) => solve(task, merged, new Set(), new Set(barred), best), null);
    const small = [...plan?.sells ?? [], ...plan?.buys ?? []].filter(t => t.amount < smallest - 0.005 && (t.cls !== CASH || t.fund)).sort((a, b) => a.amount - b.amount);
    if (!small.length) return plan;
    task.skipped.push(small[0]);
  }
}

const rateFor = (account, short, merged) => merged ? Math.max(rateOf(account), shortRateOf(account)) : short ? shortRateOf(account) : rateOf(account);
const taken = (accounts, least, merged) => sum(accounts, a => sum(a.sold ?? [], s => rateFor(a, s.short, merged) >= least ? s.gain : 0));

// The tax on the sales of this year before the plan.
function taxOwed(accounts, losses, merged) {
  const longest = Math.max(...accounts.map(a => rateFor(a, false, merged)));
  const rates = [...new Set(accounts.flatMap(a => [true, false].map(short => rateFor(a, short, merged))))].sort((a, b) => b - a);
  let tax = 0, most = 0;
  for (const r of rates) {
    const net = taken(accounts, r, merged) - (r <= longest ? losses : 0);
    if (net > most) { tax += (net - most) * r / 100; most = net; }
  }
  return tax;
}

// keep: funds never sold at a loss. avoid: funds that no menu account buys. best: the plan to beat.
function solve(task, merged, keep, avoid, best) {
  const { accounts, mode, losses, income, foreign, barred, aside, skipped, owed } = task;
  const highest = k => rateFor(accounts[k], true, true);
  const taxed = k => isTaxed(accounts[k]), menu = k => TYPES[accounts[k].type].menu;
  const lots = accounts.flatMap((a, k) => [
    { from: { value: a.cash }, k, cls: CASH, value: a.cash, cost: a.cash, cash: true },
    ...a.holdings.flatMap(h => (taxed(k) && h.lots || [h]).map(l =>
      ({ ...l, from: h, k, cls: h.cls, fund: h.fund, cost: taxed(k) ? l.cost : l.value }))),
  ]).filter(l => l.value > 0);
  const total = sum(lots, l => l.value);
  if (!total) return null;
  const own = task.targets.length, rest = Math.max(0, 1 - sum([...task.targets, ...aside], t => t.amount ?? 0) / total);
  const targets = [...task.targets, ...aside].map(t => t.amount === undefined ? t * rest : t.amount / total);
  const classes = targets.map((_, c) => c);
  // If more cash stays than the targets want, the classes with a fraction share out what it leaves.
  const safe = aside.filter(a => a.cls === CASH), stays = test => sum(accounts, (a, k) => a.leave && test(k) ? a.cash : 0);
  const extra = (stays(() => true) - Math.min(sum(safe, a => a.amount), stays(k => safe.some(a => a.at.includes(k))))) / total - targets[CASH];
  if (extra > 0) {
    const others = task.targets.flatMap((t, c) => c !== CASH && t > 0 ? [c] : []), size = sum(others, c => targets[c]);
    for (const c of others) targets[c] *= Math.max(0, 1 - extra / size);
    targets[CASH] += extra;
  }
  const inside = (a, t) => +(t.cls === a.cls && a.at.includes(t.k));
  const held = classes.map(c => sum(lots, l => l.value * share(l.cls, c)));
  // Moves the parts that are set aside out of their own class.
  const apart = (sums, parts) => sums.map((v, c) => c < own ? v - sum(parts, (part, i) => aside[i].cls === c ? part : 0) : parts[c - own]);
  const gain = l => (l.value - l.cost) / l.value;    // for each dollar sold

  // mode: 'cash' invests the cash, 'rebalance' also sells, 'harvest' also realises the losses,
  // 'taxed' sells like 'rebalance' and may leave gains that are taxed.
  const skip = (k, cls, from) => skipped.some(t => t.k === k && t.cls === cls && t.from === from);   // a purchase has no `from`
  const sells = lots.filter(l => l.cash ? !accounts[l.k].leave : (mode !== 'cash' && !skip(l.k, l.cls, l.from) && l.cost !== null && !(gain(l) < 0 && keep.has(l.fund))));
  const listed = (k, c) => accounts[k].holdings.filter(h => h.cls === c && h.fund && !avoid.has(h.fund)).map(h => h.fund);
  const mixes = k => menu(k) ? accounts[k].holdings.map(h => h.cls).filter(Array.isArray) : [];
  const astray = l => accounts[l.k].type !== 'taxable' && sum(foreign, c => share(l.cls, c));
  const buys = accounts.flatMap((_, k) => [...task.targets.keys(), ...mixes(k)].map(cls => ({ k, cls }))).filter(b => (!menu(b.k) || listed(b.k, b.cls).length) && !astray(b) && !skip(b.k, b.cls));

  // The unknowns are fractions of the total: S sold of a lot, B bought, over and under each target.
  const upper = [], rows = [];
  const block = tops => upper.push(...tops) - tops.length;
  const free = size => block(new Array(size).fill(Infinity));
  const S = block(sells.map(l => l.value / total)), B = free(buys.length), over = free(classes.length), under = free(classes.length), part = block(aside.map(a => a.amount / total));
  const equal = (terms, rhs) => rows.push([terms, rhs]);
  const atMost = (terms, rhs) => equal([...terms, [free(1), 1]], rhs);
  const pick = (list, first, test, v) => list.flatMap((l, i) => test(l) ? [[first + i, v * test(l)]] : []);

  accounts.forEach((_, k) => equal([...pick(sells, S, l => l.k === k, 1), ...pick(buys, B, b => b.k === k, -1)], 0));
  classes.forEach(c => equal([...pick(sells, S, l => share(l.cls, c), -1), ...pick(buys, B, b => share(b.cls, c), 1),
    ...aside.flatMap((a, i) => a.cls === c ? [[part + i, -1]] : own + i === c ? [[part + i, 1]] : []),
    [over + c, -1], [under + c, 1]], targets[c] - held[c] / total));
  aside.forEach((a, i) => atMost([...aside.slice(0, i + 1).flatMap((b, j) => b.cls === a.cls ? [[part + j, 1]] : []), ...pick(sells, S, l => inside(a, l), 1), ...pick(buys, B, b => inside(a, b), -1)], sum(lots, l => l.value * inside(a, l)) / total));
  // Each rate has one row: the net gain of the lots with at least this rate, and of the sales before the
  // plan, is at most the taxed gains so far, plus the past losses if a long-term gain can have this rate.
  const long = k => rateFor(accounts[k], false, merged), rate = l => rateFor(accounts[l.k], l.short, merged);
  const each = accounts.map((_, k) => k), top = Math.max(...each.map(highest)), longest = Math.max(...each.map(long));
  const past = accounts.flatMap((a, k) => (a.sold ?? []).map(s => ({ ...s, k })));
  const rates = [...new Set([...each.map(long), ...[...sells, ...past].filter(l => l.short).map(rate)])].filter(r => r > 0).sort((a, b) => b - a);
  const gains = least => sells.flatMap((l, i) => gain(l) && rate(l) >= least ? [[S + i, gain(l)]] : []);
  const scale = Math.max(1, ...gains(0).map(([, v]) => Math.abs(v)));
  const room = rates.map(r => (r <= longest ? losses : 0) - taken(accounts, r, merged));
  const due = mode === 'taxed' || room.some(v => v < 0) ? rates.map(r => [free(1), r / 100 * scale]) : [];   // taxed gain / scale, and its tax
  rates.forEach((r, i) => atMost([...gains(r).map(([j, v]) => [j, v / scale]), ...due.slice(0, i + 1).map(([j]) => [j, -1])], room[i] / total / scale));
  // The other modes add no tax to the year. One of the two taxes can be above the law. It then allows
  // more, and the other plan wins.
  const more = mode !== 'taxed' && due.length ? [[free(1), 1]] : [];
  if (more.length) atMost([...due, [more[0][0], -1]], owed / total);
  const net = sells.flatMap((l, i) => gain(l) ? [[S + i, gain(l) * (highest(l.k) / top)]] : []);

  // Ties in the drift: minimise the largest relative miss m_c, then the sum of the two largest, ...
  // The sum of the q largest is min q·R + sum D_c with D_c >= m_c - R and D_c >= 0.
  // A target below 1% counts as 1%, because the miss relative to a very small target has no scale.
  const wanted = classes.filter(c => targets[c] > 0);
  const fair = wanted.map((_, q) => {
    const R = free(1), D = free(wanted.length);
    wanted.forEach((c, i) => {
      const size = Math.max(targets[c], 0.01);
      atMost([[over + c, 1], [under + c, 1], [R, -size], [D + i, -size]], 0);
    });
    return [[R, q + 1], ...wanted.map((_, i) => [D + i, 1])];
  });
  const costs = [
    more,
    aside.map((_, i) => [under + own + i, 1]),
    pick(sells, S, astray, -1),                                       // the largest sales of what is in the wrong account
    classes.flatMap(c => [[over + c, 0.5], [under + c, 0.5]]),       // drift: share in the wrong class
    targets[0] > 0 ? [] : [[over, 1]],                                // the least cash, if its target is 0
    ...fair,
    ...(mode === 'harvest' ? [net] : []),
    mode === 'taxed' ? due : [],                                      // the smallest tax
    pick(sells, S, l => !l.cash && taxed(l.k), 1),                    // the smallest sales in taxable accounts
    pick(sells, S, l => !l.cash, 1),                                  // the smallest sales
    net,                                                              // the lots with the highest cost
    pick(buys, B, b => accounts[b.k].type === 'taxable' && sum(income, c => share(b.cls, c)), 1),
    due,                                                              // the tax of the plan, if no cost above has it
  ].map(terms => { const cost = new Float64Array(upper.length); terms.forEach(([j, v]) => cost[j] += v); return cost; });
  const x = lexmin(upper, rows, costs);
  // Each choice below only takes trades away, so a plan that does not beat the best one stops here.
  const score = costs.map(cost => cost.reduce((s, v, j) => s + v * x[j], 0));
  if (best && !beats(score, best.score)) return best;

  const parts = sells.map((l, i) => ({ ...l, amount: x[S + i] * total, gain: x[S + i] * total * gain(l) }));
  const sold = [...new Set(parts.map(l => l.from))].map(from => {
    const ls = parts.filter(l => l.from === from), { k, cls, fund, cash } = ls[0];
    return { from, k, cls, fund, cash, taxed: taxed(k), value: from.value,
      lots: ls.filter(l => l.amount > 0.005), amount: sum(ls, l => l.amount), gain: sum(ls, l => l.gain), loss: sum(ls, l => Math.max(0, -l.gain)) };
  }).filter(s => s.amount >= 0.5);
  const lossFunds = new Set(sold.filter(s => s.loss > 0.005).map(s => s.fund));
  const bought = [];
  for (const [i, b] of buys.entries()) {
    const amount = x[B + i] * total;
    if (amount < 0.5) continue;
    const funds = listed(b.k, b.cls), fund = funds.find(f => !lossFunds.has(f));
    if (!fund && menu(b.k)) {
      // Wash sale: a taxable account sells this fund at a loss. Try the plan without each side.
      const f = funds[0];
      best = solve(task, merged, new Set([...keep, f]), avoid, best);
      return solve(task, merged, keep, new Set([...avoid, f]), best);
    }
    bought.push({ ...b, amount, fund, not: [...new Set([...lossFunds, ...barred])].filter(f => lots.some(l => l.fund === f && share(l.cls, b.cls))) });
  }
  const amount = (list, c) => sum(list, t => t.amount * share(t.cls, c));
  const parted = aside.reduce((done, a) => [...done, Math.min(a.amount, sum(lots, l => l.value * inside(a, l)) - sum(done, (v, i) => aside[i].cls === a.cls ? v : 0))], []);
  const before = apart(held, parted);
  const after = apart(classes.map(c => held[c] - amount(sold, c) + amount(bought, c)), aside.map((_, i) => x[part + i] * total));
  const drift = sums => sum(classes, c => Math.abs(sums[c] / total - targets[c])) / 2;
  return {
    total, targets, skipped: skipped.length, extra: Math.max(0, extra) * total, before, after, sells: sold, buys: bought, kept: keep, driftBefore: drift(before), driftAfter: drift(after),
    gain: sum(sold, s => s.gain), tax: due.length ? sum(due, ([j, v]) => v * x[j]) * total - owed : 0, score,
    missing: sum(aside, (a, i) => Math.max(0, a.amount - after[own + i])),
    abroad: sum(lots, l => l.value * astray(l)) - sum(sold, s => s.amount * astray(s)),
  };
}

// The trades to the cent, in a currency where one dollar is worth `rate`. In each account the buys
// cost what the sales and the cash bring: the largest buy takes the cents that the rounding leaves.
export function toTheCent({ sells, buys }, rate = 1) {
  const exact = list => list.map(t => ({ ...t, amount: cents(t.amount * rate) }));
  const out = { sells: exact(sells), buys: exact(buys) };
  for (const k of new Set(out.buys.map(b => b.k))) {
    const [ins, outs] = [out.sells, out.buys].map(list => list.filter(t => t.k === k)), largest = outs.reduce((a, b) => b.amount > a.amount ? b : a);
    largest.amount = cents(largest.amount + sum(ins, t => t.amount) - sum(outs, t => t.amount));
  }
  return out;
}

function beats(a, b) {
  const i = a.findIndex((v, j) => Math.abs(v - b[j]) > 1e-7);
  return i >= 0 && a[i] < b[i];
}

/* --- Broker files --- */

// Returns [{ id, name, cash, funds: { fund: [lot] }, bought: { fund: last date }, sold, notes }] with
// lot = { date, shares, value, cost }. null: the file does not say. id '': the account has no number.
// All in dollars, but `currencies` has the funds whose value is in another currency, without a cost,
// and `cashIn` the other currency of the cash.
// sold: [{ date, fund, gain, short }], a line for each purchase that a sale closed, or undefined if the
// file has no trades.
export function readFile(text) {
  if (/^(PK|%PDF)/.test(text)) throw new Error('this page cannot read Excel or PDF files. Save it as CSV');
  if (/<OFX>/i.test(text)) return readOFX(text);
  if (/<FlexQueryResponse/.test(text)) return readFlex(flexXML(text));
  const rows = parseCSV(text);
  if (rows.some(r => r[0] === 'Open Positions' || r[0] === 'Account Information')) return readIBKR(rows);
  const list = rows.findIndex(r => ['AccountId', 'Action', 'Security', 'Quantity'].every(name => r.includes(name)));
  if (list >= 0) return readTIAA(rows.slice(list));
  if (rows.some(isFlex)) return readFlex(flexCSV(rows));
  const head = rows.findIndex(r => r.includes('Trans Code') && r.includes('Instrument'));
  if (head >= 0) return readRobinhood(rows.slice(head));
  const own = rows.findIndex(r => HISTORY.every(name => r.some(h => h.toLowerCase() === name)));
  return own >= 0 ? readHistory(rows, own) : readPositions(rows);
}

// The accounts of all the chosen files. Two files of one account can cover two periods.
export const join = accounts => [...Map.groupBy(accounts, a => a.id || a).values()].map(same => same.sort((a, b) => (a.to ?? '').localeCompare(b.to ?? '')).reduce(merge));
// One account from two files. The newer one, `now`, has the positions. The sales of both count.
export function merge(old, now) {
  if (old.trades && now.trades) return fromTrades(now, both(old.trades, now.trades));
  if (!old.to || !now.from) return now;
  if (old.sold) now.sold = [...old.sold.filter(s => s.date < now.from), ...now.sold ?? []];
  for (const [fund, date] of Object.entries(old.bought ?? {})) latest(now.bought ??= {}, fund, date);
  if (old.from < now.from && old.to >= addDays(now.from, -1)) {
    now.notes = (now.notes ?? []).filter(n => n !== late(now));
    now.from = old.from;
    if (late(now)) now.notes.push(late(now));
  }
  return now;
}
// Two lists of trades that can share some days. A trade that is in both counts once.
function both(a, b) {
  const key = t => JSON.stringify([t.date, t.fund, t.buy, t.shares, t.amount]), seen = {};
  for (const t of a) seen[key(t)] = (seen[key(t)] ?? 0) + 1;
  return [...a, ...b.filter(t => !(seen[key(t)]-- > 0))];
}
const late = ({ from, to }) => from > `${to.slice(0, 4)}-01-01` && `The statement starts on ${from}. The page does not know the sales of the year before that day.`;

function parseCSV(text) {
  const rows = [[]];
  for (const [, quoted, plain, end] of text.matchAll(/(?:"((?:[^"]|"")*)"|([^",\r\n]*))(,|\r?\n|$)/g)) {
    rows.at(-1).push((quoted ?? plain).replaceAll('""', '"').trim());
    if (end !== ',') rows.push([]);
  }
  return rows;
}

// "$1,234.50" is 1234.5, "($20.33)" and "-$20.33" are -20.33. Anything else is NaN, also "1234,50".
export const number = text => {
  const all = (text ?? '').replace(/[$\s]/g, ''), t = /^[-+(]*\d{1,3}(,\d{3})+(\.\d*)?\)?$/.test(all) ? all.replaceAll(',', '') : all, inside = t.match(/^\((.*)\)$/);
  return t === '' ? NaN : inside ? -Number(inside[1]) : Number(t);
};
const report = (name, id) => ({ id: id && `${name} ${id}`, name: id ? `${name} …${id.slice(-4)}` : name,
  cash: null, funds: {}, bought: {}, notes: [] });
// Brokers write "BRK B", "BRK/B" or "BRK.B". A wash sale counts for all of them.
export const TICKER = /^[A-Z]{1,5}(\.[A-Z])?$/;
const tickerOf = text => text.replace(/^([A-Z]{1,5})[ /]([A-Z])$/, '$1.$2');
const usDay = text => {
  const d = text.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  return d && `${d[3]}-${d[1].padStart(2, '0')}-${d[2].padStart(2, '0')}`;
};
export const isDay = text => /^\d{4}-\d\d-\d\d$/.test(text) && Date.parse(text) > 0;
const latest = (map, fund, date) => { if (isDay(date) && !(map[fund] >= date)) map[fund] = date; };
const isStock = kind => !/option|future|forex|cfd|warrant|^(I?OPT|FS?OP|FUT|CASH|WAR)$/i.test(kind ?? '');

// The trades of one fund in one account, the oldest first: { date, buy, shares, amount }.
// A sale takes the oldest purchase first, the rule of the IRS for a sale that names no purchase.
// Wash sale: a purchase up to 30 days before or after a sale at a loss replaces shares of that sale.
// The new shares take their loss as a cost, and the time that they were held.
function replay(trades) {
  let lots = [], left = 0, chosen = false;   // chosen: a sale could take other shares than the oldest ones
  const sold = [], losses = [];
  const replace = (part, lot) => {
    const shares = Math.min(part.shares, lot.shares), each = lot.cost / lot.shares, rest = lot.shares - shares;
    part.shares -= shares;
    part.sale.gain += part.loss * shares;
    const fresh = { ...lot, shares, cost: (each + part.loss) * shares, date: addDays(lot.date, -part.held), used: true };
    lots = lots.flatMap(l => l !== lot ? [l] : rest > 1e-6 ? [fresh, { ...lot, shares: rest, cost: each * rest }] : [fresh]);
  };
  const match = part => {
    for (let lot; part.shares > 1e-6 && (lot = lots.find(l => !l.used && l.trade !== part.trade && l.trade.date >= part.from && l.trade.date <= part.to));) replace(part, lot);
  };
  for (const trade of trades) {
    const { date, buy, shares, amount } = trade;
    if (buy) {
      lots.push({ date, shares, cost: amount, trade });
      losses.forEach(match);
      continue;
    }
    let open = shares;
    const parts = [];
    chosen ||= lots.length > 1 && sum(lots, l => l.shares) > shares + 1e-4;
    while (open > 1e-6 && lots.length) {
      const [lot] = lots, part = Math.min(1, open / lot.shares), count = lot.shares * part;
      const sale = { date, gain: amount * count / shares - lot.cost * part, short: !!lot.date && longFrom(lot.date) > date };
      sold.push(sale);
      if (sale.gain < 0) parts.push({ sale, trade: lot.trade, shares: count, loss: -sale.gain / count, held: lot.date ? (Date.parse(date) - Date.parse(lot.date)) / 864e5 : 0, from: addDays(date, -30), to: addDays(date, 30) });
      open -= count;
      lot.cost *= 1 - part;
      lot.shares *= 1 - part;
      if (lot.shares < 1e-6) lots.shift();
    }
    left += open > 1e-6 ? open : 0;
    parts.forEach(match);
    losses.push(...parts);
  }
  return { lots: lots.map(l => ({ date: l.date, shares: l.shares, value: null, cost: Number.isFinite(l.cost) ? l.cost : null })), sold, left, chosen };
}

const SHORT = 'the file has more sales than buys, so start it on the day the account opened';
// Fills an account from its trades, the oldest first. bad: { fund: why it cannot be read }.
function settle(account, trades, bad = {}) {
  account.sold = [];
  account.oldest = [];   // the funds with a sale that could have taken other shares
  // An unknown gain matters for the tax of the last year, and for a wash sale in January.
  const end = account.to ?? trades.at(-1)?.date, since = end ? addDays(`${end.slice(0, 4)}-01-01`, -30) : '';
  for (const [fund, mine] of Map.groupBy(trades, t => t.fund)) {
    for (const t of mine) if (t.buy) latest(account.bought, fund, t.date);
    const { lots, sold, left, chosen } = replay(mine), known = sold.filter(s => Number.isFinite(s.gain));
    if (left) bad[fund] ??= SHORT;
    else if (sold.some(s => !Number.isFinite(s.gain) && s.date >= since)) bad[fund] ??= 'a buy or a sale has no amount, so the gain is not known';
    if (bad[fund]) continue;
    account.sold.push(...known.map(s => ({ ...s, fund })));
    if (chosen) account.oldest.push(fund);
    if (sum(lots, l => l.shares) < 1e-4) continue;   // a sale can leave a crumb of a share
    account.funds[fund] = lots;
    if (lots.some(l => l.cost === null)) account.notes.push(`The file does not show what each buy of ${fund} cost. Without the cost, the plan does not sell it in a taxable account.`);
  }
  for (const [fund, why] of Object.entries(bad)) account.notes.push(`${fund} is not imported: ${why}. You can add it by hand.`);
}
const unsure = funds => `The file does not say if the sales of ${[...new Set(funds)].join(', ')} were short-term, so they count as short-term. Add the closed lots to the file.`;

// Activity Statement: rows "section,Header,names..." and then "section,Data,values...".
function readIBKR(rows) {
  const read = section => {
    let head = [];
    return rows.filter(r => r[0] === section).flatMap(r => {
      if (r[1] === 'Header') head = r;
      return r[1] === 'Data' ? [Object.fromEntries(head.map((h, i) => [h, r[i]]))] : [];
    });
  };
  const info = Object.fromEntries(read('Account Information').map(r => [r['Field Name'], r['Field Value']]));
  const account = report('IBKR', info.Account ?? '');
  account.type = typeOf(`${info['Account Type']} ${info['Customer Type']}`);
  account.names = Object.fromEntries(read('Financial Instrument Information').filter(r => r.Symbol && r.Type !== 'COMMON').map(r => [tickerOf(r.Symbol), r.Description]));
  addCash(account, number(read('Cash Report').find(r => r['Currency Summary'] === 'Ending Cash' && r.Currency === 'Base Currency Summary')?.Total), info['Base Currency'] ?? 'USD');
  addPositions(account, read('Open Positions').map(r => ({ fund: r.Symbol, currency: r.Currency, kind: r['Asset Category'], level: r.DataDiscriminator,
    // "2026-04-01 (Vesting: 2026-05-15)": the year starts at the second date.
    date: r.Open?.match(/\d{4}-\d\d-\d\d/g)?.at(-1) ?? null, shares: number(r.Quantity), value: number(r.Value), cost: number(r['Cost Basis']) })));
  const all = read('Trades').filter(t => isStock(t['Asset Category']) && t.Symbol), trades = all.filter(t => t.Currency === 'USD');
  abroad(account, all.filter(t => t.Currency !== 'USD' && number(t['Realized P/L'])).map(t => t.Symbol));
  if (trades.length) account.sold = [];
  // A sale is an "Order" line, one or more "Trade" lines, or both. Its "ClosedLot" lines come next.
  const level = trades.some(t => t.DataDiscriminator === 'Order') ? 'Order' : 'Trade', sales = [], open = [];
  let last;
  for (const t of trades) {
    const fund = tickerOf(t.Symbol), gain = number(t['Realized P/L']), date = t['Date/Time']?.slice(0, 10);
    if (t.DataDiscriminator === 'ClosedLot') {
      if (last?.fund === fund && Number.isFinite(gain)) account.sold.push({ date: last.date, fund, gain, short: !/\bLT\b/.test(t.Code) });
      else open.push(fund);
    } else if (['Order', 'Trade'].includes(t.DataDiscriminator)) last = { fund, date };
    if (t.DataDiscriminator !== level || !isDay(date)) continue;
    if (number(t.Quantity) > 0) latest(account.bought, fund, date);
    if (gain) sales.push({ date, fund, gain });
  }
  if (open.length) account.notes.push(`The file has no sale for the closed lots of ${[...new Set(open)].join(', ')}, so their gain does not count.`);
  // Without closed lots, the summary of the period has both results of each fund.
  const closed = new Set(account.sold?.map(s => s.fund)), guess = [];
  const results = Object.fromEntries(read('Realized & Unrealized Performance Summary').filter(r => r.Symbol && isStock(r['Asset Category']))
    .map(r => [tickerOf(r.Symbol), ['S/T', 'L/T'].map(t => number(r[`Realized ${t} Profit`]) + number(r[`Realized ${t} Loss`]))]));
  for (const [fund, mine] of Map.groupBy(sales.filter(s => !closed.has(s.fund)), s => s.fund)) {
    const [short, long] = results[fund] ?? [NaN, 0], { date } = mine.at(-1);
    if (short && long) account.sold.push({ date, fund, gain: short, short: true }, { date, fund, gain: long, short: false });
    else account.sold.push(...mine.map(s => ({ ...s, short: !long })));
    if (!results[fund]) guess.push(fund);
  }
  if (guess.length) account.notes.push(unsure(guess));
  const [from, to = from] = (read('Statement').find(r => r['Field Name'] === 'Period')?.['Field Value'] ?? '').split(' - ').map(d => new Date(`${d} UTC`));
  if (+from && +to) {
    [account.from, account.to] = [from, to].map(d => d.toISOString().slice(0, 10));
    if (late(account)) account.notes.push(late(account));
  }
  return [account];
}

function addCash(account, cash, currency) {
  if (cash < 0) account.notes.push('The cash is negative (a margin loan), and the plan does not pay it back.');
  if (!(cash >= 0)) return;
  account.cash = cash;
  if (currency !== 'USD') account.cashIn = currency;
}
const abroad = (account, funds) => funds.length && account.notes.push(`The sales of ${[...new Set(funds)].join(', ')} are not in dollars, so the page does not count their gains. The US tax takes the exchange rate of each day.`);

// IBKR lists a "Summary" line for the whole position, a "Lot" line for each purchase, or both.
function addPositions(account, lines) {
  const good = p => CURRENCIES.includes(p.currency) && p.value > 0 && p.cost >= 0 && isStock(p.kind);
  const skipped = [];
  for (const group of Map.groupBy(lines, p => `${p.fund} ${p.currency}`).values()) {
    const lots = group.filter(p => /^lot$/i.test(p.level)), all = group.filter(p => /^summary$/i.test(p.level)), [{ fund, currency }] = group;
    // Some statements list only a part of the lots.
    const whole = lots.every(good) && (!all.length || Math.abs(sum(lots, l => l.shares) - sum(all, l => l.shares)) < 1e-6);
    const use = lots.length && whole ? lots : all;
    if (!use.length || !use.every(good) || account.funds[tickerOf(fund)]) skipped.push(fund);
    else addFund(account, tickerOf(fund), currency, use.map(({ date, shares, value, cost }) => ({ date, shares, value, cost })));
  }
  if (skipped.length) account.notes.push(`Not imported (an option, a short position or a currency that the page does not know): ${[...new Set(skipped)].join(', ')}.`);
}
// The US tax takes the cost at the exchange rate of the day of the purchase, and the file does not
// have that rate.
function addFund(account, fund, currency, lots) {
  account.funds[fund] = currency === 'USD' ? lots : lots.map(l => ({ ...l, cost: null }));
  if (currency === 'USD') return;
  (account.currencies ??= {})[fund] = currency;
  account.notes.push(`${fund} is in ${currency}. Type its cost in US dollars, at the exchange rate of the day of each purchase. Without the cost, the plan does not sell it in a taxable account.`);
}

// A Flex Query of IBKR, as XML or CSV. Both become records with the names of the XML in lower case.
const isFlex = row => row.some(h => /^(client)?accountid$/i.test(h));
const flexRecord = pairs => Object.fromEntries(pairs.map(([key, value]) => [key.toLowerCase().replace(/^client(?=account)|primary$|\//g, ''), value ?? '']));
const flexXML = text => [...text.matchAll(/<(?:OpenPosition|CashReportCurrency|AccountInformation|Trade|Lot|WashSale)((?:\s+\w+="[^"]*")+)/g)].map(([, inside]) =>
  flexRecord([...inside.matchAll(/(\w+)="([^"]*)"/g)].map(([, key, value]) => [key, value.replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&quot;', '"').replaceAll('&apos;', "'").replaceAll('&amp;', '&')])));
function flexCSV(rows) {
  let head = [];
  return rows.flatMap(r => {
    if (isFlex(r)) { head = r; return []; }
    return [flexRecord(head.map((h, i) => [h, r[i]]))];
  });
}
function readFlex(records) {
  const day = text => (text ?? '').match(/^(\d{4})-?(\d\d)-?(\d\d)/)?.slice(1).join('-') ?? null;
  const accounts = [];
  for (const [id, mine] of Map.groupBy(records.filter(r => r.accountid), r => r.accountid)) {
    const all = mine.filter(r => r.positionvalue && r.symbol), last = all.map(r => r.reportdate ?? '').sort().at(-1);
    const open = all.filter(r => (r.reportdate ?? '') === last), to = day(last);   // a query for several days repeats the positions
    if (!open.length) continue;
    const account = report('IBKR', id), info = mine.find(r => r.accounttype !== undefined);
    const base = info?.currency ?? (open.some(r => r.currency === 'USD' && number(r.fxratetobase) === 1) ? 'USD' : '');
    const cash = number(mine.findLast(r => r.currency === 'BASE_SUMMARY' && r.endingcash)?.endingcash);
    if (to) account.to = to;
    if (base) addCash(account, cash, base);
    addPositions(account, open.map(r => ({ fund: r.symbol, currency: r.currency, kind: r.assetcategory ?? r.assetclass, level: r.levelofdetail ?? 'SUMMARY',
      date: day(r.holdingperioddatetime) ?? day(r.opendatetime), shares: number(r.position ?? r.quantity), value: number(r.positionvalue), cost: number(r.costbasismoney) })));
    for (const r of mine) if (r.buysell === 'BUY' && r.symbol) latest(account.bought, tickerOf(r.symbol), day(r.tradedate));
    // A sale has an execution, "closed lots", and "wash sale" lines that take back a loss.
    const done = mine.filter(r => r.symbol && Number(r.fifopnlrealized) && isStock(r.assetcategory ?? r.assetclass)), local = r => (r.currency || 'USD') === 'USD', results = done.filter(local);
    abroad(account, done.filter(r => !local(r)).map(r => r.symbol));
    const lots = results.filter(r => /^(CLOSED_LOT|WASH_SALE)$/.test(r.levelofdetail)), known = new Set(lots.map(r => r.symbol)), when = {};
    const sales = results.filter(r => r.levelofdetail === 'EXECUTION' && !known.has(r.symbol));
    if (mine.some(r => r.buysell)) account.sold = [...lots, ...sales].map(r => ({
      date: when[r.symbol] = day(r.tradedate) ?? when[r.symbol], fund: tickerOf(r.symbol), gain: Number(r.fifopnlrealized), short: !/\bLT\b/.test(r.notes ?? r.notescodes ?? ''),
    })).filter(s => s.date);
    if (sales.length) account.notes.push(unsure(sales.map(r => tickerOf(r.symbol))));
    accounts.push(account);
  }
  if (!accounts.length) throw new Error('this Flex Query has no open positions in it. Add the section "Open Positions" to the query');
  return accounts;
}

// A list of positions with a line of column names: Fidelity, Schwab, Vanguard, E*TRADE, Merrill, TIAA,
// T. Rowe Price, J.P. Morgan, Ameriprise, Webull, or a spreadsheet of the visitor.
const COLUMNS = {
  symbol: /^(symbol|ticker)$/, name: /^((security )?description|(investment |fund )?name|your investments)$/, shares: /^(quantity|shares)$/,
  value: /^((current|market|mkt\.|total) )?value( \$| \(\$\))?$/, price: /^((last|share|current|market|mkt\.) )?price( \$| \(\$\))?$/,
  cost: /^(cost basis( total)?|(total )?cost)$/, gain: /^(total gain \$|unrealized gain\/loss \(\$\))$/, each: /^(average cost( basis)?|cost per share|cost price|unit cost|price paid \$)$/,
  number: /^((fund )?account number|account( #|( name)?\/number| description)?|plan number)$/, label: /^(account (type|name|registration)|plan name)$/,
  date: /^((purchase|acquisition|open) date|date acquired)$/, currency: /^currency$/,
};
const TRADES = /^(action|trade date|activity date|run date|transaction type)$/;
function readPositions(rows) {
  const accounts = {};
  let cols = null, title = '', trades = false, named = false;
  for (const r of rows) {
    if (named) title = r[0];
    named = r[0] === 'Account' && r[1] === 'Net Account Value';   // E*TRADE: the next line has the name of the account
    // Schwab: "Qty (Quantity)", Webull: "last_price"
    const head = r.map(h => h.toLowerCase().replaceAll('_', ' ').replace(/^.*\((quantity|market value)\)$/, '$1'));
    const at = Object.fromEntries(Object.entries(COLUMNS).map(([key, test]) => [key, head.findIndex(h => test.test(h))])), has = key => at[key] >= 0;
    if (Object.keys(at).filter(has).length > 1) {
      const log = head.some(h => TRADES.test(h));
      trades ||= log;
      cols = !log && has('shares') && (has('symbol') || has('name')) && ['value', 'price', 'cost', 'each'].some(has) ? at : null;
      if (head[0] === 'your investments') title ||= 'TIAA';
      continue;
    }
    const full = r.filter(c => c);
    if (full.length === 1 && !/^(total|data as of|view|filters|generated|\$)/i.test(full[0])) title = full[0].match(/^Positions for (?:account )?(.+) as of/)?.[1] ?? full[0];
    if (!cols || full.length < 2) continue;

    const cell = key => (r[cols[key]] ?? '').replace(/^(--|n\/a)$/i, ''), amount = key => number(cell(key)), first = (...list) => list.find(Number.isFinite) ?? null;
    const [, name, inside] = cell('name').match(/^(.*) \(([A-Z]{1,5})\)$/) ?? [, cell('name')];   // TIAA: "Name of the fund (VIIIX)"
    const symbol = cell('symbol') || inside || '', what = name || symbol;
    if (!what || /^total /i.test(symbol) || /^((account|positions|grand) )?total$|^all investments$/i.test(symbol || name)) continue;
    const shares = first(amount('shares')), value = first(amount('value'), shares * amount('price')), ticker = /^[A-Z][A-Z0-9]{0,5}([./ -][A-Z0-9]{1,3})?$/.test(symbol);
    if (shares === null && value === null && !ticker) continue;   // a footnote
    // Vanguard writes the number of the fund before the number of the account.
    const id = cell('number').replace(/^\d{4}-(?=\d{8}$)/, '') || title, label = cell('label'), end = id.replace(/\W/g, '').slice(-4);
    const account = accounts[`#${id}`] ??= { ...report('', ''), id, name: label ? `${label} …${end}` : /[a-z]/i.test(id) ? id.replace('...', '…') : id ? `Account …${end}` : 'Imported account', skipped: [], money: [] };
    const option = /^-|. (call|put)\b|\d{6}[CP]\d/i.test(symbol) || /^(call|put) /i.test(name) || r.some(c => /^options?$/i.test(c));
    // Without a currency, the symbol of a foreign exchange shows that the price is not in dollars.
    const currency = cell('currency').toUpperCase() || 'USD', unknown = currency === 'USD' ? /^\d{1,6}$|\d\.[A-Z]+$|\.[A-Z]{2}$/.test(symbol) : !CURRENCIES.includes(currency);
    const money = symbol.endsWith('**') || /money market|cash reserves|bank deposit/i.test(what);   // Fidelity: "SPAXX**"
    if (!option && !unknown && (money || /^(cash|pending activity)\b/i.test(what))) {
      if (account.cash === null && currency !== 'USD') account.cashIn = currency;
      if (currency !== (account.cashIn ?? 'USD')) { account.skipped.push(`${what} in ${currency}`); continue; }
      account.cash = (account.cash ?? 0) + first(value, shares, 0);
      if (money && !symbol.endsWith('**')) account.money.push(symbol || name);
      continue;
    }
    if (option || unknown || shares < 0 || value < 0 || (value === null && !(shares > 0)) || /^brokeragelink$/i.test(what)) { account.skipped.push(symbol || name); continue; }
    if (value === 0) continue;
    // A bond has a long number in place of a ticker, so it goes by its name.
    const fund = ticker ? tickerOf(symbol) : what;
    const date = [usDay(cell('date')), cell('date')].find(isDay) ?? null;
    const lot = { date, shares, value, cost: first(amount('cost'), value - amount('gain'), shares * amount('each')) };
    if (!account.funds[fund]) addFund(account, fund, currency, [lot]);
    else if ((account.currencies?.[fund] ?? 'USD') !== currency) { account.skipped.push(fund); continue; }
    else account.funds[fund].push(currency === 'USD' ? lot : { ...lot, cost: null });
    latest(account.bought, fund, date);
    if (name) (account.names ??= {})[fund] = name;
  }
  if (!Object.keys(accounts).length) throw new Error(trades ? 'this file lists trades. Download the positions, the list of what you own now' : 'this is not a file that the page can read. A list of positions needs a line with column names, for example Symbol, Quantity and Value');
  return Object.values(accounts).map(({ skipped, money, ...account }) => {
    if (skipped.length) account.notes.push(`Not imported (an option, a short position, cash or a price in another currency, no price, or a link to another account): ${skipped.join(', ')}.`);
    if (money.length) account.notes.push(`Money market funds count as cash: ${money.join(', ')}.`);
    if (account.cash < 0) { account.cash = null; account.notes.push('The cash is negative (a margin loan), and the plan does not pay it back.'); }
    return account;
  });
}

// The history of the visitor: each buy and each sale on its own line, and the cash.
const HISTORY = ['action', 'date', 'symbol', 'shares', 'amount'];
function readHistory(rows, at) {
  const names = rows[at].map(h => h.toLowerCase()), accounts = {};
  for (const [i, r] of rows.entries()) {
    if (i <= at || !r.some(c => c)) continue;
    const cell = name => r[names.indexOf(name)] ?? '', action = cell('action').toLowerCase(), day = cell('date'), symbol = cell('symbol');
    const date = [usDay(day), day].find(isDay) ?? null, shares = number(cell('shares')), amount = Math.abs(number(cell('amount'))), price = number(cell('current price'));
    const id = cell('account'), account = accounts[`#${id}`] ??= { ...report('', ''), id, name: id || 'Imported account', trades: [], prices: {} };
    if (action === 'cash' && Number.isFinite(amount)) { account.cash = (account.cash ?? 0) + number(cell('amount')); continue; }
    if (!['buy', 'sell'].includes(action) || !symbol || !(shares > 0) || (day ? !date : action === 'sell'))
      throw new Error(`line ${i + 1} is not clear. The action is Buy, Sell or Cash. A buy and a sale need a symbol and the shares, a sale needs its date, and cash needs an amount`);
    const fund = /^[a-z]{1,5}([./ ][a-z])?$/i.test(symbol) ? tickerOf(symbol.toUpperCase()) : symbol;
    account.trades.push({ date, fund, buy: action === 'buy', shares, amount });
    if (price > 0) account.prices[fund] = price;
  }
  if (!Object.keys(accounts).length) throw new Error('this file has no buys, sales or cash in it');
  return Object.values(accounts).map(({ trades, prices, ...account }) => {
    settle(account, trades.sort((a, b) => (a.date ?? '').localeCompare(b.date ?? '')));
    for (const [fund, lots] of Object.entries(account.funds)) for (const l of lots) l.value = prices[fund] ? l.shares * prices[fund] : null;
    return account;
  });
}

// Account activity report: all the lines since the start date, newest first.
function readRobinhood([head, ...rows]) {
  const accounts = {}, col = name => head.indexOf(name), cell = (r, name) => r[col(name)] ?? '';
  const lines = rows.reverse().map(r => ({
    id: cell(r, 'Account Type'), date: usDay(cell(r, 'Activity Date')), fund: tickerOf(cell(r, 'Instrument')), code: cell(r, 'Trans Code'),
    name: cell(r, 'Description').split('\n')[0].trim(), quantity: cell(r, 'Quantity'), shares: number(cell(r, 'Quantity')), price: number(cell(r, 'Price')), amount: number(cell(r, 'Amount')),
  })).filter(t => t.date).sort((a, b) => a.date.localeCompare(b.date));
  // Without a name in the report, the lines of its first day identify the account.
  const first = lines => JSON.stringify(lines.filter(l => l.date === lines[0].date).map(l => [l.date, l.fund, l.code, l.shares, l.amount]));
  for (const { id, date, fund, code, name, quantity, shares, price, amount } of lines) {
    const account = accounts[id] ??= { ...report(`Robinhood ${id}`.trim(), ''), id: `Robinhood ${id || first(lines)}`, names: {}, prices: {}, trades: [], bad: {}, money: 0 };
    account.money += amount || 0;
    account.to = date;
    // Only the lines show that this is an IRA: a contribution to it, or the match of Robinhood.
    if (!id && (code === 'CFIR' || /\(IRA Match\)/.test(name))) Object.assign(account, { name: 'Robinhood IRA', type: 'ira' });
    if (!fund || !quantity) continue;
    if (/^(BTO|BTC|STO|STC|OEXP|OASGN|OEXCS|OCA|OCC)$/.test(code)) account.options = true;
    // REC: free shares, without an amount.
    else if (['Buy', 'Sell', 'REC'].includes(code) && shares > 0 && (code === 'REC' || amount)) {
      account.trades.push({ date, fund, buy: code !== 'Sell', shares, amount: Math.abs(amount) });
      account.names[fund] = name;
      if (price > 0) account.prices[fund] = { price, date };
    } else account.bad[fund] ??= `the line "${code}" changes the shares`;
  }
  const used = Object.values(accounts).filter(a => a.trades.length || a.options || Object.keys(a.bad).length);
  if (!used.length) throw new Error('this report has no trades in it');
  return used.map(({ trades, bad, options, money, ...account }) => {
    settle(account, trades, bad);
    if (options) account.notes.push('Options are not imported.');
    if (money > -0.005 && !Object.values(bad).includes(SHORT)) {
      account.cash = Math.max(0, cents(money));
      account.notes.push(`The cash is the sum of all lines, and the newest one is from ${account.to}. That is right only if the report starts on the day you opened the account, so compare it with Robinhood.`);
    }
    return account;
  });
}

// TIAA: the list of transactions. A sale has a negative quantity, and a fund has no ticker.
function readTIAA([head, ...rows]) {
  const lines = rows.reverse().map(r => Object.fromEntries(head.map((h, i) => [h, r[i] ?? ''])))
    .map(r => ({ id: r.AccountId, date: usDay(r.Date ?? ''), fund: r.Security, buy: number(r.Quantity) > 0 && !/^sell/i.test(r.Action), shares: Math.abs(number(r.Quantity)), amount: Math.abs(number(r.Amount)), price: number(r.Price) }))
    .filter(t => t.date && t.fund && t.shares > 0);
  if (!lines.length) throw new Error('this file has no buys or sales in it');
  return [...Map.groupBy(lines, t => t.id)].map(([id, trades]) => fromTrades(report('TIAA', id), trades));
}
// An account that is known only from its trades.
function fromTrades(account, trades) {
  trades.sort((a, b) => a.date.localeCompare(b.date));
  Object.assign(account, { trades, from: trades[0].date, to: trades.at(-1).date, funds: {}, bought: {}, notes: [], prices: {} });
  for (const t of trades) {
    t.amount ??= NaN;   // a saved file has null for it
    if (t.price > 0) account.prices[t.fund] = { price: t.price, date: t.date };
  }
  settle(account, trades);
  account.notes.push(`The shares come from the trades between ${account.from} and ${account.to}. They are right only if you had no shares before that and no trades after it. If you have files of other years, import them too.`);
  return account;
}

// Quicken file: one INVSTMTRS block for each account. OFX version 1 does not close the value tags.
function readOFX(text) {
  const blocks = (source, tag) => [...source.matchAll(new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`, 'gi'))].map(m => m[1]);
  const field = (source, tag) => source.match(new RegExp(`<${tag}>([^<\\r\\n]*)`, 'i'))?.[1].trim() ?? '';
  const plain = t => t.replace(/&amp;/g, '&');
  const names = Object.fromEntries(blocks(text, 'SECINFO')
    .map(s => [field(s, 'UNIQUEID'), plain(field(s, 'TICKER') || field(s, 'SECNAME'))]));
  const name = field(text, 'ORG') || 'Quicken file';
  const accounts = blocks(text, 'INVSTMTRS').map(s => {
    const account = report(name, field(s, 'ACCTID'));
    const cash = number(field(s, 'AVAILCASH')), [, ...to] = field(s, 'DTASOF').match(/^(\d{4})(\d\d)(\d\d)/) ?? [];
    if (to.length) account.to = to.join('-');
    if (cash >= 0) account.cash = cash;
    for (const p of blocks(s, 'INVPOS')) {
      const id = field(p, 'UNIQUEID'), fund = names[id] || id, value = number(field(p, 'MKTVAL'));
      if (value > 0) (account.funds[fund] ??= []).push({ date: null, shares: number(field(p, 'UNITS')), value, cost: null });
      else if (value < 0) account.notes.push(`${fund} is not imported: it is a short position.`);
    }
    return account;
  });
  if (!accounts.length) throw new Error('this Quicken file has no investment account in it');
  return accounts;
}

const cents = v => +v.toFixed(2);
// One holding for all the lots of a fund. Without the cost of every lot, the fund has no cost, and
// without a price no value.
export function holding(fund, lots) {
  const known = lots.every(l => l.cost !== null), shares = sum(lots, l => l.shares);
  return {
    fund, value: lots.some(l => l.value === null) ? null : cents(sum(lots, l => l.value)), cost: known ? cents(sum(lots, l => l.cost)) : null,
    ...(known && (lots.length > 1 || lots[0].date) ? { lots: lots.map(({ date, shares, cost }) => ({ date, shares, cost })) } : shares > 0 && { shares }),
  };
}

// Cells copied from a spreadsheet, a row for each holding. `from` is the column of the first cell.
// The class can be left out.
const CELLS = ['fund', 'cls', 'shares', 'price', 'value', 'cost'];
export function readCells(text, from) {
  const rows = text.split(/\r?\n/).map(r => r.split('\t').map(c => c.trim())).filter(r => r.some(c => c)), isNumber = c => c && !Number.isNaN(number(c));
  if (from === 'fund' && /^(symbol|ticker|fund|name|ticker or name)$/i.test(rows[0]?.[0]) && !rows[0].some(isNumber)) rows.shift();
  const names = CELLS.slice(CELLS.indexOf(from)).filter(name => !(name === 'cls' && from === 'fund' && rows.some(r => isNumber(r[1]))));
  return rows.map(r => {
    const row = Object.fromEntries(names.slice(0, r.length).map((name, i) => {
      if (name === 'fund' || name === 'cls') return [name, r[i]];
      if (r[i] && !(number(r[i]) >= 0)) throw new Error(`"${r[i]}" is not a number. The columns are the ticker, the class, the shares, the price, the value and the cost.`);
      return [name, r[i] ? number(r[i]) : null];
    }));
    if (Math.abs(row.shares * row.price - row.value) > 0.01 * row.value && row.value !== null) throw new Error(`${row.fund ?? 'A row'}: ${r.join(', ')}. The shares times the price are not the value.`);
    return row;
  });
}

// Older versions of this page opened with these accounts: the name, the cash and the holdings of each.
// Their files have no `clean`. In all others, a holding with the same numbers belongs to the visitor.
const INVENTED = [
  ['Brokerage', 5000, ['VTI 39000', 'VTI 35000', 'VXUS 11000']],
  ['Roth IRA', 0, ['VTI 66.6667', 'VTI 20000']],
  ['401(k) at work', 0, ['S&P 500 fund 10000', 'Foreign stock fund 0', 'Bond fund 30000']],
];
// The file that the page saves is its state as JSON. A file from outside can hold anything.
export function readSaved(text) {
  const amount = v => v === null || v === undefined || Number.isFinite(v);
  const items = (list, test) => Array.isArray(list) && list.every(v => v && test(v));
  const lot = l => amount(l.shares) && amount(l.cost) && (l.date === null || l.date === undefined || isDay(l.date));
  let s;
  try { s = JSON.parse(text); } catch { /* the check below refuses it */ }
  const cls = c => c === null || (Array.isArray(c) ? c.length <= s.classes.length && c.every(amount) : Number.isInteger(c) && c >= 0 && c < s.classes.length);
  const money = c => c === undefined || CURRENCIES.includes(c), quote = h => typeof h.fund === 'string' && amount(h.price) && (h.at === undefined || isDay(h.at)) && money(h.currency);
  const holds = h => quote(h) && cls(h.cls) && [h.value, h.cost, h.shares].every(amount) && [h.auto, h.check].every(v => v === undefined || v === true)
    && (h.lots === undefined || (items(h.lots, lot) && h.lots.length > 0));
  const good = s && ['cash', 'rebalance', 'harvest', 'taxed'].includes(s.mode) && amount(s.losses)
    && amount(s.band) && amount(s.smallest) && [undefined, true, false].includes(s.homeOnly) && (s.home === undefined || COUNTRIES.includes(s.home)) && money(s.currency) && Object.entries(s.rates ?? {}).every(([c, r]) => CURRENCIES.includes(c) && r?.rate > 0 && amount(r.rate) && isDay(r.at)) && Object.values(s.use ?? {}).every(v => typeof v === 'boolean') && Object.values(s.keys ?? {}).every(v => typeof v === 'string')
    && items(s.classes, c => typeof c.name === 'string' && amount(c.target) && [c.dollars, c.bonds].every(v => v === undefined || v === true) && items(c.buy ?? [], quote)) && s.classes.length > 0
    && items(s.accounts, a => typeof a.name === 'string' && Object.hasOwn(TYPES, a.type) && amount(a.rate) && amount(a.short) && amount(a.cash) && [undefined, true].includes(a.leave) && money(a.cashIn) && items(a.holdings, holds)
      && Object.values(a.wait ?? {}).every(lots => items(lots, l => l.shares > 0 && lot(l))) && items([...a.notes ?? [], ...a.oldest ?? []], n => typeof n === 'string')
      && items(a.sold ?? [], s => isDay(s.date) && typeof s.fund === 'string' && Number.isFinite(s.gain) && typeof s.short === 'boolean')
      && [a.from, a.to].every(d => d === undefined || isDay(d))
      && (a.trades === undefined || (a.trades?.length > 0 && items(a.trades, t => isDay(t.date) && typeof t.fund === 'string' && typeof t.buy === 'boolean' && t.shares > 0 && amount(t.amount) && amount(t.price))))
      && Object.values(a.prices ?? {}).every(p => p?.price > 0 && amount(p.price) && isDay(p.date)) && Object.values(a.bought ?? {}).every(isDay)) && Object.values(s.known ?? {}).every(cls) && Object.values(s.names ?? {}).every(n => typeof n === 'string') && Object.values(s.tickers ?? {}).every(t => TICKER.test(t));
  if (!good) throw new Error('this is not a file that this page saved, or it is damaged');
  // An older version of this page did not use the short name of the country.
  for (const c of s.classes) {
    const name = c.name.replace(/^Home country(?= )/, shortOf(s.home ?? US.name));
    if (!s.classes.some(other => other.name === name)) c.name = name;
  }
  // An older version of this page had the emergency fund apart from the cash.
  const { amount: apart, cash } = s.emergency ?? {}, keep = s.classes[CASH];
  if (Number.isFinite(apart) && apart > 0) Object.assign(keep, { target: apart + (keep.dollars ? keep.target ?? 0 : 0), dollars: true }, !cash && { bonds: true });
  delete s.emergency;
  // The invented holdings go, and what the visitor typed next to them stays.
  if (!s.clean) s.accounts = s.accounts.filter(a => {
    const [, cash, funds] = INVENTED.find(([name]) => name === a.name) ?? [];
    const own = a.holdings.filter(h => !funds?.includes(`${h.fund} ${h.cost ?? h.shares ?? h.value}`)), all = own.length === a.holdings.length;
    a.holdings = own;
    return all || own.length || a.cash !== cash;
  });
  delete s.example;
  s.clean = true;
  // An older version of this page kept the funds without a price in a list of their own.
  for (const a of s.accounts) {
    for (const [name, lots] of Object.entries(a.wait ?? {})) a.holdings.push({ ...holding(name, lots.map(l => ({ ...l, value: null }))), cls: s.known?.[name] ?? null });
    delete a.wait;
  }
  // An older version of this page did not save the shares of a lot.
  for (const a of s.accounts) for (const h of a.holdings) if (h.lots?.some(l => l.shares === undefined)) {
    delete h.lots;
    if (isTaxed(a)) (a.notes ??= []).push(`Import the file again to get the purchases of ${h.fund}.`);
  }
  return s;
}

// The account type that the name of an account shows, or undefined.
export const typeOf = name => /\b40[13] ?\(?[abk]\b|\b457|brokeragelink|retirement plan/i.test(name) ? 'plan' : /\b(IRA|Roth)\b/i.test(name) ? 'ira'
  : /\bHSA\b|health savings/i.test(name) ? 'hsa' : /\b(individual|joint|transfer on death|TOD|trust)\b/i.test(name) ? 'taxable' : undefined;

/* --- The class of a fund, from its name --- */

// The FTSE list of September 2026: short name, market, its share of the world's stocks in percent, and
// how a text can name it, if not only by its name. Shares below 1% are in the "rest" lines.
const DEVELOPED = [
  ['US', 'United States', 63, String.raw`U\.?S\b|USA\b|United States|(?<!latin |north )america`], ['AU', 'Australia', 2], ['AT', 'Austria'], ['BE', 'Belgium', 0, 'belgi'],
  ['CA', 'Canada', 3, 'canad'], ['DK', 'Denmark', 0, 'denmark|danish'], ['FI', 'Finland', 0, 'finland|finnish'], ['FR', 'France', 2, 'france|french'], ['DE', 'Germany', 2, 'german'],
  ['GR', 'Greece', 0, 'greece|greek'], ['HK', 'Hong Kong'], ['IE', 'Ireland', 0, 'ireland|irish'], ['IL', 'Israel'], ['IT', 'Italy', 1, 'ital(y|ian)'], ['JP', 'Japan', 6], ['LU', 'Luxembourg'],
  ['NL', 'Netherlands', 1, 'netherlands|dutch'], ['NZ', 'New Zealand'], ['NO', 'Norway', 0, 'norw'], ['PL', 'Poland', 0, 'poland|polish'], ['PT', 'Portugal', 0, 'portug'], ['SG', 'Singapore'],
  ['KR', 'South Korea', 2, 'korea|south korea'], ['ES', 'Spain', 1, 'spain|spanish'], ['SE', 'Sweden', 1, 'swed'], ['CH', 'Switzerland', 2, 'swi(ss|tz)'],
  ['UK', 'United Kingdom', 3, String.raw`U\.?K\b|united kingdom|brit(ain|ish)`], ['', 'rest of the developed markets', 1],
];
const EMERGING = [
  ['BR', 'Brazil'], ['CL', 'Chile'], ['CN', 'China', 3, 'chin(a|ese)'], ['CO', 'Colombia'], ['CZ', 'Czech Republic', 0, 'czech'], ['EG', 'Egypt'], ['HU', 'Hungary', 0, 'hungar'], ['IS', 'Iceland'], ['IN', 'India', 2, String.raw`indian?\b`],
  ['ID', 'Indonesia'], ['KW', 'Kuwait'], ['MY', 'Malaysia'], ['MX', 'Mexico', 0, 'mexic'], ['PH', 'Philippines', 0, 'philippine'], ['QA', 'Qatar'], ['RO', 'Romania'], ['SA', 'Saudi Arabia', 0, 'saudi'], ['ZA', 'South Africa'],
  ['TW', 'Taiwan', 3], ['TH', 'Thailand', 0, 'thai'], ['TR', 'Turkey', 0, 'turk|türk'], ['UAE', 'United Arab Emirates', 0, String.raw`emirates|UAE\b`], ['VN', 'Vietnam'], ['', 'rest of the emerging markets', 2],
];
const markets = (list, emerging) => list.map(([short, name, share = 0, text = name]) => ({ short, name, share, text, emerging }));
const MARKETS = [...markets(DEVELOPED, false), ...markets(EMERGING, true)], US = MARKETS[0], OTHER = { short: 'Home country', name: 'Another country', share: 0, text: '(?!)' };
export const COUNTRIES = [...MARKETS, OTHER].map(m => m.name).filter(name => !name.startsWith('rest'));
// The currencies of these countries. This module counts in US dollars.
export const CURRENCIES = 'USD AED AUD BRL CAD CHF CLP CNY COP CZK DKK EGP EUR GBP HKD HUF IDR ILS INR ISK JPY KRW KWD MXN MYR NOK NZD PHP PLN QAR RON SAR SEK SGD THB TRY TWD VND ZAR'.split(' ');
export const shortOf = country => [...MARKETS, OTHER].find(m => m.name === country).short;
export const isEmerging = country => MARKETS.find(m => country.includes(m.name))?.emerging;

// The classes that the visitor can choose, by group. The page reads what a class holds from its name.
// "Home country" stands for the short name of the home country, for example "AU stocks".
export const OWN = ['My picks', 'My picks 2', 'My picks 3'];   // never guessed: only the visitor puts something there
export const CLASSES = {
  Stocks: ['US stocks', 'Home country stocks', 'International stocks', 'International developed stocks', 'Emerging markets stocks', 'Global stocks'],
  Bonds: ['Bonds', 'US bonds', 'International bonds', 'TIPS (inflation-protected bonds)'],
  Other: ['Real estate', 'Gold', 'Commodities', 'Crypto'],
  'Your own choice': OWN,
};
// The company size is the end of the name of a stock class: "US stocks", "US large cap".
const SIZE = / (stocks|(large|mid|small) cap)$/;
export const sizesOf = name => !SIZE.test(name) ? [] : [['stocks', 'All sizes'], ['large cap', 'Large cap'], ['mid cap', 'Mid cap'], ['small cap', 'Small cap']]
  .map(([size, text]) => [name.replace(SIZE, ` ${size}`), text]);
export const titled = name => OWN.includes(name) ? `${name} (discretionary)` : name;
// What one class can become, by group and by size. Each choice is [name of the class, text].
// Names of other classes are left out, and one of OWN is there. A new market keeps a free size.
export function choices(classes, own, country = US.name) {
  const free = name => name === own || !classes.some(c => c.name === name);
  const next = OWN.find(name => name === own) ?? OWN.find(free), size = own?.match(SIZE)?.[0] ?? ' stocks';
  const first = name => [name.replace(SIZE, size), ...sizesOf(name).map(([name]) => name)].find(free);
  const groups = Object.entries(CLASSES).map(([group, names]) => [group, [...new Set(names.map(name => name.replace('Home country', shortOf(country))))]
    .filter(name => names !== OWN || name === next).map(name => [first(name), titled(name)]).filter(([name]) => name)]);
  return { groups: groups.filter(([, names]) => names.length), sizes: sizesOf(own ?? '').filter(([name]) => free(name)) };
}
// Bonds and real estate funds pay income that is taxed each year in a taxable account.
export const paysIncome = name => ['bond', 'tips', 'estate'].includes(traits(name, US.name)?.asset);
// The classes that can hold an emergency fund.
export const isBond = name => traits(name, US.name)?.asset === 'bond' && !isForeign(name);
// Stocks and bonds that are not only from the US. Only a taxable account gets the foreign tax on
// their income back.
export const isForeign = (name, country = US.name) => { const t = traits(name, country); return !!t?.named && t.markets.some(m => m !== US); };
// The percent of each class, 0 for a target in money. The last empty one gets what the others leave,
// but not a class that still waits for its first target.
export const restOf = classes => classes.findLastIndex(c => !c.dollars && !c.ask && (c.target ?? null) === null);
export function targetsOf(classes) {
  const out = classes.map(c => c.dollars ? 0 : c.target ?? 0), last = restOf(classes);
  if (last >= 0) out[last] = Math.max(0, +(100 - sum(out, v => v)).toFixed(4));
  return out;
}

const SIZES = { large: 73, mid: 18, small: 9 };   // the share of each size in the world, in percent

// These hold several classes, or do not move like the class in their name.
const MIXED = /\b(target|retirement|freedom|life\w+|balanced|allocation|moderate|conservative|aggressive|income|premium|covered|options?|buffer\w*|hedged?|bull|bear|inverse|short(?!.(term|duration|maturity|intermediate))|ultra\w*|leveraged?|daily|[2-4]x|miners|preferred|convertible|vix|futures|dollar|currency|neutral|arbitrage|alternatives?|multi.?(asset|strategy)|money market|(t-|treas(ury)? )bills?|0-3 month|cref stock)\b|\d0\/\d0/i;
// An index fund that holds each market by its size, and the words of one that does not.
const INDEX = /\b(total|index|MSCI|FTSE|ACWI|IMI|core|broad|[35]000)\b/i;
const TILT = /growth|value|dividend|yield|quality|momentum|volatility|factor|equal|\bESG\b|select|leaders|social|climate|carbon|\b100\b|tech|energy|health|financ|bank|utilit|material|industrial|consumer|communication|infrastructure|clean|water|agri|timber|europe|eupac|asia|pacific/i;
// Words of indexes that hold only the US.
const ONLY_US = /\b(S&P(?!\/)|Russell|CRSP|QQQ|Nasdaq.?(100|composite)|Dow Jones|500 index|total (stock|bond) market|extended market|TIPS|inflation.protected)\b|treasur|\bmuni/i;
const ALL_SIZES = /\b(total|IMI|all.?cap|broad|core MSCI|[35]000|Vanguard FTSE (?!all))/i;

// The markets in the name of a class for a visitor from `home`, or null if it names none.
// The names of US funds are for a US visitor, and "developed" there means abroad.
function marketsIn(name, home, fund) {
  const out = [], all = fund ? MARKETS : [...MARKETS, OTHER], away = m => m.name !== home;
  const named = m => `(?:${m.text}${away(m) ? '' : '|home\\b|domestic'})`;
  const text = all.reduce((text, m) => text.replace(new RegExp(`\\b(ex|non|excluding|without)[ .-]*${named(m)}`, 'gi'), () => { out.push(m); return ''; }), name);
  const is = re => re.test(text), countries = all.filter(m => new RegExp(`\\b${named(m)}`, 'i').test(text));
  const abroad = is(/international|foreign|overseas|abroad/i), developed = all.filter(m => m.emerging === false);
  const base = is(/emerging|\bEM\b|latin america/i) ? all.filter(m => m.emerging)
    : countries.length ? countries
    : is(/EAFE/i) ? developed.filter(m => m !== US && m.name !== 'Canada')
    : is(/developed|europe|eupac|pacific/i) && !is(/asia/i) ? fund || abroad ? developed.filter(away) : developed
    : is(/asia/i) || (abroad && !fund) ? all.filter(away)
    : abroad ? is(/total|ACWI|world/i) || out.length ? all.filter(away) : developed.filter(away)
    : is(/MSCI world\b/i) ? developed
    : is(/\b(global|world\w*|ACWI)\b/i) || out.length ? all : null;
  return base && base.filter(m => !out.includes(m));
}

// What the name of a fund or of a class says, or null if it says too little.
function traits(text, home, fund = false) {
  const full = fund || !SIZE.test(text) ? text : text.replace(/^[A-Z]{2,3}(?= )/, short => MARKETS.find(m => m.short === short)?.name ?? short);
  const name = full.replace(/fixed income|\bbn?d\b/gi, 'bond').replace(/\bintl\b/gi, 'international').replace(/\btreas\b/gi, 'treasury').replace(/\b(global x|american (funds|century|beacon))\b/gi, ''), is = re => re.test(name);
  if (is(MIXED)) return null;
  const region = marketsIn(name, home, fund) ?? (fund && is(ONLY_US) ? [US] : null);
  const size = is(/\bs?mid(.?cap)?\b|\b(400|2500)\b|extended market|completion/i) ? 'mid' : is(/small|micro.?cap|\b(600|2000)\b/i) ? 'small' : is(/large|mega|\b500\b/i) ? 'large' : null;
  const asset = is(/real estate|\bREITs?\b/i) ? 'estate' : is(/\bTIPS\b|inflation.protected/i) ? 'tips'
    : is(/bond|treasur|\bmuni|mortgage|credit/i) ? 'bond' : is(/\bgold\b/i) ? 'gold' : is(/bitcoin|\bether|crypto/i) ? 'crypto' : is(/commodit|\boil\b/i) ? 'commodity'
    : region || size || is(/stock|equit|index|market|growth|value|dividend|sector|S&P|nasdaq|QQQ/i) ? 'stock' : null;
  const total = asset === 'stock' && !size && is(ALL_SIZES);
  return asset && {
    asset, total, named: !!region, sized: !!size || total, bySize: asset === 'stock' && is(INDEX) && !is(TILT),
    markets: region ?? [...MARKETS, OTHER],
    sizes: size ? [size] : Object.keys(SIZES),
  };
}

const NEAR = { tips: 'bond', estate: 'stock', gold: 'commodity' };   // the class to take if the fund has no class of its own

// The place in `classes` of the class that holds all of a fund or company, a list with the percent
// in each class if an index fund is in several, or null if the visitor has to pick.
// home: the countries of a company. country: where the visitor lives.
export function guessClass({ name, type = '', doubt, home }, classes, country = US.name) {
  const receipt = /depositary/i.test(type);
  if (doubt && !home) return null;
  const fund = !receipt && !['Common Stock', 'REIT'].includes(type) ? traits(name, US.name, true) : {
    asset: type === 'REIT' ? 'estate' : 'stock', sizes: Object.keys(SIZES),   // a company can be large or small
    markets: home ? home.map(at => MARKETS.find(m => at.includes(m.name)) ?? OTHER) : receipt ? [...MARKETS, OTHER].filter(m => m !== US) : [US],
  };
  if (!fund) return null;
  const wanted = classes.map(c => traits(c, country)), parts = classes.map(() => 0), used = new Set();
  // The class that covers the least wins: "US stocks" before "Global stocks". -1: two are equal.
  const place = (asset, market, size) => {
    const cover = wanted.flatMap((c, i) => c && c.asset === asset && c.markets.includes(market) && c.sizes.includes(size) ? [{ i, much: c.markets.length * c.sizes.length }] : []);
    const least = Math.min(...cover.map(c => c.much)), best = cover.filter(c => c.much === least);
    return best.length ? best.length > 1 ? -1 : best[0].i : null;
  };
  for (const market of fund.markets) {
    const at = fund.sizes.map(size => place(fund.asset, market, size) ?? place(NEAR[fund.asset], market, size) ?? (fund.total && size === 'mid' ? place(fund.asset, market, 'large') : null));
    if (at.some(i => i === null || i < 0) || (!fund.sized && new Set(at).size > 1)) return null;   // the name does not say the size
    at.forEach((i, n) => { used.add(i); parts[i] += market.share * SIZES[fund.sizes[n]]; });
  }
  if (used.size < 2) return used.size ? [...used][0] : null;
  if (!fund.bySize || !fund.named || !sum(parts, v => v)) return null;
  const mix = spread(parts, 100), whole = mix.indexOf(100);
  return whole < 0 ? mix.map(v => v || null) : whole;
}

// `total` in the proportions of `parts`, as whole numbers. The largest part takes what the others leave.
function spread(parts, total) {
  const all = sum(parts, v => v), out = parts.map(v => Math.round(total * v / all)), top = parts.indexOf(Math.max(...parts));
  out[top] = +(out[top] + total - sum(out, v => v)).toFixed(2);
  return out;
}

// The classes with the target of all stocks shared out by market size. It adds a missing class.
export function byMarketSize(classes, country = US.name) {
  if (classes.some(c => c.dollars && traits(c.name, country)?.asset === 'stock')) throw new Error('One of your stock classes has an amount as its target. Change it to % first.');
  const stocks = sum(targetsOf(classes).filter((_, i) => traits(classes[i].name, country)?.asset === 'stock'), v => v);
  if (!(stocks > 0)) throw new Error('Type the percent you want in stocks next to one of your stock classes first.');
  const here = `${shortOf(country)} stocks`, abroad = 'International stocks';
  for (const more of [[], [here], [abroad], [here, abroad]]) {
    const all = [...classes, ...more.map(name => ({ name, target: 0 }))], mix = guessClass({ name: 'Total World Stock Index' }, all.map(c => c.name), country);
    if (mix === null) continue;
    const parts = spread(all.map((_, i) => Array.isArray(mix) ? mix[i] ?? 0 : +(mix === i)), stocks);
    return all.map((c, i) => traits(c.name, country)?.asset === 'stock' ? { ...c, target: parts[i] } : c);
  }
  throw new Error('Two of your classes hold the same stocks, so this page cannot share them out. Give each class a market or a size in its name.');
}

// The classes after the home moves: "US stocks" becomes "AU stocks". For a class i with a new name,
// into[i] is the class that now has its funds, or null if the visitor has to pick.
export function moveHome(classes, from, to) {
  const into = {}, old = `${shortOf(from)} `, names = classes.map(c => c.name);
  const moved = classes.map((c, i) => {
    const what = c.name.slice(old.length), name = `${shortOf(to)} ${what}`;
    const used = names.includes(name);
    if (!c.name.startsWith(old) || traits(c.name, from)?.asset !== 'stock' || (used && from !== OTHER.name)) return c;
    into[i] = what;
    const { buy, ...rest } = c;   // these tickers are of the old country
    return used ? c : { ...rest, name };
  });
  for (const i in into) into[i] = from === OTHER.name ? null : guessClass({ name: `${from} ${into[i]}`, type: 'ETF' }, moved.map(c => c.name), to);
  return { classes: moved, into };
}

// The US listing in a reply of the symbol search of Twelve Data, or null.
export function readListing(reply, ticker) {
  const same = (Array.isArray(reply?.data) ? reply.data : []).filter(r => r?.symbol === ticker && typeof r.instrument_name === 'string');
  const us = same.find(r => r.country === 'United States');
  if (!us) return null;
  const name = us.instrument_name, type = String(us.instrument_type);
  // The legal form is foreign, or Toronto lists the same stock: the company may not be a US one.
  const doubt = type === 'Common Stock' && (/\b(plc|ltd|limited|AG|SE|N\.?V|S\.?A)\b/i.test(name)
    || same.some(r => r.exchange === 'TSX' && r.instrument_type === type && r.instrument_name === name));
  return { name, type, doubt };
}

// The US funds and stocks in a reply of the symbol search, each once: { symbol: name }.
export const readMatches = reply => Object.fromEntries((Array.isArray(reply?.data) ? reply.data : [])
  .filter(r => r?.country === 'United States' && TICKER.test(r.symbol) && typeof r.instrument_name === 'string').map(r => [r.symbol, r.instrument_name]));

// Where CNBC has the last price of each ticker. It answers a page of any site, without a key.
export function priceQuery(tickers) {
  for (const t of tickers) if (!TICKER.test(t)) throw new Error(`${t} is not a ticker`);
  return `https://quote.cnbc.com/quote-html-webservice/restQuote/symbolType/symbol?symbols=${tickers.join('%7C')}&requestMethod=itv&noform=1&partnerId=2&fund=1&output=json`;
}

// The price in US dollars and the day of each ticker, from that reply. An index has only points.
export function readPrices(reply, tickers) {
  const rows = reply?.FormattedQuoteResult?.FormattedQuote;
  if (!Array.isArray(rows)) throw new Error('no prices in the reply');
  return Object.fromEntries(rows.flatMap(r => {
    const price = +String(r?.last).replaceAll(',', ''), at = String(r?.last_time).slice(0, 10);   // the day in New York
    return tickers.includes(r?.symbol) && ['STOCK', 'FUND'].includes(r.type) && r.currencyCode === 'USD' && price > 0 && isDay(at) ? [[r.symbol, { price, at, currency: 'USD' }]] : [];
  }));
}

// CNBC finds a fund by the start of its name. Each broker writes the share class in its own way.
export const nameQuery = name => `https://symlookup.cnbc.com/symservice/symlookup.do?partnerid=20064&pgok=1&pgsize=50&prefix=${encodeURIComponent(name.match(/^.*?\bfund\b/i)?.[0] ?? name)}`;

const quoted = (price, at) => price > 0 && isDay(at) ? { price, at, currency: 'USD' } : null;
const dayIn = seconds => new Date(seconds * 1000).toLocaleDateString('en-CA', { timeZone: 'America/New_York' });
const refusal = status => Object.assign(new Error(`refused: ${status}`), { status });

// The services with prices, in the order in which the page asks them. `query` gives the next request
// for some of the tickers, and `read` the prices in its reply: { ticker: { price, at, currency } }.
export const PRICES = [{
  id: 'marketdata', name: 'marketdata.app', key: true,
  query(tickers, key) {
    const stocks = tickers.filter(t => !/^[A-Z]{4}X$/.test(t)), now = stocks.length ? stocks : tickers.slice(0, 1);   // a mutual fund has 5 letters, the last one X
    return { tickers: now, headers: { Authorization: `Bearer ${key}` },
      url: `https://api.marketdata.app/v1/${stocks.length ? `stocks/prices/?symbols=${now.join()}&extended=false` : `funds/candles/D/${now[0]}/?countback=1`}` };
  },
  read(reply, tickers) {
    if (reply?.s === 'no_data') return {};
    if (reply?.s !== 'ok') throw new Error('no prices in the reply');
    const rows = reply.symbol ? reply.symbol.map((t, i) => [t, reply.mid[i], reply.updated[i]]) : [[tickers[0], reply.c.at(-1), reply.t.at(-1)]];
    return Object.fromEntries(rows.filter(([t]) => tickers.includes(t)).map(([t, price, at]) => [t, quoted(price, dayIn(at))]));
  },
}, {
  id: 'alphavantage', name: 'Alpha Vantage', key: true, pause: 1200,   // milliseconds between two requests
  query: (tickers, key) => ({ tickers: tickers.slice(0, 1), url: `https://www.alphavantage.co/query?function=GLOBAL_QUOTE&symbol=${tickers[0]}&apikey=${encodeURIComponent(key)}` }),
  // It answers 200 also when it refuses. The text of a refusal can contain the key, so no message shows it.
  read(reply, [ticker]) {
    if (reply?.['Error Message']) throw refusal(401);
    if (reply?.Information || reply?.Note) throw refusal(429);
    const found = reply?.['Global Quote'];
    if (!found) throw new Error('no prices in the reply');
    return found['01. symbol'] === ticker ? { [ticker]: quoted(+found['05. price'], found['07. latest trading day']) } : {};
  },
}, {
  id: 'cnbc', name: 'CNBC',
  query: tickers => ({ tickers, url: priceQuery(tickers) }),
  read: readPrices,
}];

// The ticker of the US fund with exactly this name in that reply, or null.
export function readTicker(reply, name) {
  const plain = text => String(text).toLowerCase().match(/[a-z0-9]+/g)?.filter(word => !['the', 'cl', 'class', 'share', 'shares'].includes(word)).join(' ');
  const found = (Array.isArray(reply) ? reply : []).filter(r => r?.countryCode === 'US' && TICKER.test(r.symbolName) && plain(r.companyName) === plain(name));
  return found.length === 1 ? found[0].symbolName : null;
}

// What one unit of each currency is worth in `base`, and the day, from a reply of Frankfurter.
export const readRates = (reply, base) => Object.fromEntries((Array.isArray(reply) ? reply : [])
  .filter(r => r?.base === base && r.quote !== base && CURRENCIES.includes(r.quote) && r.rate > 0 && isDay(r.date)).map(r => [r.quote, { rate: 1 / r.rate, at: r.date }]));

// The companies with a ticker on the NYSE (Q13677) or Nasdaq (Q82059), and the country of each.
export const homeQuery = ticker => `SELECT ?name ?country WHERE { VALUES ?x { wd:Q13677 wd:Q82059 }
  ?c p:P414 ?s; wdt:P17 ?in; rdfs:label ?name. ?s ps:P414 ?x; pq:P249 "${ticker}". ?in rdfs:label ?country.
  FILTER NOT EXISTS { ?s pq:P582 ?end } FILTER(LANG(?name) = "en" && LANG(?country) = "en") }`;

// The home countries in a reply of Wikidata, or null.
export function readHome(reply, name) {
  const found = (reply?.results?.bindings ?? []).map(b => ({ name: b.name.value, country: b.country.value }));
  const first = text => text.toLowerCase().match(/[a-z0-9]+/)?.[0], same = found.filter(f => first(f.name) === first(name));
  const all = same.length ? same : found;   // an old company can have had the same ticker
  return all.length ? [...new Set(all.map(f => f.country))] : null;
}
