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
  function display(s){
    const flag=status=state(s);
    const visible=s.stocks.filter(r=>!archived(r.code));
    const by=new Map(visible.map(r=>[r.code,r]));
    const plans=flag?[]:s.plans.filter(p=>by.has(p.code));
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
    put(left,'span',s.next+'　/　'+s.regime+'　/　'+(flag||'已核对收盘资料'),'pill');
    put(left,'strong',past?'旧预案已停用':plans.length?'有条件预案 · '+by.get(plans[0].code).name:(!s.complete&&s.regime!=='防守'?'数据待核，暂不挂单':'不挂新买单'),'big'+(plans.length?' good':''));
    put(left,'div',s.summary);
    if(!plans.length && s.plans.length&&!flag)put(left,'small','对应标的已在本机归档。');
    const stats=put(hero,'div',null,'bands');
    for(const [v,k] of [[s.sample,'初筛样本'],[s.stocks.length,'趋势及强度'],[past?'—':plans.length,'可用预案']]){
      const a=put(stats,'div');put(a,'small',k);put(a,'b',nums(v));
    }
    put(stats,'div',s.source+' · '+s.date+' 收盘','muted');
    plans.forEach(p=>ticket(p,by.get(p.code),s.next));
    const pair=put(host,'div',null,'pair'),a=put(pair,'div',null,'pane'),b=put(pair,'div',null,'pane');
    put(a,'h3','重点股复核');
    let n=0;
    for(const f of s.focus){
      const r=by.get(f.code);if(!r)continue;n++;
      const div=put(a,'div',null,'stock'),row=put(div,'div',null,'line');
      put(row,'strong',r.name);put(row,'code',r.code);put(row,'span',fmt(r.close)+' 元 · '+r.ratio.toFixed(3)+' 倍量','price');
      put(div,'p',f.why);
    }
    if(!n)put(a,'p','当前没有可展示的重点股，已归档股票不重复列出。');
    put(b,'h3','逐步筛选 · 剩余数量');
    for(const [name,count] of s.gates){
      const row=put(b,'div',null,'barrow');put(row,'span',name);
      put(put(row,'i'),'em').style.width=100*count/s.sample+'%';put(row,'b',count);
    }
    put(b,'p','沪深 '+nums(s.market.n)+' 只　上涨 '+nums(s.market.up)+'　下跌 '+nums(s.market.down)+'　中位数 '+s.market.median+'%');
    put(b,'p',s.breadth?'站上 20 日线 '+s.breadth[0]+'%　站上 50 日线 '+s.breadth[1]+'%':'本次未取得同日已核验的 MA20 / MA50 宽度。');
    const details=disclosure('分析过程与市场依据');
    const notes=put(details,'ol');s.checks.forEach(x=>put(notes,'li',x));
    table(details,['指数','收盘','涨跌','50 日线','200 日线'],s.indices.map(i=>[i.name,fmt(i.close),i.change+'%',fmt(i.ma50),fmt(i.ma200)]));
    put(details,'p','趋势要求收盘价 > MA50 > MA150 > MA200。MA200 在 20、10、5 日前和当日逐级抬高，20 日升幅至少 0.20%。股价较 250 日低点上升至少 25%，不低于年内高点的 75%。近 20 日涨幅 0–30%，距 MA50 不超过 15%，MA50 方向向上。','muted');
    put(details,'p','相对强度采用约 60、120、180、250 日收益的加权排名，权重依次为 40%、20%、20%、20%。要求分位至少 70 且近 30 日相对沪深 300 不走弱。排名截至 '+(s.rsDate||'待核')+'。','muted');
    put(details,'p','收盘高于前 20 日高点且成交量至少为此前 50 日均量的 1.3 倍，列为突破待核。回踩线索检查前次放量越过高点、缩量靠近原位置且收盘回升。两者都需另外确认形态和公告。前高不能直接用作条件单触发价。','muted');
    if(!past&&s.locked.length)for(const z of s.locked)if(by.has(z.code))put(details,'p','预先记录的观察位 · '+by.get(z.code).name+' '+fmt(z.pivot)+' 元，'+z.reason+'。仅供收盘后复核。');
    const pool=disclosure('查看趋势样本和量价明细（'+visible.length+'）');
    put(pool,'p','归档股已隐藏。统计保留原样本，前高取此前 20 个交易日，量倍数不含当日基数。以下均为研究线索。','muted');
    table(pool,['股票','代码','复核项','收盘','前高','量倍数','RS 分位','相对强度变化','MA50','MA150','MA200','前 5 日区间','前 3 日量比'],visible.map(r=>[r.name,r.code,r.tag,fmt(r.close),fmt(r.high20),r.ratio,r.rs,r.rel+'%',fmt(r.ma50),fmt(r.ma150),fmt(r.ma200),r.range5+'%',r.quiet]));
    const line=put(host,'div',s.rules+'　数据来源　','source');
    for(const [u,t] of [['https://www.iwencai.com/unifiedwap/chat','同花顺问财'],['https://finance.sina.com.cn/stock/','新浪财经'],['https://beta.dapanyuntu.com/','大盘云图'],['/radar#market-breadth','市场宽度']]){link(line,u,t);line.append('　')}
    line.append('仅供复盘，不连接券商。');
  }
  async function load(quiet=false){
    const id=++serial;
    try{
      const [ds,cal]=await Promise.all([read('/m2-reviews/dates.json'),read('/market-trading-calendar.json')]);
      if (!ds.length||!ds.every(dayOK))throw Error();
      const date=selected||ds[0],v=await read('/m2-reviews/'+date+'.json');
      if (id!==serial) return;
      if (v.date!==date||v.gates.at(-1)[1]!==v.stocks.length||!Array.isArray(v.plans))throw Error();
      calendar=cal;globalThis.MarketWeather.setCalendar(cal);
      dates=ds;latest=ds[0];
      if(quiet&&JSON.stringify(v)===JSON.stringify(current)&&status===state(v))return;
      current=v;display(v);syncFormal(v);
    }catch(_){if(id!==serial)return;current=null;host.replaceChildren();const d=document.getElementById('dailyCandidateContent');if(d&&!d.dataset.date)d.textContent='最新复核状态待确认。';put(host,'strong','预案或交易日历暂时无法核实，请勿使用旧参数。','stale');put(host,'button','重新加载').onclick=()=>load()}
  }
  globalThis.M2Archive?.subscribe(()=>{if(current)display(current)});
  setInterval(()=>{if(current&&status!==state(current))display(current)},15000);
  setInterval(()=>{if(!document.hidden)load(true)},300000);
  document.addEventListener('visibilitychange',()=>{if(!document.hidden){if(current&&status!==state(current))display(current);load(true)}});
  load();
})();
