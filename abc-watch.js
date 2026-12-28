/* Agricultural Bank: all position data stays in this browser. */
(function () {
  'use strict';
  const $=id=>document.getElementById(id);
  const journal='heimaq.bank.journal.v1', key='heimaq.bank.abc.v1';
  const dialog=$('abcDialog'), form=$('abcForm'), f=form.elements;
  const fmt=v=>Number.isFinite(v)?v.toFixed(2):'—';
  const md=d=>d?d.slice(5).replace('-','/'):'待确认';
  const clock=()=>{
    const now=new Date(Date.now()+8*3600000);
    return {date:now.toISOString().slice(0,10),hour:now.getUTCHours()};
  };
  const current=asOf=>{
    const {date,hour}=clock();
    return asOf===AbcPlan.expected(date,hour);
  };
  const nextOpen=d=>{
    let ms=Date.parse(d+'T00:00:00Z');
    for(let i=0;i<20;i++) {
      ms+=86400000;
      const date=new Date(ms).toISOString().slice(0,10);
      if (AbcPlan.isSession(date)) return date;
    }
    return null;
  };
  let context=null, original;
  function fromBook(rows) {
    const raw=localStorage.getItem(journal);
    if (!raw) return null;
    const {format,trades}=JSON.parse(raw);
    if (format!==journal) throw Error('账本格式异常');
    const pos=BankLedger.compute(trades,rows).positions.find(p=>p.code==='601288');
    if (!pos) return null;
    const bought=trades.filter(t=>t.code==='601288'&&t.side==='buy'&&t.date>=pos.firstDate)
      .reduce((n,t)=>n+t.qty,0);
    return {qty:pos.qty,cost:pos.avg,buyDate:pos.firstDate,halfDone:2*pos.qty<=bought,older:0};
  }
  function read() {
    const s=JSON.parse(localStorage.getItem(key)||'null');
    if(s && !['ledger','manual','flat'].includes(s.mode)) throw Error('请核对本机设置');
    return s;
  }
  function validate(p,today) {
    if (![p.qty,p.older].every(n=>Number.isSafeInteger(n)&&n>=0&&n%100===0&&n<=1e9)||
        p.qty===0 || !Number.isFinite(p.cost)||p.cost<.01||p.cost>1e5)
      throw Error('请核对本批买入价格和股数，旧仓已卖出请填 0。');
    if (!p.buyDate && !p.since) throw Error('请填写核对起始日期。');
    return AbcPlan.evaluate({rows:context.raw.rows,position:p,today});
  }
  function output(head,reason,note,stats,tone='normal') {
    $('abcCard').dataset.tone=tone;
    $('abcAction').textContent=head;
    $('abcReason').textContent=reason;
    $('abcNote').textContent=note;
    const blocks=stats.map(([name,value,info])=>{
      const item=document.createElement('div');
      for(const [tag,text] of [['span',name],['strong',value],['small',info]]) {
        const node=document.createElement(tag);node.textContent=text;item.append(node);
      }
      return item;
    });
    $('abcStats').replaceChildren(...blocks);
  }
  function render() {
    if(!context)return;
    const {raw,d,last,verified}=context, {date:today,hour}=clock();
    const valid=verified&&current(raw.asOf);
    const abc=d.stocks[1];
    const reason=['六大行指数尚未站上 20 日线。','六大行的 20 日线还没转向上行。','六大行近 20 日表现落后或持平沪深300。','六大行未出现从 5 日线下方收回的信号。'];
    const why=!d.ready?'可用的历史交易日不足。':d.bounce?'六大行满足四项条件。':reason[d.checks.indexOf(false)];
    const quote=['农行收盘',fmt(abc.val),md(d.date)+' · 元'];
    const base=[quote,['农行 MA5',fmt(abc.ma5),'5 日均价'],['农行 MA20',fmt(abc.ma20),'20 日均价']];
    $('abcDate').textContent=last?'· 持仓与信号':'· 历史回看';
    $('abcEdit').hidden=!last;
    if(!last) return output('回看 · '+d.state,why,'仅复盘 '+d.date+' 当时的组合信号，未套用当前持仓。',base,'wait');
    try {
      const s=read();
      const p=s?.mode==='flat'?null:s?.mode==='manual'?s:fromBook(raw.rows);
      $('abcEditLabel').textContent=p?'更新持仓':'设置持仓';
      if(!p) {
        if(!valid)return output('等待核对收盘行情','暂不判断新信号。','行情截至 '+d.date+'，请以最新核对结果为准。',base,'wait');
        const signal=d.bounce && nextOpen(d.date);
        const expired=signal && (today>signal || (today===signal && (hour>9 || (hour===9 && new Date().getUTCMinutes()>=30))));
        const text=!signal?'暂不开仓':expired?'开盘观察窗口已过':'下个开盘观察';
        const desc=!signal?why:expired?'上次信号仅对应 '+md(signal)+' 开盘，等待下次收盘。':'六大行组合收复 5 日线，'+md(signal)+' 开盘再核对仓位和风险。';
        return output(text,desc,s?.mode==='flat'?'已标记空仓，等待下一轮组合信号。':'未设置农行持仓。设置后可查看减仓价、清仓价和第 5 个交易日。',base,signal&&!expired?'normal':'wait');
      }
      const a=validate(p,today), old=p.older||0;
      const stale=!valid;
      const tag=s?.mode==='manual'?'本机持仓':'本机账本';
      const halfSize=Math.min(p.qty,Math.ceil(p.qty/200)*100);
      const stats=[quote,['减仓价 · −3%',fmt(a.halfPrice),p.halfDone?'已减仓':'减 '+halfSize+' 股'],['清仓价 · −5%',fmt(a.exitPrice),'本批剩余全部']];
      const due=a.dueDate===today && hour<15;
      const count=a.dayNumber?'第 '+a.dayNumber+' 个交易日':'买入日待补';
      const done=Boolean(a.dueDate&&a.dueDate<=today);
      const tail=a.dueDate?md(a.dueDate)+' 收盘到期':'补买入日后计算到期日';
      const info=[tag+' '+(old+p.qty)+' 股', (p.buyDate?md(p.buyDate)+' 买入':'本批')+' '+p.qty+' 股 × '+p.cost.toFixed(4)+' 元',count,tail];
      if(AbcPlan.isSession(today)&&today>d.date&&hour<16)info.push('仅跟踪已收盘行情，盘中请看券商');
      if(old) info.splice(1,0,'已到期旧仓 '+old+' 股');
      if(stale)info.push('行情待核对，暂停价格判断');
      if(a.missingLow)info.push('部分日内低价缺失，需核对券商成交');
      const note=info.join('　·　');
      const caution='成交后请更新持仓，页面不会自动下单。';
      if(done) {
        const desc=old?'旧仓 '+old+' 股已到期，本批 '+p.qty+' 股于 '+md(a.dueDate)+' 满 5 个交易日。':'本批于 '+md(a.dueDate)+' 满 5 个交易日。';
        return output(due?'今日收盘退出 · '+(p.qty+old)+' 股':'持有期已满 · 核对退出',desc+'若仍持有，按规则退出剩余仓位。'+caution,note,stats,'exit');
      }
      if(stale) return output(old?'旧仓已到期 · 行情待更新':'行情待更新 · 不加仓',
        (old?'旧仓 '+old+' 股已满 5 个交易日。':'')+'当前仅有 '+raw.asOf+' 的行情，暂停判断新的触价信号。',note,stats,'wait');
      if(a.action==='exit'||a.action==='half') {
        const action=a.action==='exit'?'清仓':'减仓';
        return output(action+'信号 · 核对成交',md(a.hitDate)+' 已触及本批'+action+'价，应核对 '+a.sellQty+' 股。'+(old?'另有已到期旧仓 '+old+' 股。':'')+caution,note,stats,'exit');
      }
      const tomorrow=nextOpen(d.date);
      const imminent=a.dueDate&&tomorrow===a.dueDate;
      const plan=a.dueDate?md(a.dueDate)+' 收盘退出本批 '+p.qty+' 股，若先触及止损则提前处理。':'尚缺买入日期，仅从 '+md(p.since)+' 起复核止损。';
      const whyWait=a.missingLow?'部分交易日需手动复核最低价。':a.action==='unknown'?'持仓期间不加仓。':why;
      if(old) return output('旧仓到期 · 不加仓','旧仓 '+old+' 股按五日规则应退出。'+plan,note,stats,'alert');
      if(imminent)return output('下个交易日到期 · 不加仓',plan,note,stats,'alert');
      return output(a.action==='unknown'?'不加仓 · 补买入日':a.missingLow?'不加仓 · 核对止损':'持有 · 不加仓',plan+whyWait,note,stats,a.missingLow?'alert':'normal');
    } catch(e) {
      $('abcEditLabel').textContent='核对设置';
      output('持仓待核对','本机记录或交易日历暂不可用，已暂停个性化判断。','请检查持仓设置、账本或浏览器存储权限。',base,'alert');
    }
  }
  function syncForm() {
    const manual=f.mode.value==='manual';
    form.querySelectorAll('[data-manual]').forEach(el=>{
      el.hidden=!manual||(el.id==='abcSince'&&!!f.buyDate.value);
      el.querySelector('input').disabled=el.hidden;
    });
    $('abcHint').textContent=manual?'本批和旧仓分开填写，避免重复。旧仓卖出后将旧仓股数改为 0。未填买入日时只核对价格。':f.mode.value==='ledger'?'跟随本机账本，按本轮首次买入日与均价估算。':'停止本轮跟踪，不会删除交易账本或提交委托。';
  }
  $('abcEdit').onclick=()=>{
    const {date}=clock();
    let s=null,book=null;
    try{original=localStorage.getItem(key);s=read();book=fromBook(context.raw.rows);}catch{}
    form.reset();
    f.mode.value=s?.mode||(book?'ledger':'manual');
    const p=s?.mode==='manual'?s:book;
    f.qty.value=p?.qty||'';f.cost.value=p?.cost?+p.cost.toFixed(4):'';
    f.older.value=p?.older||0;
    f.buyDate.value=p?.buyDate||'';f.buyDate.max=date;
    f.since.value=p?.since||date;f.since.max=date;
    f.halfDone.checked=!!p?.halfDone;
    $('abcError').textContent='';
    syncForm();dialog.showModal();
  };
  f.mode.onchange=f.buyDate.oninput=syncForm;
  $('abcCancel').onclick=()=>dialog.close();
  form.onsubmit=e=>{
    e.preventDefault();
    try{
      const s={mode:f.mode.value};
      if(s.mode==='manual') {
        Object.assign(s,{qty:Number(f.qty.value),cost:Number(f.cost.value),older:Number(f.older.value),
          buyDate:f.buyDate.value,since:f.buyDate.value||f.since.value,halfDone:f.halfDone.checked});
        validate(s,clock().date);
      } else if(s.mode==='ledger')fromBook(context.raw.rows);
      if(localStorage.getItem(key)!==original)throw Error('另一窗口已修改记录，请关闭后重试。');
      localStorage.setItem(key,JSON.stringify(s));
      dialog.close();render();
    }catch(e){$('abcError').textContent=e.message||'无法保存设置，请核对浏览器存储权限。';}
  };
  window.addEventListener('storage',e=>{if(!e.key||[journal,key].includes(e.key))render()});
  window.AbcWatch={current,show(raw,d,last,verified){context={raw,d,last,verified};render();}};
})();

