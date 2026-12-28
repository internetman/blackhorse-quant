// A local journal only. Quoted dividends affect the benchmark, never the user's cash.
(function (root) {
  'use strict';
  const codes = Object.freeze(['601398', '601288', '601988', '601939', '601328', '601658']);
  const fields = new Set(['id', 'date', 'code', 'side', 'price', 'qty', 'fee', 'note']);

  function validDate(date) {
    if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return false;
    const day = new Date(date + 'T00:00:00Z');
    return Number.isFinite(day.getTime()) && day.toISOString().slice(0, 10) === date;
  }

  function decimal(value, factor) {
    return Number.isFinite(value) && value >= 0 &&
      Math.abs(value * factor - Math.round(value * factor)) < 1e-6;
  }

  function marketDates(rows) {
    if (!Array.isArray(rows)) throw new Error('行情格式错误，请刷新。');
    const dates = new Map();
    let last = '';
    for (const row of rows) {
      if (!row || !validDate(row.date) || row.date <= last ||
          !Array.isArray(row.close) || row.close.length !== codes.length ||
          !Array.isArray(row.div) || row.div.length !== codes.length ||
          codes.some((_, i) => !Number.isFinite(row.close[i]) || row.close[i] <= 0 ||
            !Number.isFinite(row.div[i]) || row.div[i] < 0)) {
        throw new Error('六大行行情缺失或日期顺序异常，请刷新。');
      }
      dates.set(row.date, dates.size);
      last = row.date;
    }
    return dates;
  }

  function validate(trades, dates, first, last, today) {
    if (!Array.isArray(trades)) throw new Error('请导入交易流水数组。');
    const ids = new Set();
    trades.forEach((t, index) => {
      const fail = message => { throw new Error('第 ' + (index + 1) + ' 笔：' + message); };
      if (!t || typeof t !== 'object' || Array.isArray(t) ||
          Object.keys(t).some(k => !fields.has(k))) fail('流水字段不正确。');
      if (typeof t.id !== 'string' || !/^[A-Za-z0-9_.:-]{1,128}$/.test(t.id)) fail('记录编号无效。');
      if (ids.has(t.id)) fail('记录编号重复，请勿重复导入。');
      ids.add(t.id);
      if (!codes.includes(t.code) || !['buy', 'sell', 'div'].includes(t.side)) fail('银行或流水类型无效。');
      if (!validDate(t.date) || t.date > today) fail('请选择有效日期，不能晚于今天。');
      const weekday = new Date(t.date + 'T00:00:00Z').getUTCDay();
      if (t.side !== 'div' && (weekday === 0 || weekday === 6 ||
          (first && t.date >= first && t.date <= last && !dates.has(t.date)))) {
        fail('该日为非交易日或在已覆盖的行情中缺失。');
      }
      if (!decimal(t.fee, 100)) fail('费用须为非负金额，最多两位小数。');
      if (t.note !== undefined && (typeof t.note !== 'string' || t.note.length > 1000)) {
        fail('备注须为 1000 字以内的文本。');
      }
      if (t.side === 'div') {
        if (t.qty !== 0 || !decimal(t.price, 100) || t.price <= 0 || t.fee !== 0) {
          fail('分红请直接填入实收金额，股数及费用填 0。');
        }
      } else {
        if (!decimal(t.price, 10000) || t.price <= 0) fail('成交均价须大于 0，最多四位小数。');
        if (!Number.isSafeInteger(t.qty) || t.qty <= 0 || t.qty % 100 !== 0) {
          fail('买卖股数须为 100 股的正整数倍。');
        }
      }
      if (!Number.isSafeInteger(Math.round(t.price * Math.max(1, t.qty) * 100 + t.fee * 100))) {
        fail('金额过大。');
      }
    });
  }

  // Equal initial weights, fixed shares, gross cash dividends from the next session.
  function holdReturn(rows, start) {
    if (start === undefined) return null;
    const last = rows[rows.length - 1];
    const returns = codes.map((_, i) => {
      let value = last.close[i];
      for (let j = start + 1; j < rows.length; j++) value += rows[j].div[i];
      return value / rows[start].close[i] - 1;
    });
    return returns.reduce((a, b) => a + b, 0) / codes.length;
  }

  function compute(trades, rows = []) {
    const dates = marketDates(rows);
    const first = rows[0]?.date;
    const last = rows[rows.length - 1];
    const asOf = last?.date || null;
    const today = new Intl.DateTimeFormat('sv-SE', {timeZone: 'Asia/Shanghai'}).format(new Date());
    validate(trades, dates, first, asOf, today);
    const ordered = trades.slice().sort((a, b) => a.date.localeCompare(b.date));
    const stale = !asOf || ordered.some(t => t.date > asOf);
    const books = new Map();
    // All cash and allocated cost amounts are kept in integer fen.
    let profits = 0, cashDiv = 0, charges = 0;
    for (const t of ordered) {
      const book = books.get(t.code) || {qty: 0, cost: 0};
      const fee = Math.round(t.fee * 100);
      const amount = Math.round(t.price * t.qty * 100);
      charges += fee;
      if (t.side === 'div') {
        if (!books.has(t.code)) throw new Error(t.date + ' ' + t.code + ' 分红前缺少买入记录。');
        cashDiv += Math.round(t.price * 100);
        continue;
      }
      if (book.date !== t.date) {
        book.date = t.date;
        book.locked = 0;
      }
      if (t.side === 'buy') {
        if (!book.qty) book.firstDate = t.date;
        book.qty += t.qty;
        book.locked += t.qty;
        book.cost += amount + fee;
      } else {
        const available = book.qty - book.locked;
        if (t.qty > book.qty) throw new Error(t.date + ' ' + t.code + ' 卖出股数超过已有持仓。');
        if (t.qty > available) throw new Error(t.date + ' ' + t.code + ' 当日买入不可卖出（T+1），可卖 ' + available + ' 股。');
        const soldCost = t.qty === book.qty ? book.cost : Math.round(book.cost * (t.qty / book.qty));
        profits += amount - fee - soldCost;
        book.cost -= soldCost;
        book.qty -= t.qty;
      }
      books.set(t.code, book);
    }

    const positions = [];
    let valueFen = 0, openCost = 0;
    codes.forEach((code, i) => {
      const book = books.get(code);
      if (!book?.qty) return;
      const {qty, cost, firstDate} = book;
      const value = stale ? null : Math.round(last.close[i] * qty * 100);
      const days = !stale && dates.has(firstDate) ? rows.length - dates.get(firstDate) : null;
      positions.push({
        code, qty, avg: cost / (100 * qty), cost: cost / 100, firstDate, days,
        value: stale ? null : value / 100,
        pnl: stale ? null : (value - cost) / 100,
      });
      if (!stale) valueFen += value;
      openCost += cost;
    });
    const pending = stale && positions.length > 0;
    return {
      positions, asOf, realized: profits / 100, dividends: cashDiv / 100, fees: charges / 100,
      marketValue: pending ? null : valueFen / 100,
      unrealized: pending ? null : (valueFen - openCost) / 100,
      total: pending ? null : (profits + cashDiv + valueFen - openCost) / 100,
      benchmark: stale ? null : holdReturn(rows, dates.get(ordered[0]?.date)),
    };
  }

  const api = Object.freeze({compute, codes});
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.BankLedger = api;
})(globalThis);
