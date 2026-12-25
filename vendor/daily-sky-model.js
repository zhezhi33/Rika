'use strict';
/* RIKA Daily Sky. The timezone reference point is not a device location.
   Solar declination and equation of time: NOAA/GML Solar Position Calculations.
   https://gml.noaa.gov/grad/solcalc/solareqns.PDF */
((root) => {
  const pi = Math.PI, rad = pi / 180
  const number = (value) => value !== '' && value != null && Number.isFinite(Number(value)) ? Number(value) : null
  const clamp = (x, min, max) => Math.max(min, Math.min(max, x))
  const keyOf = (d) => [d.getFullYear(), d.getMonth()+1, d.getDate()].map((v,i)=>i?String(v).padStart(2,'0'):v).join('-')
  const labelOf = (d) => (d.getMonth()+1)+'月'+d.getDate()+'日 '+['星期日','星期一','星期二','星期三','星期四','星期五','星期六'][d.getDay()]
  const clean = (x, max=42) => typeof x === 'string' ? x.replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g,'').trim().slice(0,max) : ''
  function place(raw, source) {
    const lat = number(raw?.latitude??raw?.lat), lon = number(raw?.longitude??raw?.lon)
    if (lat===null||lon===null||Math.abs(lat)>90||Math.abs(lon)>180) return null
    const label = clean(raw.name||raw.city||raw.label)
    return label && ['city','ip','zone'].includes(source) ? {lat:Math.round(lat*10)/10,lon:Math.round(lon*10)/10,label,source} : null
  }
  function zonePlace(now, zones=root.RikaDailySkyZones, zone=Intl.DateTimeFormat().resolvedOptions().timeZone) {
    const p = zones && Object.hasOwn(zones,zone) ? zones[zone] : null
    if (Array.isArray(p)) {
      const city=({Shanghai:'上海',Ulaanbaatar:'乌兰巴托',Chongqing:'重庆',Hong_Kong:'香港',Taipei:'台北',Tokyo:'东京',Singapore:'新加坡',Seoul:'首尔'})[zone.split('/').pop()] || zone.split('/').pop().replace(/_/g,' ')
      return {lat:p[0],lon:p[1],label:city,source:'zone',zone,approx:false}
    }
    return {lat:26,lon:clamp(-now.getTimezoneOffset()/4,-180,180),label:'系统时区',source:'zone',zone,approx:true}
  }
  function solarVertical(t, at) {
    const d=new Date(t), y=d.getUTCFullYear(), day=(Date.UTC(y,d.getUTCMonth(),d.getUTCDate())-Date.UTC(y,0,1))/86400000
    const clock=d.getUTCHours()+d.getUTCMinutes()/60+d.getUTCSeconds()/3600
    const gamma=2*pi*((day+(clock-12)/24)/((Date.UTC(y+1,0,1)-Date.UTC(y,0,1))/86400000))
    const s=Math.sin(gamma), c=Math.cos(gamma), s2=Math.sin(2*gamma), c2=Math.cos(2*gamma)
    const eq=229.18*(.000075+.001868*c-.032077*s-.014615*c2-.040849*s2)
    const dec=.006918-.399912*c+.070257*s-.006758*c2+.000907*s2-.002697*Math.cos(3*gamma)+.00148*Math.sin(3*gamma)
    const h=((clock*60+eq+4*at.lon)/4-180)*rad, lat=at.lat*rad
    return clamp(Math.sin(lat)*Math.sin(dec)+Math.cos(lat)*Math.cos(dec)*Math.cos(h),-1,1)
  }
  function elevation(t,at) {return Math.asin(solarVertical(t,at))/rad}
  const eventLine=Math.sin(-.833*rad)
  const samples=144
  function smoothDay(values,startSlope,endSlope) {
    // Clamped cubic spline of the whole day. Shared second derivatives at every
    // knot make the silhouette C2 throughout; the horizon is not a knot or branch.
    const h=100/(values.length-1),n=values.length-1
    const c=Array(n+1).fill(0),s=Array(n+1).fill(0)
    const delta=i=>(values[i+1]-values[i])/h
    c[0]=.5;s[0]=3*(delta(0)-startSlope)/h
    for(let i=1;i<=n;i++){
      const k=i===n?2:4, q=k-c[i-1]
      c[i]=i===n?0:1/q
      const bend=i===n?endSlope-delta(i-1):delta(i)-delta(i-1)
      s[i]=(6*bend/h-s[i-1])/q
    }
    for(let i=n-1;i>=0;i--)s[i]-=c[i]*s[i+1]
    const parts=values.slice(1).map((v,i)=>{
      const a=values[i],d=delta(i)
      return [a,a+h*(d-h*(2*s[i]+s[i+1])/6)/3,v-h*(d+h*(s[i]+2*s[i+1])/6)/3,v]
    })
    const pt=(x,y)=>x.toFixed(7)+' '+y.toFixed(7)
    let path='M'+pt(0,values[0])
    parts.forEach(([,ya,yb,y1],i)=>{path+=' C'+pt((i+1/3)*h,ya)+' '+pt((i+2/3)*h,yb)+' '+pt((i+1)*h,y1)})
    function at(x) {
      const offset=clamp(x,0,100)/h,i=Math.min(n-1,Math.floor(offset)),t=offset-i,u=1-t
      const [a,b,c,d]=parts[i]
      return a*u*u*u+3*b*u*u*t+3*c*u*t*t+d*t*t*t
    }
    return {path,at}
  }
  function sunChart(now,at) {
    const civil=h=>+new Date(now.getFullYear(),now.getMonth(),now.getDate(),h)
    const begin=civil(0),end=civil(24),span=end-begin
    const x=t=>100*(+t-begin)/span
    const vertical=t=>solarVertical(t,at)-eventLine
    const points=Array.from({length:samples+1},(_,i)=>vertical(begin+i*span/samples))
    const high=Math.max(.06,...points),low=Math.max(.06,...points.map(p=>-p))
    // A single affine scale of physical vertical height for every instant. One
    // height unit has exactly the same visual size by day and night, even at 0.
    const scale=Math.min(51/high,34/low),horizon=61
    const y=v=>horizon-scale*v, value=t=>y(vertical(t))
    const slope=t=>(value(t+30000)-value(t-30000))/(x(t+30000)-x(t-30000))
    const curve=smoothDay(points.map(y),slope(begin),slope(end))
    const events={rise:null,set:null}
    let a=curve.at(0)-horizon
    for(let i=1;i<=samples;i++){
      const b=curve.at(i*100/samples)-horizon
      if((a>0&&b<=0)||(a<=0&&b>0)){
        let l=(i-1)*100/samples,r=i*100/samples
        for(let n=0;n<24;n++){const mid=(l+r)/2;if((curve.at(mid)>horizon)===(a>0))l=mid;else r=mid}
        const eventDate=new Date(Math.round((begin+(r+l)*span/200)/60000)*60000)
        const key=a>0?'rise':'set'
        if(events[key]===null)events[key]=eventDate.getHours()*60+eventDate.getMinutes()
      }
      a=b
    }
    return {path:curve.path,at:curve.at,x,events,ticks:[0,6,12,18,24].map(h=>x(civil(h))),horizon}
  }
  function currentSun(now,plot) {
    const x=clamp(plot.x(now),0,100),y=plot.at(x)
    return {x,y,day:y<=plot.horizon}
  }
  function rainDropCount(hour) {
    const v=Math.max(0,hour?.rain||0)+Math.max(0,hour?.showers||0)
    return !v?14:v<.18?12:v<.65?18:26
  }
  function weatherClass(hour,air) {
    const n=hour.code
    const rain=Number.isFinite(hour.rain)&&hour.rain>=.05 || Number.isFinite(hour.showers)&&hour.showers>=.05
    const snow=Number.isFinite(hour.snow)&&hour.snow>=.02
    if (n===96||n===99) return ['hail','雷暴伴冰雹']
    if (n===95) return ['storm',rain?'雷阵雨':'雷暴']
    if (n===66||n===67||n===56||n===57) return ['rain','冻雨']
    if (rain&&snow) return ['mix','雨夹雪（估算）']
    if (n===75||n===86) return ['snow-heavy','大雪']
    if ([71,73,77,85].includes(n)) return ['snow',n===85?'阵雪':'雪']
    if ([51,53,55,61,63,65,80,81,82].includes(n)) return ['rain',[80,81,82].includes(n)?'阵雨':n===65?'大雨':'雨']
    if (n===45||n===48) return ['fog',n===48?'冻雾':'雾']
    if ([0,1,2,3].includes(n)&&air&&Math.abs(air.t-hour.t)<=7200&&air.pm>=35&&
        Number.isFinite(hour.visibility)&&hour.visibility<=8000&&Number.isFinite(hour.humidity)&&hour.humidity<80) return ['haze','疑似霾']
    if ([1,2,3].includes(n)) return ['cloud',n===3?'阴':n===2?'多云':'少云']
    if (n===0) return [hour.day?'clear':'clear-night','晴']
    return ['unknown','暂无可用天气类型']
  }
  const weatherKeys=['temperature_2m','weather_code','is_day','rain','showers','snowfall','visibility','relative_humidity_2m']
  function readWeatherRow(row) {
    const t=number(row?.time), temp=number(row?.temperature_2m), code=number(row?.weather_code)
    if (t===null||t<946684800||t>4133980800||temp===null||Math.abs(temp)>100||code===null||code<0||code>99) return null
    return {t,temp,code,day:number(row.is_day)===1,rain:number(row.rain),showers:number(row.showers),snow:number(row.snowfall),visibility:number(row.visibility),humidity:number(row.relative_humidity_2m)}
  }
  function forecast(payload,airPayload,received) {
    const current=readWeatherRow(payload?.current), h=payload?.hourly, rows=[]
    for(let i=0;i<(Array.isArray(h?.time)?Math.min(72,h.time.length):0);i++){
      const row={time:h.time[i]}
      for (const k of weatherKeys) row[k]=h[k]?.[i]
      const parsed=readWeatherRow(row)
      if(parsed)rows.push(parsed)
    }
    const aq=airPayload?.current, time=number(aq?.time), pm=number(aq?.pm2_5)
    return current||rows.length?{received,current,rows,air:time!==null&&pm!==null&&pm>=0?{t:time,pm}:null}:null
  }
  function slot(data,now) {
    const time=now.getTime()/1000
    if(data?.current&&Math.abs(time-data.current.t)<35*60&&keyOf(now)===keyOf(new Date(data.current.t*1000)))return data.current
    const row=data?.rows?.reduce((best,cur)=>cur.t<=time&&(!best||cur.t>best.t)?cur:best,null)
    return row&&time-row.t<2*3600?row:null
  }
  const api=Object.freeze({number,clamp,keyOf,labelOf,clean,place,zonePlace,elevation,sunChart,currentSun,rainDropCount,weatherClass,weatherKeys,forecast,slot})
  if(typeof module!=='undefined'&&module.exports)module.exports=api
  else root.RikaDailySkyModel=api
})(typeof window!=='undefined'?window:globalThis)

