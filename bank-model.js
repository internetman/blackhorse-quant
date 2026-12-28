/* 黑马量化 · 银行波段收盘观察。每一行只依赖当日和此前收盘。 */
(function (root) {
  'use strict';
  const banks = [
    ['601398','工商银行'], ['601288','农业银行'], ['601988','中国银行'],
    ['601939','建设银行'], ['601328','交通银行'], ['601658','邮储银行']
  ];
  const mean = a => a.reduce((s,x)=>s+x,0)/a.length;
  function ma(values,n) { return values.length < n ? null : mean(values.slice(-n)); }
  function series(data) {
    const {rows,asOf} = data;
    if (!Array.isArray(rows) || rows.length<61 || rows.at(-1)?.date!==asOf) throw Error('缺少完整的收盘数据');
    const nav=[], singles=banks.map(()=>[]), space=[];
    const positive=x=>Number.isFinite(x)&&x>0;
    const valid=(xs,fn)=>Array.isArray(xs)&&xs.length===6&&xs.every(fn);
    rows.forEach((r,t)=>{
      const prev=rows[t-1];
      if (!/^\d{4}-\d{2}-\d{2}$/.test(r.date)|| !Number.isFinite(Date.parse(r.date))||
          (prev&&r.date<=prev.date)||!positive(r.kc)||!positive(r.hs)||
          !valid(r.close,positive)||!valid(r.div,x=>Number.isFinite(x)&&x>=0)) throw Error('日线格式或日期异常');
      const stocks=banks.map(([code,name],i)=>{
        const val=r.close[i], ret=prev?(val+r.div[i])/prev.close[i]-1:null;
        const arr=singles[i];
        arr.push(prev?arr.at(-1)*(1+ret):100);
        const equiv=n=>t+1<n?null:ma(arr,n)*val/arr[t];
        return {code,name,val,ret,div:r.div[i],index:arr[t],ma5:equiv(5),ma20:equiv(20),
          r20:t<20?null:arr[t]/arr[t-20]-1};
      });
      const day=prev?mean(stocks.map(s=>s.ret)):null;
      const val=prev?nav[t-1]*(1+day):100;
      nav.push(val);
      const m5=ma(nav,5),m20=ma(nav,20),prior=space[t-5]?.m20??null;
      const relative=t<20?null:val/nav[t-20]-r.hs/rows[t-20].hs;
      const cross=t<5?null:nav[t-1]<space[t-1].m5 && val>=m5;
      const checks=[m20==null?null:val>m20,prior==null?null:m20>prior,relative==null?null:relative>0,cross];
      const ready=checks.every(x=>x!==null);
      const trend=ready&&checks.slice(0,3).every(Boolean);
      const bounce=trend&&cross;
      const techDay=prev?r.kc/prev.kc-1:null;
      space.push({date:r.date,stocks,day,techDay,hsDay:prev?r.hs/prev.hs-1:null,kc:r.kc,hs:r.hs,val,m5,m20,prior,relative,
        checks,ready,trend,bounce,opposite:techDay<0&&day>0,
        state:!ready?'历史不足':bounce?'回调后收复 5 日线':!trend?'趋势未确认':val<m5?'等待收复 5 日线':'等待回调'});
    });
    return space;
  }
  const api={series,banks};
  if (typeof module==='object'&&module.exports) module.exports=api;
  else root.BankModel=api;
})(globalThis);
