(() => {
  'use strict';
  const dayOK = day => /^\d{4}-\d{2}-\d{2}$/.test(day) && Number.isFinite(Date.parse(day)) && new Date(day).toISOString().slice(0,10)===day;
  const archived = c => Boolean(globalThis.M2Archive?.isArchived(c));
  const fmt = n => Number(n).toFixed(2);
  const nums = n => n.toLocaleString('zh-CN');
  function next(day,calendar) {
    for (let i=1;i<=30;i++){
      const when=new Date(Date.parse(day)+i*86400000), date=when.toISOString().slice(0,10);
      const off=calendar?.years?.[date.slice(0,4)]?.closures;
      if (!off) return '';
      if (![0,6].includes(when.getUTCDay()) && !off.some(([x,y])=>x<=date&&date<=y)) return date;
    }
    return '';
  }
  function validity(s,expected,cal,now=Date.now()){
    if (!dayOK(s.date)||!dayOK(s.next)||next(s.date,cal)!==s.next||!expected) return '日历待核 · 不展示挂单参数';
    if (s.date!==expected||now>=Date.parse(s.next+'T15:00:00+08:00')) return '已过期或等待更新 · 仅供回看';
    if (!s.complete||s.rsDate!==s.date||!s.breadth) return '范围受限 · 无可用挂单';
    if (!['顺风','分化'].includes(s.regime)) return '暂停开仓';
    return '';
  }
  function sizing(p,budget,cap,slip){
    if(![budget,cap,slip].every(x=>Number.isFinite(x)&&x>0))return null;
    const risk=p.limit-p.stop+slip;
    const n=Math.floor(Math.min(budget/risk,cap/p.limit,p.avgAmount*.002/p.limit)+1e-9);
    return p.code.startsWith('688') ? (n>=200?n:0) : 100*Math.floor(n/100);
  }
  if(typeof module!=='undefined')module.exports={next,validity,sizing};
  if(typeof document==='undefined')return;
  const host=document.getElementById('m2-plan');
  if (!host)return;
  function put(parent,tag,text,cls){
    const el=document.createElement(tag); if(cls)el.className=cls;
    if(text!=null)el.textContent=text; parent.append(el);return el;
  }
  function link(p,url,label){const a=put(p,'a',label);a.href=url;return a}
  function disclosure(title){
    const d=put(host,'details');put(d,'summary',title);return d;
  }
  function table(p,heads,rows){
    const scroll=put(p,'div',null,'scroll');scroll.tabIndex=0;
    const t=put(scroll,'table'),head=put(put(t,'thead'),'tr'),body=put(t,'tbody');
    for(const h of heads)put(head,'th',h);
    for(const row of rows){
      const tr=put(body,'tr');for(const cell of row)put(tr,'td',cell);
    }
  }
  function ticket(plan,r,date) {
    const box=put(host,'article',null,'ticket');
    put(box,'h3',r.name+' '+plan.code+' · '+plan.type+' · 仅 '+date+' 有效');
    put(box,'strong','向上触及 '+fmt(plan.trigger)+' 元　买入限价 '+fmt(plan.limit)+' 元　失效参考 '+fmt(plan.stop)+' 元');
    for (const v of [plan.evidence,plan.invalid,plan.exit])put(box,'p',v);
    put(box,'p','仅在能限制最高成交价、撤销失效单并安排后续退出时使用。无法自动判断的前置条件未核实就不挂单。当天新买普通 A 股不能当日卖出，跳空可能超出计划损失。','stale');
    put(box,'b','本机试算 · 金额仅在此页使用');
    const inputs=put(box,'div',null,'inputs');
    const fields=['允许亏损额（元）','剩余可投入上限（元）','每股费用和滑点预留（元）'].map(t=>{
      const i=put(put(inputs,'label',t,'muted'),'input');i.type='number';i.step='0.01';i.min='0.01';i.autocomplete='off';i.placeholder='待填';return i;
    });
    let result=put(box,'output','请先核实单股、行业、总仓位及可用资金，取剩余额度最小值。缺一项就不挂单。');
    inputs.addEventListener('input',()=>{
      const n=sizing(plan,...fields.map(e=>e.valueAsNumber));
      result.textContent=n==null?'请核准风险预算及费用预留。':!n?'不足最低交易单位，放弃。':'测算上限 '+nums(n)+' 股，按最高限价约 '+fmt(n*plan.limit)+' 元。非成交保证。';
    });
  }
  // The formal list is published only for completed screens. A partial run has no such file.
  function syncFormal(s){
    const dst=document.getElementById('dailyCandidateContent');
    if(!dst||s.date!==latest||dst.dataset.date===s.date)return;
    if(dst.dataset.date&&dst.dataset.date!==s.date){
      dst.replaceChildren();put(dst,'p','收盘日已切换，请刷新页面获取新一期正式初筛记录。','daily-meta');
      return;
    }
    if(!s.complete){
      dst.replaceChildren();put(dst,'p',s.date+' 仅完成限定范围复核，未发布完整初筛名单。请查看上方趋势样本和量价明细。','daily-warning');
      return;
    }
    dst.dataset.date=s.date;
    const loader=document.createElement('script');
    loader.src='/m2-daily-candidates.js';
    loader.onerror=()=>{dst.textContent='正式初筛读取失败，请刷新重试。'};
    document.body.append(loader);
  }
  let selected='',status='',latest='',current=null,calendar,dates=[],serial=0;
  const read=async url=>{const r=await fetch(url,{cache:'no-store'});if(!r.ok)throw Error('missing');return r.json()};
  function state(s){
    return validity(s,globalThis.MarketWeather?.expectedCloseDate()||'',calendar);
  }
  // Compare only like-for-like closes. The original ticket panel remains authoritative.
  let ledger=null, mode='original';
  const indicators=[['trend','趋势股'],['near','近前高'],['pullback','回踩'],['breakout','放量突破'],['plans','预案']];
  const nearCodes=e=>e.wide.stocks.filter(x=>x.tag==='接近前高').map(x=>x.code);
  function matchDay(s) {
    const e=ledger?.days.find(x=>x.wide.date===s.date);
    if(!e || e.wide.next!==s.next || e.wide.regime!==s.regime || e.wide.sample!==s.sample ||
      !e.wide.complete || e.wide.rsDate!==s.date || e.wideCounts.trend!==e.wide.stocks.length ||
      e.original.trend!==s.stocks.length || e.original.plans!==s.plans.length) return null;
    return e;
  }
  function historyPanel(parent,days) {
    const section=put(parent,'details',null,'trial-history');
    put(section,'summary','每日记录与后续表现 · 已收录 '+days.length+' 天');
    if(!days.length){
      put(section,'p','从 2026-12-23 收盘开始，按交易所开市日计数。补算不参与累计。','muted');return;
    }
    const pair=(e,k)=>e.original[k]+' / '+e.wideCounts[k];
    put(section,'p','各列依次为原版 / 宽松版。日期可在页面上方切换。','muted');
    table(section,['收盘日',...indicators.map(x=>x[1])],[...days].reverse().map(e=>[e.wide.date,...indicators.map(([k])=>pair(e,k))]));
    const signals=[];
    for(const e of [...days].reverse()){
      const names=new Map(e.wide.stocks.map(x=>[x.code,x.name]));
      for(const [rule,codes] of [['原版',e.originalPlans],['宽松版模拟',e.wide.plans.map(p=>p.code)]]){
        for(const c of codes){
          if(archived(c))continue;
          const next=e.outcomes['1']?.values[c],later=e.outcomes['5']?.values[c];
          signals.push([e.wide.date,rule,names.get(c),next?fmt(next.low)+'–'+fmt(next.high):'待核',
            later?fmt(later.change)+'%':'待核',later?fmt(later.low)+'%':'待核']);
        }
      }
    }
    if(signals.length){
      put(section,'h3','预案标的后续走势');
      table(section,['收盘日','版本','股票','次日区间','五日涨跌','最低偏离'],signals);
      put(section,'p','区间和涨跌仅供比较，不假定已成交。测算方法同下。','muted');
    }
    put(section,'h3','临近前高后，走势如何？');
    const aggregate=(name,get)=>{
      let count=0,complete=0,over=0,volume=0;
      const returns=[],lows=[];
      for(const e of days) for(const c of get(e)){
        count++;
        const r=e.outcomes['1']?.values[c],f=e.outcomes['5']?.values[c];
        if(r){complete++;over+=Number(r.above);volume+=Number(r.confirmed)}
        if(f){returns.push(f.change);lows.push(f.low)}
      }
      const avg=x=>x.length?fmt(x.reduce((a,b)=>a+b,0)/x.length)+'%':'—';
      return [name,count,complete,complete?over:'—',complete?volume:'—',returns.length,avg(returns),avg(lows)];
    };
    table(section,['临近组','出现次数','次日已核','收过前高','放量收过','五日已核','五日均涨跌','平均最低偏离'],[
      aggregate('原版',e=>e.originalNear),aggregate('宽松版',nearCodes),
      aggregate('仅宽松版',e=>nearCodes(e).filter(c=>!e.originalNear.includes(c)))]);
    put(section,'p','按股票逐日计次，可重复。前高固定为筛选日之前的 20 日最高价，放量为次日成交量达到此前 50 日均量的 1.3 倍。五日涨跌与最低偏离以次日开盘价为起点，取第 5 日收盘价和这五天最低价。待收盘或行情不足的样本不纳入已核统计。仅描述走势，未计费用，不代表成交收益。','muted');
  }
  function orderRange(parent,e,s){
    if(!e.number)return;
    const plans=[...s.plans.map(p=>['原版',p]),...e.wide.plans.map(p=>['宽松版模拟',p])];
    for(const [label,p] of plans) {
      if(archived(p.code))continue;
      const r=e.outcomes['1']?.values[p.code];
      const result=!r?'待核实':r.high<p.trigger?'未触及触发价':r.low>p.limit?'全天高于限价':'日内区间与触发至限价区间重叠，不能确认成交';
      put(parent,'p',label+' · '+p.code+' · '+s.next+' '+result,'muted');
    }
  }
  function comparison(s,e){
    if(!ledger){
      if(s.date>='2026-12-22')put(host,'p','对照数据未加载，当前仅展示原版。','muted');
      return;
    }
    if(s.date<'2026-12-22')return;
    const days=ledger.days.filter(x=>x.number>0);
    const area=put(host,'section',null,'parallel');
    area.id='m2-compare';
    const title=put(area,'div',null,'line trial-title');
    put(title,'h3','原版与宽松版对照');
    put(title,'span','已收录 '+days.length+' / 20 个交易日','trial-count');
    const progress=put(area,'div',null,'trial-track');
    progress.setAttribute('aria-hidden','true');
    for(let i=1;i<=20;i++) put(progress,'i',null,days.some(x=>x.number===i)?'done':i<(days.at(-1)?.number||0)?'gap':'');
    if(!e){
      put(area,'p',days.at(-1)?.number===20?'20 个交易日的筛选已结束。后续表现按收盘数据补齐。':'所选收盘日没有双版记录，不沿用其他日期的预案。','muted');
      historyPanel(area,days);return;
    }
    put(area,'p',e.number?'第 '+e.number+' 个交易日 · '+s.date+' 收盘，宽松版仅模拟，预案不叠加。':'12 月 22 日补算，不计入 20 天。正式对照从 12 月 23 日收盘开始。','muted');
    const grid=put(area,'div',null,'compare-grid');
    put(grid,'span','版本');
    for (const [,label] of indicators)put(grid,'span',label);
    for(const [name,record,cls] of [['原版',e.original,'base'],['宽松版',e.wideCounts,'wide']]){
      put(grid,'strong',name,cls);
      for(const [id] of indicators)put(grid,'b',record[id],cls);
    }
    const old=new Map(s.stocks.map(x=>[x.code,x.tag]));
    const delta=e.wide.stocks.filter(x=>x.tag!==old.get(x.code)&&!archived(x.code));
    const report=put(area,'div',null,'trial-text');
    put(report,'strong','宽松版 · '+(e.number?'模拟结论':'补算结论'));
    put(report,'p',e.wide.summary);
    if(e.number&&!state(e.wide)&&s.date===latest){
      for(const p of e.wide.plans){
        if(archived(p.code))continue;
        const r=e.wide.stocks.find(x=>x.code===p.code);
        put(report,'strong','仅模拟 · '+r.name+' '+p.code+' · '+p.type+' · '+s.next);
        put(report,'p','触发 '+fmt(p.trigger)+' 元，限价 '+fmt(p.limit)+' 元，失效参考 '+fmt(p.stop)+' 元。');
        for(const txt of [p.evidence,p.invalid,p.exit])put(report,'p',txt);
      }
    }
    orderRange(area,e,s);
    for(const tag of ['突破待核','回踩待核','接近前高','量能不足','观察']){
      const names=delta.filter(x=>x.tag===tag).map(x=>x.name);
      if(!names.length)continue;
      const strip=put(area,'div',null,'diff-strip');
      put(strip,'span',tag==='观察'?'新增普通观察':'新增'+tag);put(strip,'div',names.join('、'));
    }
    const info=put(area,'details');
    put(info,'summary','筛选条件与逐股差异（'+delta.length+'）');
    put(info,'p','原版 → 宽松版　此前五日波幅上限 5% → 6%，距 50 日线上限 15% → 18%，距前高上限 3% → 4%。两版沿用同一市场环境、量能、追价和退出要求。','muted');
    if(delta.length)table(info,['股票','原版','宽松版','收盘','前五日波幅','距前高','量倍数','RS 分位'],delta.map(x=>[x.name,old.get(x.code)||'未入围',x.tag,fmt(x.close),fmt(x.range5)+'%',fmt((x.close/x.high20-1)*100)+'%',x.ratio,x.rs]));
    put(info,'p','距前高以表中收盘及前高计算，负值表示尚未突破。各组数量保留完整样本，已归档个股在明细中隐藏。','muted');
    historyPanel(area,days);
    const tabs=put(area,'div',null,'trial-tabs');
    for(const [k,label] of [['original','原版复核'],['wide','宽松版复核']]){
      const btn=put(tabs,'button',label);btn.type='button';btn.dataset.view=k;
      btn.setAttribute('aria-pressed',String(mode===k));
      btn.onclick=()=>{
        if(mode===k)return;
        const y=btn.getBoundingClientRect().top;
        mode=k;display(s);
        const nextBtn=host.querySelector('[data-view="'+k+'"]');
        nextBtn.focus({preventScroll:true});
        window.scrollBy({top:nextBtn.getBoundingClientRect().top-y,behavior:'instant'});
      };
    }
  }
  function display(s){
    const entry=matchDay(s);
    if(!entry)mode='original';
    const flag=status=state(s);
    const formal=new Map(s.stocks.filter(r=>!archived(r.code)).map(r=>[r.code,r]));
    const plans=flag?[]:s.plans.filter(p=>formal.has(p.code));
    const past=s.date!==latest||flag.includes('过期')||flag.includes('日历');
    host.replaceChildren();
    const h=put(host,'div',null,'line issue');
    put(h,'h2','次日预案');
    const ctl=put(h,'div',null,'line');
    if(!document.querySelector('.plan-page'))link(ctl,'/m2-plan','独立查看 ↗').className='muted';
    const sel=put(ctl,'select');sel.setAttribute('aria-label','复盘日期');
    dates.forEach(day=>{const o=put(sel,'option',day+' 收盘');o.value=day;o.selected=day===s.date});
    sel.onchange=()=>{selected=sel.value===latest?'':sel.value;host.replaceChildren();put(host,'p','正在核验所选交易日…');load()};
    const hero=put(host,'div',null,'cover'),left=put(hero,'div');
    put(left,'span',(entry?'原版　/　':'')+s.next+'　/　'+s.regime+'　/　'+(flag||'已核对收盘资料'),'pill');
    put(left,'strong',past?'旧预案已停用':plans.length?'有条件预案 · '+formal.get(plans[0].code).name:(!s.complete&&s.regime!=='防守'?'数据待核，暂不挂单':'不挂新买单'),'big'+(plans.length?' good':''));
    put(left,'div',s.summary);
    if(!plans.length && s.plans.length&&!flag)put(left,'small','对应标的已在本机归档。');
    const stats=put(hero,'div',null,'bands');
    for(const [v,k] of [[s.sample,'初筛样本'],[s.stocks.length,'趋势及强度'],[past?'—':plans.length,'可用预案']]){
      const a=put(stats,'div');put(a,'small',k);put(a,'b',nums(v));
    }
    put(stats,'div',s.source+' · '+s.date+' 收盘','muted');
    plans.forEach(p=>ticket(p,formal.get(p.code),s.next));
    comparison(s,entry);
    const review=mode==='wide'?entry.wide:s;
    const visible=review.stocks.filter(r=>!archived(r.code));
    const by=new Map(visible.map(r=>[r.code,r]));
    const pair=put(host,'div',null,'pair'),a=put(pair,'div',null,'pane'),b=put(pair,'div',null,'pane');
    put(a,'h3',(entry?(mode==='wide'?'宽松版 · ':'原版 · '):'')+'重点股复核');
    let n=0;
    for(const f of review.focus){
      const r=by.get(f.code);if(!r)continue;n++;
      const div=put(a,'div',null,'stock'),row=put(div,'div',null,'line');
      put(row,'strong',r.name);put(row,'code',r.code);put(row,'span',fmt(r.close)+' 元 · '+r.ratio.toFixed(3)+' 倍量','price');
      put(div,'p',f.why);
    }
    if(!n)put(a,'p','当前没有可展示的重点股，已归档股票不重复列出。');
    put(b,'h3','逐步筛选 · 剩余数量');
    for(const [name,count] of review.gates){
      const row=put(b,'div',null,'barrow');put(row,'span',name);
      put(put(row,'i'),'em').style.width=100*count/s.sample+'%';put(row,'b',count);
    }
    put(b,'p','沪深 '+nums(s.market.n)+' 只　上涨 '+nums(s.market.up)+'　下跌 '+nums(s.market.down)+'　中位数 '+s.market.median+'%');
    put(b,'p',s.breadth?'站上 20 日线 '+s.breadth[0]+'%　站上 50 日线 '+s.breadth[1]+'%':'本次未取得同日已核验的 MA20 / MA50 宽度。');
    const details=disclosure('分析过程与市场依据');
    const notes=put(details,'ol');review.checks.forEach(x=>put(notes,'li',x));
    table(details,['指数','收盘','涨跌','50 日线','200 日线'],s.indices.map(i=>[i.name,fmt(i.close),i.change+'%',fmt(i.ma50),fmt(i.ma200)]));
    put(details,'p','趋势要求收盘价 > MA50 > MA150 > MA200。MA200 在 20、10、5 日前和当日逐级抬高，20 日升幅至少 0.20%。股价较 250 日低点上升至少 25%，不低于年内高点的 75%。近 20 日涨幅 0–30%，距 MA50 不超过 '+(mode==='wide'?18:15)+'%，MA50 方向向上。','muted');
    put(details,'p','相对强度采用约 60、120、180、250 日收益的加权排名，权重依次为 40%、20%、20%、20%。要求分位至少 70 且近 30 日相对沪深 300 不走弱。排名截至 '+(s.rsDate||'待核')+'。','muted');
    put(details,'p','收盘高于前 20 日高点且成交量至少为此前 50 日均量的 1.3 倍，列为突破待核。回踩线索检查前次放量越过高点、缩量靠近原位置且收盘回升。两者都需另外确认形态和公告。前高不能直接用作条件单触发价。','muted');
    if(!past&&review.locked.length)for(const z of review.locked)if(by.has(z.code))put(details,'p','预先记录的观察位 · '+by.get(z.code).name+' '+fmt(z.pivot)+' 元，'+z.reason+'。仅供收盘后复核。');
    const pool=disclosure('查看趋势样本和量价明细（'+visible.length+'）');
    put(pool,'p','归档股已隐藏。统计保留原样本，前高取此前 20 个交易日，量倍数不含当日基数。以下均为研究线索。','muted');
    table(pool,['股票','代码','复核项','收盘','前高','量倍数','RS 分位','相对强度变化','MA50','MA150','MA200','前 5 日区间','前 3 日量比'],visible.map(r=>[r.name,r.code,r.tag,fmt(r.close),fmt(r.high20),r.ratio,r.rs,r.rel+'%',fmt(r.ma50),fmt(r.ma150),fmt(r.ma200),r.range5+'%',r.quiet]));
    const line=put(host,'div',review.rules+'　数据来源　','source');
    for(const [u,t] of [['https://www.iwencai.com/unifiedwap/chat','同花顺问财'],['https://finance.sina.com.cn/stock/','新浪财经'],['https://beta.dapanyuntu.com/','大盘云图'],['/radar#market-breadth','市场宽度']]){link(line,u,t);line.append('　')}
    line.append('仅供复盘，不连接券商。');
  }
  async function load(quiet=false){
    const id=++serial;
    try{
      const [ds,cal,tr]=await Promise.all([read('/m2-reviews/dates.json'),read('/market-trading-calendar.json'),
        read('/m2-reviews/parallel.json').catch(()=>null)]);
      if (!ds.length||!ds.every(dayOK))throw Error();
      const date=selected||ds[0],v=await read('/m2-reviews/'+date+'.json');
      if (id!==serial) return;
      if (v.date!==date||v.gates.at(-1)[1]!==v.stocks.length||!Array.isArray(v.plans))throw Error();
      calendar=cal;globalThis.MarketWeather.setCalendar(cal);
      dates=ds;latest=ds[0];
      const paired=tr?.schema===1&&tr.limit===20&&Array.isArray(tr.days)&&tr.days.every(e=>e?.wide?.date&&dayOK(e.wide.date)&&e.original&&e.wideCounts&&Array.isArray(e.wide.stocks)&&Array.isArray(e.wide.plans)&&e.outcomes)?tr:null;
      if(quiet&&JSON.stringify(ledger)===JSON.stringify(paired)&&JSON.stringify(v)===JSON.stringify(current)&&status===state(v))return;
      const first=!current;ledger=paired;current=v;
      try{display(v)}catch(error){if(!ledger)throw error;ledger=null;mode='original';display(v)}
      syncFormal(v);
      if(first&&location.hash==='#m2-compare')document.getElementById('m2-compare')?.scrollIntoView();
    }catch(_){if(id!==serial)return;current=null;host.replaceChildren();const d=document.getElementById('dailyCandidateContent');if(d&&!d.dataset.date)d.textContent='最新复核状态待确认。';put(host,'strong','预案或交易日历暂时无法核实，请勿使用旧参数。','stale');put(host,'button','重新加载').onclick=()=>load()}
  }
  globalThis.M2Archive?.subscribe(()=>{if(current)display(current)});
  setInterval(()=>{if(current&&status!==state(current))display(current)},15000);
  setInterval(()=>{if(!document.hidden)load(true)},300000);
  document.addEventListener('visibilitychange',()=>{if(!document.hidden){if(current&&status!==state(current))display(current);load(true)}});
  load();
})();
