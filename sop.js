'use strict';
const $=s=>document.querySelector(s);
const esc=x=>String(x).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;').replaceAll("'","&#39;");
const num=(x,n=2)=>Number.isFinite(x)?x.toFixed(n):'—';
const pc=(x,n=1)=>Number.isFinite(x)?num(x,n)+'%':'—';
const signed=(x,unit='%')=>Number.isFinite(x)?'<span class="'+(x>0?'up':x<0?'down':'')+'">'+(x>0?'+':'')+num(x)+unit+'</span>':'—';
const sum=a=>100*(a.reduce((p,x)=>p*(1+x/100),1)-1);
const stock=x=>esc(x.name)+(x.carry?'<span class="tag">续</span>':'')+'<small>'+esc(x.code)+'</small>';
const table=(head,rows)=>rows.length?'<div class="table" tabindex="0"><table><thead><tr>'+head.split(' ').map(h=>'<th>'+h+'</th>').join('')+'</tr></thead><tbody>'+rows.map(row=>'<tr>'+row.map(t=>'<td>'+t+'</td>').join('')+'</tr>').join('')+'</tbody></table></div>':'<div class="empty">没有符合当前筛选条件的结果</div>';
const empty=t=>'<div class="empty">'+esc(t)+'</div>';
const heat=xs=>'<div class="heat">'+xs.map(x=>'<span style="background:'+(x==null?'#263440':x>50?'rgba(196,60,55,'+(.18+.62*(x-50)/50)+')':'rgba(26,160,113,'+(.18+.55*(50-x)/50)+')')+'">'+num(x,0)+'</span>').join('')+'</div>';
function chart(d){
 const a=d.market,pt=a.map((v,i)=>[25+i*90,109-v*.85]);
 const dots=pt.map(([x,y],i)=>'<circle cx="'+x+'" cy="'+y+'" r="3.5" fill="#a3edab"/><text x="'+x+'" y="'+(y-10)+'" text-anchor="middle" fill="#e8f1ed">'+pc(a[i],0)+'</text><text x="'+x+'" y="130" text-anchor="middle" fill="#b2c7c8">'+esc(d.dates[i].slice(5))+'</text>').join('');
 const path='M'+pt.map(v=>v.join(' ')).join(' L');
 return '<div class="chart"><div class="line"><label>市场宽度 · 站上 20 日线</label><b>'+pc(a[4])+'</b></div><svg viewBox="0 0 410 140" role="img" aria-label="最近五日宽度 '+a.map(x=>pc(x)).join('、')+'"><defs><linearGradient id="tint" x2="0" y2="1"><stop stop-color="#98e59b" stop-opacity=".25"/><stop offset="1" stop-color="#98e59b" stop-opacity=".01"/></linearGradient></defs><path d="M25 66 H385" stroke="#4c6564" stroke-dasharray="3,4"/><path d="'+path+' L385 110 H25Z" fill="url(#tint)"/><path d="'+path+'" fill="none" stroke="#a3edab" stroke-width="2.4"/>'+dots+'</svg><span class="dim">'+(d.ma50?'50 日宽度　'+d.ma50.map(x=>pc(x,0)).join(' → '):'备用数据仅提供 20 日宽度')+'</span></div>';
}
// Apply the published close only to the following exchange session.
function nextSession(day,cal){
 const t=new Date(day+'T00:00:00Z');
 for(let i=0;i<20;i++){
  t.setUTCDate(t.getUTCDate()+1);
  const date=t.toISOString().slice(0,10);
  const closed=cal?.years?.[date.slice(0,4)]?.closures;
  if(!Array.isArray(closed))return null;
  if(t.getUTCDay()%6 && !closed.some(([a,b])=>a<=date&&date<=b))return date;
 }
 return null;
}
function decision(d,latest,cal,now=Date.now()){
 const stamp=new Date(now+8*3600000).toISOString(),today=stamp.slice(0,10);
 const session=nextSession(d.day,cal);
 const confirmed=x=>x.leader && x.stage==='量价确认';
 const hits=d.stocks.filter(confirmed);
 const history=d.day!==latest;
 const expired=session&&(today>session||(today===session&&stamp.slice(11,16)>='15:00'));
 const status=history?'历史复盘':!session||d.day>today?'交易日待核验':!['分化','顺风','风险'].includes(d.env)?'市场状态待核验':expired?'报告已过期':'';
 const blocked=d.env==='风险';
 const eligible=!status && !blocked;
 const list=eligible?hits:[];
 const title=status?status:blocked?'不下单 · 暂停开仓':list.length?'触发买入信号 · '+list.length+' 只':'不下单 · 不开新仓';
 const reason=status?(history?'仅展示当时的筛选结果。':'本报告不用于当前下单，请核对最新收盘数据。'):
   blocked?'市场处于风险状态，量价确认的股票也不纳入开仓名单。':
   list.length?'以下股票已通过强度、缩量回调和放量突破筛选。':'买入名单为空。没有强势股完成缩量回调后的放量突破。';
 function row(x){
  if(status)return '仅复盘';
  if(blocked)return '暂停开仓';
  return list.includes(x)?'<b class="signal">买入信号</b>':'不下单';
 }
 return {title,reason,session,list,row,status};
}
function phase(x){
 if(!x.leader)return ['未入选',x.detail];
 if(x.stage!=='等分歧')return [x.stage,x.detail];
 if(x.newHigh)return ['创新高','收盘创 20 日新高，未形成回调后的确认信号'];
 if(x.last<0)return ['当日回落','未通过缩量回调筛选，当日量为前 5 日均量的 '+num(x.vol)+' 倍'];
 return ['未达标',x.detail];
}
function planPanel(d,plan,leaders){
 const highs=leaders.filter(x=>x.stage==='等分歧'&&x.newHigh).length;
 const falls=leaders.filter(x=>x.stage==='等分歧'&&!x.newHigh&&x.last<0).length;
 const detail=[highs?highs+' 只收盘创新高':'',falls?falls+' 只当日回落但未通过缩量回调筛选':''].filter(Boolean).join('，');
 const names=plan.list.map(x=>'<a href="#s4">'+esc(x.name)+' <small>'+esc(x.code)+'</small> ↘</a>').join('');
 return '<div class="plan"><div class="target">开仓结论　/　'+(plan.session?'适用 '+esc(plan.session):'下一交易日')+'</div>'+
  '<h2>'+plan.title+'</h2><p>'+plan.reason+'</p>'+
  (names?'<div class="signals">'+names+'</div>':(!plan.status&&detail?'<p>'+detail+'。</p>':''))+
  '<div class="footnote">依据 '+esc(d.day)+' 收盘数据 · 仅评估新开仓 · 不自动下单</div>'+
  '<a class="why" href="#s2">查看逐股结论 ↓</a>　<a class="why" href="#s4">核对确认条件 ↓</a></div>';
}
function draw(d,plan){
 const focus=d.sectors.filter(x=>x.focus),top=focus[0], leaders=d.stocks.filter(x=>x.leader),
 dip=leaders.filter(x=>['缩量回调','等确认'].includes(x.stage)), ok=leaders.filter(x=>x.stage==='量价确认'),
 cfg=d.config, benchmark=d.indices[0], down=benchmark.daily.filter(x=>x<0).length;
 const titles=['选方向','选龙头','等分歧','等确认','做证真','管仓位'];
 const section=(i,content)=>'<section id="s'+i+'"><h2><i>0'+i+'</i>'+titles[i-1]+'</h2>'+content+'</section>';
 const nav='<nav>'+titles.map((s,i)=>'<a href="#s'+(i+1)+'"><i>0'+(i+1)+'</i>'+s+'</a>').join('')+'</nav>';
 const nums=[['强势候选',leaders.length],['合格回调',dip.length],['量价确认',ok.length]];
 const hero='<div class="hero"><div>'+planPanel(d,plan,leaders)+'<div class="metrics">'+nums.map(([t,v],i)=>'<a href="#s'+(i+2)+'"><span>'+t+'</span><b>'+v+'</b></a>').join('')+'</div></div>'+chart(d)+'</div>';
 const lead='<p><strong>'+esc(d.env)+'市</strong>　'+(top?esc(top.name)+'相对强度领先，近五日跑赢沪深300 '+num(top.rel)+' 个百分点，'+top.wins+' 天强于基准。':'本次筛选没有行业通过全部条件。')+'</p>';
 const direction='<p>近五日有 '+down+' 天沪深300下跌。抗跌列为这些日子平均跑赢基准的百分点。宽度色带从左到右为 '+esc(d.dates[0].slice(5))+' 至 '+esc(d.day.slice(5))+'，单位为 %。</p><div id="sectors"></div><button id="more"></button>'+
 '<details><summary>四大指数与评分规则</summary>'+table('指数 收盘 近5日 20日线 60日线 60日线较5日前',d.indices.map(x=>[esc(x.name),num(x.close),signed(sum(x.daily)),num(x.ma20),num(x.ma60),x.rising?'上行':'未上行']))+
 '<p>行业按每日成分股等权计算，再复合五日收益。按相对沪深300的五日超额、抗跌、宽度、跑赢天数的百分位分别赋权 45%、20%、20%、15%。基准没有下跌日时忽略抗跌项。评分只用于比较。</p><p>重点行业需五日上涨、跑赢基准、至少三天胜出、下跌日平均相对表现不为负，宽度至少 '+num(cfg.强势宽度,0)+'%，且较两天前下降不超过 5 个百分点。优先显示前 '+num(cfg.候选行业数,0)+' 个达标行业。</p></details>';
 const groups=[...new Set(d.stocks.map(x=>x.group))];
 const watch='<p>'+focus.length+' 个重点行业，初选 '+d.fresh+' 只，继续观察 '+(d.initial-d.fresh)+' 只。日线通过核验 '+d.stocks.length+' 只。新高指收盘超过此前 20 日最高价。</p><div class="actions"><button id="qualified">强势候选 '+leaders.length+'</button><button id="all">全部初选 '+d.stocks.length+'</button><select id="group" aria-label="行业筛选"><option value="">全部行业</option>'+groups.map(g=>'<option>'+esc(g)+'</option>').join('')+'</select><input type="search" id="q" aria-label="搜索股票" placeholder="股票名称或代码"></div><div id="stocks"></div><p class="dim">当日量能倍数以此前 5 日均量为基准，回调是否缩量按第 03 步计算。左右滑动查看说明。标“续”的股票为前期候选。</p>';
 const retrace='<p>价格守住 20 日线和上行的 60 日线，回调 1 至 '+cfg.最长回调天数+' 天，均量不超过截至前高的 5 日均量的 '+pc(cfg.缩量上限*100,0)+'%。</p>'+
 (dip.length?table('股票 进度 回调天数 缩量比 收盘 区间高点 区间低点',dip.map(x=>[stock(x),esc(x.stage),x.days,pc(x.dipVol*100),num(x.close),num(x.level),num(x.floor)])):empty('没有满足强度和缩量回调条件的股票。'));
 const confirm='<p>强势股先完成合格的缩量回调，再收阳越过回调区间高点，量能达到前 5 日均量的 '+cfg.确认放量倍数+' 倍，偏离不超过 '+cfg.确认最大延伸百分比+'%，且日内未跌破回调低点。风险市暂停开仓。信号仅适用于下一交易日，收盘后失效。</p>'+
 (ok.length?table('股票 开仓结论 行业 收盘 区间高点 区间低点 量能倍数',ok.map(x=>[stock(x),plan.row(x),esc(x.group),num(x.close),num(x.level),num(x.floor),num(x.vol)])):empty('确认名单为空。领涨本身不构成量价确认。'));
 const verify='<p>跟踪此前 '+d.lookback+' 个交易日的确认样本。以信号日收盘为起点，复核后续表现。以下为模拟观察。</p>'+
 (d.records.length?table('股票 信号日 观察起点 收盘 至今变化 结构低点 验证状态',d.records.map(x=>[stock(x),esc(x.date),num(x.entry),num(x.price),signed(x.profit),num(x.floor),esc(x.result)])):empty('历史日报中还没有进入验证期的样本。'));
 const risk=empty(({风险:'风险环境 · 暂停新增风险，复核已有观察样本的失效条件。',分化:'分化环境 · 优先检查回调质量、确认信号与风险预算。',顺风:'顺风环境 · 仍需验证量价条件，警惕突破后过度延伸。'})[d.env])+'<p>研究规则不按日历加仓。个人持仓、成本、账户风险核算仅保存在本地日报。</p>';
 $('#report').innerHTML=hero+nav+section(1,lead+direction)+section(2,watch)+section(3,retrace)+section(4,confirm)+section(5,verify)+section(6,risk)+
 '<details><summary>数据来源与覆盖范围</summary><p>'+esc(d.source)+'。大盘云图沪深股票样本 '+d.count+' 只，共 '+d.allGroups+' 个行业，'+d.sectors.length+' 个进入评分。指数、个股采用腾讯日线。个股日线未通过核验 '+(d.initial-d.stocks.length)+' 只。行业分类和权重可能与行情软件有差异。规则尚未经过完整回测，分数不代表上涨概率。</p></details>';
 let more=false,all=!leaders.length;
 function sectors(){
 const a=more?d.sectors:d.sectors.filter((x,i)=>x.focus||i<5);
 $('#sectors').innerHTML=table('行业 近5日 抗跌 5日宽度 今日 上涨家数 胜出天数 综合分',a.map(x=>[esc(x.name)+(x.focus?'<span class="tag">重点</span>':''),signed(x.ret),signed(x.defense,''),heat(x.widths),signed(x.last),x.up+'/'+x.n,x.wins+'/5',num(x.score)]));
 $('#more').textContent=more?'收起行业排名':'查看全部 '+d.sectors.length+' 个行业 ↓';
 }
 function stocks(){
 const term=$('#q').value.trim().toLowerCase(),g=$('#group').value;
 $('#all').setAttribute('aria-pressed',String(all));$('#qualified').setAttribute('aria-pressed',String(!all));
 const a=(all?d.stocks:leaders).filter(x=>(!g||x.group===g)&&(x.name+x.code).toLowerCase().includes(term));
 $('#stocks').innerHTML=table('股票 开仓结论 阶段 当日 量能倍数 行业 近5日 超行业(百分点) 抗跌 20日新高 收盘 MA20 MA60 说明',a.map(x=>[stock(x),plan.row(x),esc(phase(x)[0]),signed(x.last),num(x.vol),esc(x.group),signed(x.ret),signed(x.vs,''),signed(x.defense,''),x.newHigh?'是':'否',num(x.close),num(x.ma20),num(x.ma60),esc(phase(x)[1])]));
 $('#stocks').querySelectorAll('td:last-child').forEach(t=>t.className='desc');
 }
 $('#more').onclick=()=>{more=!more;sectors();if(!more)$('#s1').scrollIntoView()};
 $('#qualified').onclick=()=>{all=false;stocks()};$('#all').onclick=()=>{all=true;stocks()};
 $('#q').oninput=()=>{if($('#q').value.trim())all=true;stocks()};$('#group').onchange=stocks;
 sectors();stocks();
}
async function get(path){
 const r=await fetch('/sop-data/'+path,{cache:'no-store'});
 if(!r.ok)throw Error('加载失败');
 return r.json();
}
async function start(){
 $('#day').disabled=true;$('#reload').disabled=true;
 try{
 const [idx,cal]=await Promise.all([get('dates.json'),fetch('/market-trading-calendar.json',{cache:'no-store',signal:typeof AbortSignal!=='undefined'&&AbortSignal.timeout?AbortSignal.timeout(6500):undefined}).then(r=>r.json()).catch(()=>null)]);
 const requested=new URL(location.href).searchParams.get('date');
 const day=requested||idx.latest;
 if(!idx.dates.includes(day)||!/^\d{4}-\d{2}-\d{2}$/.test(day))throw Error('无此日期');
 const d=await get(day+'.json?v='+encodeURIComponent(idx.sha256.slice(0,14)));
 if(day!==d.day)throw Error('数据日期错误');
 $('#day').replaceChildren(new Option('最新 · '+idx.latest,''));
 for(const date of idx.dates)$('#day').add(new Option(date,date));
 $('#day').value=requested||'';
 let plan=decision(d,idx.latest,cal);
 draw(d,plan);
 const refreshStatus=()=>{
   const updated=decision(d,idx.latest,cal);
   if(updated.status!==plan.status){plan=updated;draw(d,plan)}
 };
 setInterval(refreshStatus,30000);
 document.addEventListener('visibilitychange',refreshStatus);
 $('#report').hidden=false;
 const today=new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Shanghai'}).format(new Date());
 $('#notice').textContent=(day!==idx.latest?'历史归档　':today!==day?'最新已发布　':'')+day+'　·　'+d.source+'　·　沪深 '+d.count+' 只';
 $('#notice').classList.toggle('warn',today!==day||day!==idx.latest);
 if(/^#s[1-6]$/.test(location.hash))$(location.hash).scrollIntoView();
 }catch(err){
 $('#notice').innerHTML='该日复盘暂不可用。<a href="/zrt">查看最新报告 ↗</a>';
 $('#notice').classList.add('warn');$('#report').hidden=true;
 }finally{$('#day').disabled=false;$('#reload').disabled=false}
}
$('#day').onchange=()=>{location.assign('/zrt'+($('#day').value?'?date='+encodeURIComponent($('#day').value):''))};
$('#reload').onclick=()=>location.reload();
start();

