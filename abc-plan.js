/* 农行波段复核。只读取给定收盘日线与浏览器内的持仓，不写入流水。 */
(function (root) {
  'use strict';
  // 与 bank_feed.py 使用同一份上交所休市安排。未知年份不可当作工作日。
  const closed = {
    2026:[[101,103],[215,223],[404,406],[501,505],[619,621],[925,927],[1001,1007]],
    2027:[[101,103],[205,213],[403,405],[501,505],[609,609],[915,915],[1001,1007]]
  };
  function isSession(date) {
    if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return null;
    const day = new Date(date+'T00:00:00Z');
    const breaks = closed[day.getUTCFullYear()];
    if (!breaks || day.toISOString().slice(0,10)!==date) return null;
    const md = (day.getUTCMonth()+1)*100 + day.getUTCDate();
    return day.getUTCDay()!==0 && day.getUTCDay()!==6 &&
      !breaks.some(([first,last])=>first<=md && md<=last);
  }
  const shift = (d,n)=>new Date(Date.parse(d+'T00:00:00Z')+n*86400000).toISOString().slice(0,10);
  function expected(date,hour) {
    if (isSession(date)===null || !Number.isFinite(hour) || hour<0 || hour>=24) return null;
    let d = hour<16 ? shift(date,-1) : date;
    while (isSession(d)===false) d=shift(d,-1);
    return isSession(d) ? d : null;
  }

  function evaluate({rows=[],position,today}) {
    const out={halfPrice:null,exitPrice:null,dueDate:null,dayNumber:null,hitDate:null,
      missingLow:false,action:'flat',sellQty:0};
    if (!position || position.qty===0) return out;
    const {qty,cost,buyDate,halfDone,since}=position;
    if (!Number.isSafeInteger(qty) || qty<=0 || !Number.isFinite(cost) || cost<=0 ||
        isSession(today)===null || !Array.isArray(rows)) throw Error('请核对持仓和交易日历');
    if (buyDate && (!isSession(buyDate)||buyDate>today)) throw Error('请核对实际买入日期');
    if (!buyDate && since && (isSession(since)===null || since>today)) throw Error('请核对跟踪日期');
    if (buyDate) {
      let count=0;
      for (let d=buyDate; d<=today || count<5; d=shift(d,1)) {
        const open=isSession(d);
        if (open===null) break;
        if (!open) continue;
        count++;
        if (d<=today) out.dayNumber=count;
        if (count===5) out.dueDate=d;
      }
    }
    // 用整数微元计算分红和向下取整，避免浮点误差把整分价格再下移一档。
    const micros=x=>Math.round(x*1e6);
    let dividends=0;
    const price=ratio=>Math.max(0,Math.floor((micros(cost)*ratio-dividends*80)/1e6)/100);
    const start=buyDate ? shift(buyDate,1) : since || today;
    const end=rows.at(-1)?.date;
    let half=null, exit=null;
    if (!buyDate && !since) out.missingLow=true;
    if (end && end>=start) {
      const index=new Map(rows.map(r=>[r.date,r]));
      for (let d=start; d<=end && d<=today; d=shift(d,1)) {
        if (!isSession(d)) continue;
        const r=index.get(d);
        if (!r) {out.missingLow=true;continue;}
        const div=r.div?.[1]??0;
        if (!Number.isFinite(div) || div<0) throw Error('农行分红数据异常');
        dividends+=micros(div);
        const close=r.close?.[1], low=r.abcLow;
        const validClose=Number.isFinite(close)&&close>0;
        const validLow=Number.isFinite(low)&&low>0&&(!validClose||low<=close);
        if (!validLow) out.missingLow=true;
        if (!validLow && !validClose) continue;
        const check=validLow ? low : close;
        if (!halfDone && !half && check<=price(97)) half=d;
        if (!exit && check<=price(95)) exit=d;
      }
    }
    out.halfPrice=price(97);
    out.exitPrice=price(95);
    if (exit) {
      out.action='exit';out.sellQty=qty;out.hitDate=exit;
    } else if (out.dueDate && out.dueDate<=today) {
      out.action='due';out.sellQty=qty;
    } else if (half) {
      // 不足一手的减仓目标向上取整，不超过剩余持仓。
      out.action='half';out.sellQty=Math.min(qty,Math.ceil(qty/200)*100);out.hitDate=half;
    } else {
      out.action=buyDate ? 'hold' : 'unknown';
    }
    return out;
  }
  const api={evaluate,isSession,expected};
  if (typeof module==='object'&&module.exports) module.exports=api;
  else root.AbcPlan=api;
})(globalThis);
