/* 本地账本只读取页面提供的行情，不联网或发送流水。 */
(function () {
  'use strict';
  const $ = id => document.getElementById(id);
  const key = 'heimaq.bank.journal.v1';
  const names = new Map(BankModel.banks);
  const labels = {buy: '买入', sell: '卖出', div: '实收分红'};
  const form = $('form'), dialog = $('editor'), fields = form.elements;
  const submit = form.querySelector('[type="submit"]');
  const money = new Intl.NumberFormat('zh-CN', {minimumFractionDigits: 2, maximumFractionDigits: 2});
  const yuan = v => v == null ? '—' : '¥' + money.format(v);
  const sign = v => v > 0 ? 'up' : v < 0 ? 'down' : '';
  const pct = v => v == null ? '—' : (v > 0 ? '+' : '') + (100 * v).toFixed(2) + '%';
  const today = () => new Intl.DateTimeFormat('sv-SE', {timeZone: 'Asia/Shanghai'}).format(new Date());
  const node = (tag, text, cls = '') => {
    const el = document.createElement(tag);
    el.className = cls;
    if (text != null) el.textContent = text;
    return el;
  };
  let rows = [], trades = [], version = null, editing = null, editVersion, timer;
  let readable = false;
  function error(message = '') {
    $('bookError').hidden = !message;
    $('bookError').textContent = message;
  }
  function toast(message) {
    clearTimeout(timer);
    $('toast').textContent = message;
    $('toast').hidden = false;
    timer = setTimeout(() => { $('toast').hidden = true; }, 3200);
  }
  function read() {
    try { return localStorage.getItem(key); }
    catch { throw Error('浏览器未允许本地存储，当前无法读取或保存账本。'); }
  }
  function decode(text) {
    let payload;
    try { payload = JSON.parse(text); }
    catch { throw Error('无法解析 JSON，请检查备份文件。'); }
    if (payload?.format !== key || !Array.isArray(payload.trades)) throw Error('请选择本页导出的银行波段备份。');
    BankLedger.compute(payload.trades, []);
    return payload.trades;
  }
  function encode(list) { return JSON.stringify({format: key, trades: list}); }
  function reload() {
    readable = false;
    trades = [];
    try {
      version = read();
      trades = version === null ? [] : decode(version);
      readable = true;
      error();
    } catch (e) { error(e.message + ' 已暂停写入，原数据未修改。'); }
    render();
  }
  async function save(next, base) {
    if (!readable) throw Error('本地数据无法读取，已暂停保存。');
    BankLedger.compute(next, rows);
    const write = () => {
      if (read() !== base) {
        reload();
        throw Error('另一窗口已更新账本，请关闭后重新核对，当前操作未保存。');
      }
      const text = encode(next);
      try { localStorage.setItem(key, text); }
      catch { throw Error('保存失败，请检查浏览器存储权限和可用空间。'); }
      version = text;
      trades = next;
      render();
    };
    if (navigator.locks?.request) await navigator.locks.request(key, write);
    else write();
  }
  function button(text, handler) {
    const el = node('button', text, 'link');
    el.type = 'button';
    el.addEventListener('click', handler);
    return el;
  }
  function actions(...buttons) {
    const box = node('div', '', 'tools');
    box.style.justifyContent = 'flex-end';
    box.append(...buttons);
    return box;
  }
  function table(target, columns, entries, empty) {
    const wrap = $(target);
    if (!entries.length) return wrap.replaceChildren(node('div', empty, 'empty'));
    const t = node('table');
    const head = t.createTHead().insertRow();
    columns.forEach(title => head.append(node('th', title)));
    const body = t.createTBody();
    for (const parts of entries) {
      const tr = body.insertRow();
      for (const part of parts) tr.insertCell().append(part);
    }
    wrap.replaceChildren(t);
  }
  function render() {
    $('count').textContent = readable ? trades.length : '—';
    $('download').disabled = !readable || !trades.length;
    $('upload').disabled = !readable;
    $('totals').replaceChildren();
    $('positions').replaceChildren();
    $('trades').replaceChildren();
    $('bookStamp').textContent = '';
    if (!readable) return;
    error();
    const list = trades.slice().sort((a,b) => a.date.localeCompare(b.date)).reverse();
    table('trades', ['日期','银行','类型','均价 / 红利','股数','税费','备注','操作'], list.map(t => {
      const note = node('span', t.note || '—');
      note.style.cssText = 'display:inline-block;white-space:normal;overflow-wrap:anywhere;max-width:18em';
      return [t.date, names.get(t.code), labels[t.side], t.side === 'div' ? yuan(t.price) : String(t.price),
        t.qty || '—', yuan(t.fee), note,
        actions(button('编辑', () => editor(t)), button('删除', () => remove(t)))];
    }), '暂无交易，点击「记一笔」录入第一笔成交。');
    let a;
    try { a = BankLedger.compute(trades, rows); }
    catch (e) { error(e.message + ' 请核对行情或编辑流水。'); return; }
    const metrics = node('div', '', 'metrics');
    for (const [label,v,highlight] of [
      ['总盈亏', a.total, true], ['持仓市值', a.marketValue], ['浮动盈亏', a.unrealized, true],
      ['已实现盈亏', a.realized, true], ['实收分红', a.dividends],
    ]) {
      const box = node('div');
      box.append(node('span', label), node('strong', yuan(v), highlight ? sign(v) : ''));
      metrics.append(box);
    }
    const meta = node('p', '累计税费 ' + yuan(a.fees) + '　·　同期持有六大行 ' + pct(a.benchmark), 'meta');
    if (a.benchmark != null) meta.append('（自 ' + list.at(-1).date + ' 收盘起）');
    else if (trades.length) meta.append('（行情未覆盖完整区间）');
    $('totals').append(metrics, meta);
    $('bookStamp').textContent = a.asOf ? '行情截至 ' + a.asOf + ' 收盘' : '等待收盘行情';
    if (a.marketValue == null) error('行情尚未覆盖最新流水，市值、浮动盈亏及总盈亏暂不估算。');
    table('positions', ['银行','持股数','成本价','持仓成本','持仓市值','浮动盈亏','开仓日','交易日数','操作'],
      a.positions.map(p => [
        names.get(p.code), p.qty, p.avg.toFixed(4), yuan(p.cost), yuan(p.value),
        node('span', yuan(p.pnl), sign(p.pnl)), p.firstDate, p.days ?? '—',
        actions(button('记卖出', () => open(p.code,'sell')), button('记分红', () => open(p.code,'div'))),
      ]), '暂无持仓。');
  }
  function preview() {
    const side = fields.side.value, dividend = side === 'div';
    $('qtyLabel').hidden = $('feeLabel').hidden = dividend;
    fields.qty.disabled = fields.fee.disabled = dividend;
    $('priceLabel').textContent = dividend ? '实收总额（元）' : '成交均价（元）';
    fields.price.placeholder = dividend ? '税后实收金额' : '实际成交均价';
    fields.price.step = fields.price.min = dividend ? '0.01' : '0.0001';
    $('amountLabel').textContent = {buy:'买入支出',sell:'卖出净额',div:'实收红利'}[side];
    const price = fields.price.valueAsNumber, qty = fields.qty.valueAsNumber;
    const amt = dividend ? price : price * qty + (side === 'buy' ? 1 : -1) * fields.fee.valueAsNumber;
    $('amount').textContent = Number.isFinite(amt) && price > 0 && (dividend || qty > 0) ? yuan(amt) : '—';
  }
  function editor(t) {
    if (!readable) return toast('本地账本无法读取，请检查存储权限或备份。');
    editVersion = version;
    editing = t.id || null;
    form.reset();
    $('editTitle').textContent = editing ? '编辑记录' : '记一笔';
    $('formError').textContent = '';
    fields.date.max = today();
    fields.date.value = t.date || fields.date.max;
    fields.code.value = names.has(t.code) ? t.code : BankModel.banks[0][0];
    fields.side.value = Object.hasOwn(labels,t.side) ? t.side : 'buy';
    fields.note.value = t.note || '';
    fields.qty.value = t.qty || '';
    fields.price.value = t.price || '';
    fields.fee.value = t.fee || 0;
    preview();
    dialog.showModal();
  }
  function open(code, side) { editor({code, side}); }
  for (const [code, name] of names) fields.code.add(new Option(name + ' · ' + code, code));
  $('newTrade').onclick = $('add').onclick = () => open();
  $('close').onclick = () => dialog.close();
  form.oninput = () => { $('formError').textContent = ''; preview(); };
  fields.side.onchange = preview;
  form.onsubmit = async event => {
    event.preventDefault();
    if (submit.disabled) return;
    submit.disabled = true;
    try {
      const dividend = fields.side.value === 'div';
      const t = {
        id: editing || crypto.randomUUID?.() || Date.now() + '-' + Math.random().toString(36).slice(2),
        code: fields.code.value, side: fields.side.value, date: fields.date.value,
        price: fields.price.valueAsNumber, qty: dividend ? 0 : fields.qty.valueAsNumber,
        fee: dividend ? 0 : fields.fee.valueAsNumber, note: fields.note.value.trim(),
      };
      const next = editing ? trades.map(item => item.id === editing ? t : item) : [...trades, t];
      await save(next, editVersion);
      dialog.close();
      location.hash = 'journal';
      toast('已保存至本机账本');
    } catch (e) { $('formError').textContent = e.message; }
    finally { submit.disabled = false; }
  };
  async function remove(t) {
    const base = version;
    if (!confirm('确认删除 ' + t.date + ' ' + names.get(t.code) + ' 的' + labels[t.side] + '记录？')) return;
    try { await save(trades.filter(x => x.id !== t.id), base); toast('记录已删除'); }
    catch (e) { error(e.message); }
  }
  $('download').onclick = () => {
    const url = URL.createObjectURL(new Blob([encode(trades)], {type: 'application/json'}));
    const link = document.createElement('a');
    link.href = url;
    link.download = '银行波段账本-' + today() + '.json';
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 30000);
  };
  $('upload').onclick = () => $('file').click();
  $('file').onchange = async () => {
    const file = $('file').files[0], base = version;
    $('file').value = '';
    if (!file) return;
    try {
      if (file.size > 8 * 1024 * 1024) throw Error('备份文件过大，请核对后再试。');
      const incoming = decode(await file.text());
      const known = new Map(trades.map(t => [t.id, t]));
      const same = (a,b) => ['date','code','side','qty','price','fee','note'].every(k => a[k] === b[k]);
      const fresh = incoming.filter(t => {
        const old = known.get(t.id);
        if (old && !same(t, old)) throw Error('同一编号的记录内容有冲突，已取消导入，未覆盖本机账本。');
        return !old;
      });
      if (!fresh.length) return toast('没有新记录，账本未更改。');
      const next = [...trades, ...fresh];
      BankLedger.compute(next, rows);
      const dates = fresh.map(t => t.date).sort();
      const summary = '导入预览（' + dates[0] + ' 至 ' + dates.at(-1) + '）\n新增 ' + fresh.length +
        ' 笔，跳过相同编号 ' + (incoming.length - fresh.length) + ' 笔。\n' +
        fresh.slice(0, 4).map(t => t.date + ' ' + names.get(t.code) + ' ' + labels[t.side] + ' ' +
          (t.qty ? t.qty + ' 股 × ' + t.price : yuan(t.price))).join('\n');
      if (!confirm(summary + '\n\n确认合并到本机账本？原有记录将保留。')) return;
      await save(next, base);
      toast('已导入 ' + fresh.length + ' 笔记录');
    } catch (e) { error(e.message); }
  };
  window.addEventListener('storage', e => {
    if (e.key !== key && e.key !== null) return;
    reload();
    if (dialog.open) $('formError').textContent = '其他窗口已修改账本，请关闭后核对再编辑。';
    else toast('已同步其他窗口的本地记录');
  });
  window.BankJournal = {update(data) { rows = data || []; render(); }, open, render};
  reload();
})();
