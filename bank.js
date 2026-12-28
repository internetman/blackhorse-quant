(() => {
  'use strict';
  const $ = id => document.getElementById(id);
  const fmt = x => x == null ? '—' : x.toFixed(2);
  const pct = x => x==null ? '—' : Math.abs(x)<.00005 && x!==0 ? (x<0?'−':'＋')+'<0.01%' : (x>0?'+':'')+fmt(x*100)+'%';
  const tone = x => x>0?'up':x<0?'down':'';
  let verified=false;
  let data, days=[], idx=0, period=60, cacheKey='heimaq.bank.market.v1', busy=false;
  const banks=BankModel.banks;
  banks.forEach(([code,name],i)=>$('chartType').add(new Option(name+'走势',i)));
  function showTab() {
    const journal=location.hash==='#journal';
    $('journal').hidden=!journal;
    $('watch').hidden=journal||!days.length;
    $('dates').hidden=journal||!days.length;
    document.querySelectorAll('.views a').forEach(a=>{
      if(a.hash===(journal?'#journal':'#watch'))a.setAttribute('aria-current','page');
      else a.removeAttribute('aria-current');
    });
    if(journal) BankJournal.render();
    else if(days.length) {
      AbcWatch.show(data,days[idx],idx===days.length-1,verified);
      draw();
    }
  }
  window.addEventListener('hashchange',()=>{showTab();window.scrollTo(0,0)});
  document.querySelectorAll('.views a').forEach(a=>a.addEventListener('click',e=>{
    e.preventDefault();
    history.pushState(null,'',a.hash);
    showTab();
  }));
  window.addEventListener('popstate',showTab);
  const clip=(n,min,max)=>Math.max(min,Math.min(max,n));
  const colors=['#99eab6','#81adff','#ebbb78'];
  const point=(x,y)=>x.toFixed(2)+','+y.toFixed(2);
  function draw(){
    const chart=$('chart');
    if(!days.length || $('watch').hidden) return;
    const type=$('chartType').value, compare=type==='compare', basket=type==='trend';
    const first=period?Math.max(0,idx-period):0, view=days.slice(first,idx+1);
    const end=view.at(-1), start=view[0], n=view.length-1;
    const names=compare?['六大行','科创50','沪深300']:[basket?'六大行指数':end.stocks[+type].name,'MA5','MA20'];
    const values=view.map(d=>{
      if(compare) return [d.val/start.val-1,d.kc/start.kc-1,d.hs/start.hs-1];
      if(basket) return [d.val,d.m5,d.m20];
      const a=d.stocks[+type],last=end.stocks[+type], factor=a.index/last.index*last.val/a.val;
      return [a.val,a.ma5,a.ma20].map(x=>x==null?null:x*factor);
    });
    const display=compare?pct:fmt;
    $('legend').innerHTML=names.map((name,i)=>'<div><span><i style="background:'+colors[i]+'"></i>'+name+'</span><b>'+display(values[n][i])+'</b></div>').join('');
    const w=chart.clientWidth||600, h=chart.clientHeight||210;
    const left=2,right=w-(w<400?47:58),bottom=h-26,top=10;
    const all=values.flat().filter(Number.isFinite);
    let min=Math.min(...all),max=Math.max(...all);
    const pad=(max-min)*.09 || (compare?.01:.1);
    min-=pad;max+=pad;
    const x=j=>left+(right-left)*(n?j/n:.5);
    const y=v=>bottom-(bottom-top)*(v-min)/(max-min);
    let svg='<svg aria-hidden="true" viewBox="0 0 '+w+' '+h+'"><defs><linearGradient id="wash" x2="0" y2="1"><stop stop-color="#8fe7bc" stop-opacity=".16"/><stop offset="1" stop-color="#8fe7bc" stop-opacity="0"/></linearGradient></defs>';
    for(let j=0;j<=4;j++){
      const v=min+j*(max-min)/4, yy=y(v), txt=compare?(v*100).toFixed(1)+'%':fmt(v);
      svg+='<path stroke="#283641" stroke-dasharray="3 4" d="M'+left+' '+yy+'H'+right+'"/><text x="'+(w-1)+'" y="'+(yy+4)+'" text-anchor="end">'+txt+'</text>';
    }
    if(compare)svg+='<path stroke="#65798d" stroke-dasharray="4 4" d="M'+left+' '+y(0)+'H'+right+'"/>';
    const labels=Math.min(w<380?3:5,n+1);
    for(let j=0;j<labels;j++){
      const k=Math.round(j*n/Math.max(1,labels-1));
      svg+='<text x="'+x(k)+'" y="'+(h-4)+'" text-anchor="'+(j===0?'start':j===labels-1?'end':'middle')+'">'+view[k].date.slice(5).replace('-','/')+'</text>';
    }
    for(const i of [2,1,0]){
      const coords=values.map((r,k)=>r[i]==null?'':point(x(k),y(r[i]))).filter(Boolean).join(' ');
      if(!coords)continue;
      if(!i)svg+='<polygon fill="url(#wash)" points="'+point(x(0),bottom)+' '+coords+' '+point(x(n),bottom)+'"/>';
      svg+='<polyline stroke="'+colors[i]+'" stroke-width="'+(i===0?2.35:1.65)+'" stroke-linejoin="round" stroke-linecap="round" opacity="'+(i===2?.78:1)+'" fill="none" points="'+coords+'"/>';
      svg+='<circle cx="'+x(n)+'" cy="'+y(values[n][i])+'" r="3" fill="'+colors[i]+'" stroke="#121b24"/>';
    }
    view.forEach((d,k)=>{
      if(d.bounce && (compare||basket))svg+='<circle cx="'+x(k)+'" cy="'+y(values[k][0])+'" r="4.3" fill="#ffcd75" stroke="#15222d" stroke-width="1.4"/>';
    });
    chart.innerHTML=svg+'<g id="cursor"></g></svg><div class="tip" hidden></div>';
    let pos=n;
    const tip=chart.querySelector('.tip');
    function inspect(j) {
      pos=clip(j,0,n);
      const a=x(pos);
      $('cursor').innerHTML='<path stroke="#7e91a1" stroke-dasharray="3 3" d="M'+a+' '+top+'V'+bottom+'"/>'+values[pos].map((v,i)=>v==null?'':'<circle cx="'+a+'" cy="'+y(v)+'" r="3.4" fill="'+colors[i]+'" stroke="#121b24"/>').join('');
      tip.innerHTML='<time>'+view[pos].date+'</time>'+names.map((name,i)=>'<div><span>'+name+'</span><b style="color:'+colors[i]+'">'+display(values[pos][i])+'</b></div>').join('')+
      ((compare||basket)&&view[pos].bounce?'<div style="color:#f2c574">回调收复</div>':'');
      tip.hidden=false;
      tip.style.left=clip(a>w*.5?a-tip.offsetWidth-11:a+11,0,w-tip.offsetWidth)+'px';
    }
    function leave(){tip.hidden=true;$('cursor').replaceChildren()}
    chart.onpointermove=e=>inspect(Math.round((e.clientX-chart.getBoundingClientRect().left-left)/(right-left)*n));
    chart.onpointerdown=chart.onpointermove;
    chart.onpointerleave=leave;chart.onblur=leave;
    chart.onkeydown=e=>{
      if(e.key==='Escape')leave();
      if(['ArrowLeft','ArrowRight'].includes(e.key)){e.preventDefault();inspect(pos+(e.key==='ArrowLeft'?-1:1))}
    };
    const obs=view.slice(1).filter(d=>d.techDay<0), opp=obs.filter(d=>d.opposite);
    $('caption').innerHTML=(compare||basket?'<i></i>回调收复 '+view.filter(d=>d.bounce).length+' 次　':'')+
      (compare?'区间内科创50下跌 '+obs.length+' 天，六大行其中 '+opp.length+' 天上涨。':basket?'含息等权指数，基点 100。':'均线按含息走势折算至所选收盘日。')+
      '　'+start.date+' — '+end.date;
  }
  function signals(d) {
    const firstFail=d.checks.indexOf(false);
    const why=['组合仍在 20 日线或以下。','20 日线尚未向上，近 5 日的走势仍需确认。','近 20 日未跑赢沪深300。',d.val<d.m5?'组合仍在 5 日线下，尚未收回。':'组合没有从 5 日线下方重新收回。'];
    const help=!d.ready?'该日期之前的均线历史不足。':d.bounce?'四项观察条件同时满足，记录后可按交易日跟踪。':why[firstFail];
    const marks=['组合高于 20 日线','20 日线向上','20 日跑赢沪深300','重新收复 5 日线'];
    const vals=[fmt(d.val)+' / '+fmt(d.m20),d.prior==null?'—':fmt(d.prior)+' → '+fmt(d.m20),d.relative==null?'—':(d.relative>0?'+':'')+fmt(d.relative*100)+' 个百分点',d.m5==null?'—':'MA5 '+fmt(d.m5)];
    $('signal').innerHTML='<div class="state'+(d.bounce?' good':'')+'">'+d.state+'</div><p class="signalInfo">'+help+'</p>'+
      marks.map((m,i)=>'<div class="check"><i class="'+(d.checks[i]?'yes':'')+'">'+(d.checks[i]?'<svg><use href="#tick"/></svg>':'–')+'</i><span>'+m+'</span><em>'+vals[i]+'</em></div>').join('')+
      '<div class="signalFoot">'+(d.opposite?'<b>银行涨 · 科技跌</b>　':'当日　')+'六大行 <span class="'+tone(d.day)+'">'+pct(d.day)+'</span>　科创50 <span class="'+tone(d.techDay)+'">'+pct(d.techDay)+'</span></div>';
  }
  function spark(i){
    const a=days.slice(Math.max(0,idx-20),idx+1).map(d=>d.stocks[i].index);
    const min=Math.min(...a),max=Math.max(...a),color=a.at(-1)>=a[0]?'var(--gain)':'var(--loss)';
    const p=a.map((v,j)=>point(2+109*j/Math.max(1,a.length-1),27-24*(v-min)/(max-min||1))).join(' ');
    return '<svg class="spark" viewBox="0 0 113 30" aria-hidden="true"><polygon points="2,30 '+p+' 111,30" fill="'+color+'" opacity=".09"/><polyline points="'+p+'" fill="none" stroke="'+color+'" stroke-width="1.6" stroke-linejoin="round"/></svg>';
  }
  function table(d){
    $('breadth').textContent=d.stocks[0].ma20==null?'均线历史不足':d.stocks.filter(s=>s.val>s.ma20).length+' / 6 站上 20 日线';
    $('bankRows').innerHTML=d.stocks.map((s,i)=>{
      const diff=s.ma20?s.val/s.ma20-1:null;
      return '<tr class="'+($('chartType').value===String(i)?'active':'')+'"><td><button class="bankName" data-i="'+i+'">'+s.name+'<span>'+s.code+'</span></button></td><td>'+fmt(s.val)+'</td><td class="'+tone(s.ret)+'">'+pct(s.ret)+'</td><td>'+spark(i)+'</td><td class="'+tone(s.r20)+'">'+pct(s.r20)+'</td><td>'+fmt(s.ma5)+'</td><td>'+fmt(s.ma20)+'</td><td class="'+tone(diff)+'">'+pct(diff)+'</td><td><button class="record" data-code="'+s.code+'" aria-label="记录'+s.name+'交易">记一笔</button></td></tr>';
    }).join('');
  }
  function selectDay(i) {
    idx=clip(i,0,days.length-1);
    const d=days[idx], last=idx===days.length-1;
    $('date').value=d.date;
    $('prev').disabled=idx===0;
    $('forward').disabled=$('latest').disabled=last;
    $('replay').textContent=last?'收盘日':'历史回看';
    AbcWatch.show(data, d, last, verified);
    signals(d); table(d); draw();
  }
  $('date').onchange=()=>selectDay(days.findIndex(d=>d.date===$('date').value));
  $('prev').onclick=()=>selectDay(idx-1);
  $('forward').onclick=()=>selectDay(idx+1);
  $('latest').onclick=()=>selectDay(days.length-1);
  $('help').onclick=()=>{
    $('method').open=true;
    $('method').scrollIntoView({block:'center'});
  };
  $('periods').onclick=e=>{
    const b=e.target.closest('button[data-n]');
    if(!b)return;
    period=Number(b.dataset.n);
    $('periods').querySelectorAll('button').forEach(el=>el.setAttribute('aria-pressed',String(el===b)));
    draw();
  };
  $('chartType').onchange=()=>{table(days[idx]);draw()};
  $('bankRows').onclick=e=>{
    const b=e.target.closest('button');
    if(!b)return;
    if(b.dataset.code) return BankJournal.open(b.dataset.code);
    $('chartType').value=b.dataset.i;
    $('chartType').onchange();
    $('chartType').scrollIntoView({block:'center'});
  };
  if(window.ResizeObserver)new ResizeObserver(draw).observe($('chart'));
  else window.addEventListener('resize',draw);
  function notice(message='') {
    $('notice').hidden=!message;
    $('notice').textContent=message;
  }
  function install(raw,source,checked=false) {
    if(data && data.asOf>raw.asOf)return false;
    const next=BankModel.series(raw);
    const selected=idx<days.length-1?days[idx].date:null;
    verified=checked && AbcWatch.current(raw.asOf);
    data=raw; days=next;
    $('date').replaceChildren(...days.slice().reverse().map(d=>new Option(d.date,d.date)));
    $('stamp').textContent=raw.asOf+' 收盘 · '+source+' · 交易日 16:00 后刷新';
    $('dataOrigin').textContent='行情来源　'+raw.source+'。共 '+days.length+' 个交易日，截至 '+raw.asOf+'。';
    BankJournal.update(raw.rows);
    const current=days.findIndex(d=>d.date===selected);
    selectDay(current>=0?current:days.length-1);
    showTab();
    return true;
  }
  async function read(url,ms){
    const controller=new AbortController(), id=setTimeout(()=>controller.abort(),ms);
    try {
      const res=await fetch(url,{cache:'no-store',signal:controller.signal,credentials:'omit'});
      if(!res.ok)throw Error('行情接口暂不可用');
      return await res.json();
    } finally {clearTimeout(id)}
  }
  async function refresh(){
    if(busy)return;
    busy=$('refresh').disabled=true;
    $('refresh').setAttribute('aria-busy','true');
    notice();
    if(!days.length){
      try {
        const old=JSON.parse(localStorage.getItem(cacheKey));
        if(old)install(old,'本机快照，核对中');
      } catch {}
    }
    let finished=false;
    const fallback=read('/bank-snapshot.json',7000).then(raw=>{
      const fresh=raw.status==='snapshot'&&AbcWatch.current(raw.asOf);
      if(!finished && (fresh||!days.length))install(raw,fresh?'已发布收盘':'历史快照，核对中',fresh);
    }).catch(()=>{});
    try {
      const raw=await read('/api/bank',25000);
      const ok=['verified','updated'].includes(raw.status) && raw.expectedAsOf===raw.asOf;
      if(!ok && verified && AbcWatch.current(data?.asOf)) throw Error('保留已发布的日线');
      if(!install(raw,ok?'收盘日已核对':'历史快照',ok))throw Error('行情日期早于本机快照');
      finished=true;
      if(ok){
        try {localStorage.setItem(cacheKey,JSON.stringify(raw))} catch {}
      }else{
        notice((raw.message||'暂时无法核对行情')+'。当前显示 '+raw.asOf+' 收盘。');
      }
    }catch{
      await fallback;
      if(verified&&AbcWatch.current(data?.asOf)){
        $('stamp').textContent=data.asOf+' 收盘 · 已发布快照 · 交易日 16:00 后刷新';
        notice('实时接口暂不可用，使用已核对日期的收盘快照。');
        return;
      }
      $('stamp').textContent=data?data.asOf+' 收盘 · 历史快照':'暂无可用行情';
      notice(data?'暂时无法核对最新行情，保留 '+data.asOf+' 收盘数据。请稍后刷新。':'未能加载行情，请稍后刷新。你仍可查看或记录交易。');
    }finally{
      busy=$('refresh').disabled=false;
      $('refresh').removeAttribute('aria-busy');
    }
  }
  $('refresh').onclick=refresh;
  function updateDay() {
    if (!data || busy || document.hidden) return;
    if (!verified || !AbcWatch.current(data.asOf)) {
      verified=false;
      AbcWatch.show(data, days[idx], idx===days.length-1, false);
      refresh();
    } else AbcWatch.show(data, days[idx], idx===days.length-1, verified);
  }
  document.addEventListener('visibilitychange', updateDay);
  window.addEventListener('pageshow', updateDay);
  setInterval(updateDay, 300000);
  showTab();
  refresh();
})();

