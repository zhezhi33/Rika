'use strict';
// Standalone offline design overlay; does not fetch weather or alter recommendation data.
(() => {
  const root=document.documentElement, motion=matchMedia('(prefers-reduced-motion: reduce)'), contrast=matchMedia('(forced-colors: active)');
  const TAU=2*Math.PI, min=Math.min, max=Math.max, clamp=(x,a=0,b=1)=>min(b,max(a,x));
  const mix=(a,b,t)=>a+(b-a)*t, smooth=(a,b,x)=>{const t=clamp((x-a)/(b-a));return t*t*(3-2*t)};
  const theme=()=>/^(paper|mist)$/.test(root.dataset.theme||'')?'light':'dark';
  const rng=seed=>()=>{seed=(seed+0x6d2b79f5)|0;let t=Math.imul(seed^(seed>>>15),seed|1);t^=t+Math.imul(t^(t>>>7),t|61);return ((t^(t>>>14))>>>0)/4294967296};
  const tiles=new Map(), usable=new Set(['rain','storm','cloud','clear','clear-night','fog','haze','snow','snow-heavy']);
  const basin=(x,y,sx,sy)=>Math.exp(-((x/sx)**2+(y/sy)**2));
  const make=(w,h)=>Object.assign(document.createElement('canvas'),{width:w,height:h});
  function noise(ix,iy,seed) {
    let v=Math.imul(ix,0x1e35a7bd)^Math.imul(iy,0x3d256a19)^seed;
    v=Math.imul(v^(v>>>16),0x45d9f3b); return ((v^(v>>>16))>>>0)/4294967295;
  }
  function grain(x,y,s) {
    const ix=Math.floor(x),iy=Math.floor(y),dx=x-ix,dy=y-iy,u=dx*dx*(3-2*dx),v=dy*dy*(3-2*dy);
    return mix(mix(noise(ix,iy,s),noise(ix+1,iy,s),u),mix(noise(ix,iy+1,s),noise(ix+1,iy+1,s),u),v);
  }
  function fb(x,y,s){
    return grain(x,y,s)*.5+grain(x*2.04+9,y*2.04+7,s)*.26+
        grain(x*4.06+2,y*4.06-4,s)*.14+grain(x*8.15-9,y*8.15+6,s)*.07+
        grain(x*16.25+6,y*16.25+3,s)*.03;
  }
  const bands={
    rain:[[67,89,109],[38,58,77],[146,168,181],[194,208,213],.63],
    storm:[[56,68,84],[27,40,56],[118,142,162],[165,177,186],.78],
    cloud:[[91,119,144],[54,73,101],[164,192,214],[202,214,225],.52],
    fog:[[128,146,154],[71,88,99],[185,202,205],[213,221,220],.48],
    snow:[[73,91,109],[35,52,73],[175,196,208],[219,228,232],.58],
    'snow-heavy':[[65,84,106],[33,51,70],[162,187,208],[212,226,235],.66],
    haze:[[158,143,126],[86,78,73],[216,185,153],[221,201,181],.48],
    clear:[[154,122,87],[76,72,92],[229,174,106],[249,220,175],.58],
    'clear-night':[[53,71,118],[30,38,78],[122,154,200],[189,199,227],.52]
  };
  function skyArt(kind,tone){
    const key=kind+tone; if(tiles.has(key))return tiles.get(key);
    const w=420,h=140,c=make(w,h),ctx=c.getContext('2d'),img=ctx.createImageData(w,h);
    const foil=make(w,h),lctx=foil.getContext('2d'),light=lctx.createImageData(w,h);
    const isLight=tone==='light',p=bands[kind],rainy=kind==='rain'||kind==='storm';
    const dense=kind==='storm'?1:kind==='rain'?.8:kind==='cloud'?.64:kind==='clear'?.28:.43;
    for(let iy=0,i=0;iy<h;iy++) for(let ix=0;ix<w;ix++,i+=4){
      const x=ix/(w-1),y=iy/(h-1),w1=fb(x*5.6,y*2.8,776),w2=fb(x*3.0+37,y*2.4,510);
      const n=fb(x*6.5+w2*.75,y*2.5+w1*.72,1399);
      const mid=fb(x*4.4+6,y*2.6+2.9,622)-y*.21;
      const cap=smooth(.36,.74,n+dense*(.20-y*.26));
      const lightEdge=smooth(.04,.22,cap-mid+.02)*(1-y*.67);
      const body=clamp(.58*cap+.26*smooth(.32,.71,mid));
      const aperture=basin(x-.62,y-.36,.52,.66);
      const amber=kind==='clear'?basin(x-.64,y-.25,.43,.68)*.65:0;
      const darkAlpha=p[4]*(.68+.30*body)*(.78+.22*aperture), alpha=(isLight?darkAlpha*.63:darkAlpha);
      for(let k=0;k<3;k++){
        const low=isLight?p[2][k]:p[0][k],high=isLight?p[3][k]:p[1][k],sand=[255,208,143][k];
        const shade=isLight?mix(high,low,clamp(y*.24+body*.71)):mix(low,high,clamp(y*.50+body*.52));
        img.data[i+k]=mix(shade,sand,amber*.68)+lightEdge*(isLight?11:15);
        light.data[i+k]=[208,226,249][k];
      }
      img.data[i+3]=255*alpha;
      // The flash is optically caught by clouds; the original cloud detail is its matte.
      const reach=basin(x-.69,y-.15,.31,.36),secondary=basin(x-.59,y-.19,.51,.55);
      light.data[i+3]=255*(reach*.72+secondary*.28)*(.33+.55*body+.12*lightEdge)*(rainy?1:.40);
    }
    ctx.putImageData(img,0,0);lctx.putImageData(light,0,0);
    const out={base:c,light:foil};tiles.set(key,out);return out;
  }

  function poly(a,b,spread,r,level){
    if(!level)return [a,b];
    const dx=b.x-a.x,dy=b.y-a.y,len=Math.hypot(dx,dy)||1,t=.40+r()*.19, n=(r()-.5)*spread;
    const m={x:mix(a.x,b.x,t)+n*dy/len,y:mix(a.y,b.y,t)-n*dx/len};
    return poly(a,m,spread*.64,r,level-1).slice(0,-1).concat(poly(m,b,spread*.60,r,level-1));
  }
  function segmented(c,line,strong,color,alpha){
    c.strokeStyle=color;c.globalAlpha=alpha;c.lineCap='round';
    const n=line.length-1;
    for(let i=0;i<n;i++){
      const t=i/max(1,n-1),edge=smooth(0,.21,t)*(1-smooth(.72,1,t)),jag=.91+((i*37)%7)/29;
      c.lineWidth=(.16+strong*(1-.82*t)*edge)*jag;
      c.beginPath();c.moveTo(line[i].x,line[i].y);c.lineTo(line[i+1].x,line[i+1].y);c.stroke();
    }
  }
  function lightning(w,h,r){
    const sx=w*(.715+r()*.05),ey=h*(.77+r()*.12),lean=-1;
    const main=poly({x:sx,y:h*.015},{x:sx+lean*h*(.27+r()*.16),y:ey},h*.38,r,5);
    const limbs=[];
    for(let i=0;i<3;i++){
      const at=main[6+7*i+(r()*4|0)],s=i===1?-lean:lean;
      limbs.push(poly(at,{x:at.x+s*h*(.12+r()*.23),y:min(h*.80,at.y+h*(.13+r()*.21))},h*.16,r,4));
    }
    const plume=make(w,h),line=make(w,h),pw=plume.getContext('2d'),cl=line.getContext('2d');
    const glow=(path,radius,alpha)=>{pw.shadowColor='#bcdcff';pw.shadowBlur=radius;segmented(pw,path,1.6,'#b5d9ff',alpha)};
    glow(main,24,.67); glow(main,8.5,.48);
    for(const p of limbs)glow(p,9,.28);
    function softenedTips(ctx) {
      const b=ctx.createLinearGradient(0,0,0,h);b.addColorStop(0,'transparent');b.addColorStop(.13,'#0007');
      b.addColorStop(.26,'#000');b.addColorStop(.70,'#000e');b.addColorStop(.87,'transparent');
      ctx.globalAlpha=1;ctx.globalCompositeOperation='destination-in';ctx.fillStyle=b;ctx.fillRect(0,0,w,h);
      ctx.globalCompositeOperation='source-over';
    }
    segmented(cl,main,2.70,'#f7faff',.99);
    for(const p of limbs)segmented(cl,p,.87,'#e4ebff',.72);
    softenedTips(cl);softenedTips(pw);
    return {plume,line,sx};
  }

  // Artist-authored short impact cycle, pre-rendered once. The crown and rebound each
  // receive light from above and only travel a few CSS pixels above the existing glass rim.
  function dropsAtlas(tone){
    const key='impacts:'+tone;if(tiles.has(key))return tiles.get(key);
    const atlas=[];const colors=tone==='light'?['#47657a','#eaf4fa']:['#829eb7','#e2f0f8'];
    for(let v=0;v<3;v++){
      const random=rng(911+v*203),shape=Array.from({length:5},(_x,i)=>({dx:(i-2)*(.64+random()*.55),up:.48+random()*.67,s:.54+random()*.43}));
      const forms=[];
      for(let f=0;f<10;f++){
        const t=f/10,life=(1-t)**1.32,c=make(64,34),z=c.getContext('2d');
        z.scale(3,3);z.translate(10.66,9);
        const rimWidth=2+5.6*t;
        z.strokeStyle=colors[0];z.globalAlpha=.21*life;z.lineWidth=.6;z.beginPath();
        z.ellipse(0,0,rimWidth,.27+.25*t,0,Math.PI,TAU);z.stroke();
        z.strokeStyle=colors[1];z.globalAlpha=.72*life;z.lineWidth=.43;z.beginPath();
        z.moveTo(-rimWidth+.7,-.4);z.quadraticCurveTo(-rimWidth*.58,-1.65*life,-rimWidth*.20,-.32);
        z.quadraticCurveTo(.36,-1.53*life,rimWidth*.39,-.54);z.quadraticCurveTo(rimWidth*.67,-1.23*life,rimWidth-.7,-.35);z.stroke();
        for(const s of shape){
          const u=clamp((t-.08)*1.04),y=-.42-3.5*s.up*4*u*(1-u),x=s.dx*(.62+4.4*u);
          z.fillStyle=colors[1];z.globalAlpha=.87*life;
          z.beginPath();z.ellipse(x,y,.26*s.s,.37*s.s,s.dx*.25,0,TAU);z.fill();
          z.fillStyle=colors[0];z.globalAlpha=.25*life;z.beginPath();z.ellipse(x+.13,y+.15,.28*s.s,.21*s.s,0,0,TAU);z.fill();
        }
        forms.push(c);
      }
      atlas.push(forms);
    }
    tiles.set(key,atlas);return atlas;
  }
  function rainBrushes(tone){
    const key='drops:'+tone;if(tiles.has(key))return tiles.get(key);
    const colors=tone==='light'?['#526e86','#a1bccc']:['#657487','#d2e4f1'];
    const all=[];
    for(let i=0;i<7;i++) {
      const c=make(16,64),z=c.getContext('2d'),g=z.createLinearGradient(0,0,0,64);
      g.addColorStop(0,'transparent');g.addColorStop(.25,colors[0]+'10');g.addColorStop(.62,colors[0]+'94'); g.addColorStop(.80,colors[1]+'a6');
      g.addColorStop(.90,colors[1]);g.addColorStop(.98,colors[1]+'a0');g.addColorStop(1,'transparent');
      z.fillStyle=g;
      z.beginPath();z.moveTo(8,2);z.bezierCurveTo(7,18,1+i*.46,51,8,63);z.bezierCurveTo(10+i*.39,61,13,51,8,2);z.fill();
      all.push(c);
    }
    tiles.set(key,all);return all;
  }

  const preview=!!window.__rikaWeatherCapture, debug=preview||!!window.__rikaWeatherTest, allowed=()=>!contrast.matches;
  let scene,frameId=0,timer=0,last=0, visible=true;
  function mediaActive() {
    return allowed()&&!motion.matches&&!document.hidden&&root.dataset.rikaPresentation!=='hidden'&&visible&&scene?.hero.isConnected;
  }
  function resetDrop(s,first=false){
    const r=s.rand,depth=r()**.8,v=90+depth*295+r()*62;
    const y=first?r()*(s.h+42)-42:-8-r()*44, rear=s.maps?.back, guided=!!(rear&&s.rear&&!first&&r()<.066),
      vx=-(v*(.13+depth*.10)+r()*20);
    const land=s.rear?s.rear.x+s.rear.w*(.49+r()*.45):0;
    const x=guided?land-vx*(rear[Math.floor(land)]-y)/v:r()*(s.w+76)-26;
    return {x:Number.isFinite(x)?x:s.w*.90,y,v,depth,shape:r()*7|0,
      len:4.9+depth*18+r()*7,wide:.72+depth*1.52+r()*.36,alpha:.27+depth*.43+r()*.14,near:guided||r()<.56,forePocket:false,
      vx};
  }

  // Cache the uppermost opaque pixel of each digit; spaces and holes above ink stay open to the rain.
  const glyphProbe=make(1,1).getContext('2d',{willReadFrequently:true}), glyphs=new Map(), pocketShapes=new Map();
  const pocketProbe=make(1,1).getContext('2d');
  const makeTop=(n,f)=>{const y=new Float32Array(n).fill(Infinity);for(let x=0;x<n;x++)y[x]=f(x);return y};
  function liveBaseline(el,slot=el.parentElement){ let probe=slot.querySelector('.rika-snow-baseline');
    if(!probe){probe=document.createElement('i');probe.className='rika-snow-baseline';probe.setAttribute('aria-hidden','true');slot.append(probe);}
    return probe.getBoundingClientRect().top;
  }
  function digitTop(el, char=el.textContent.trim()) {
    const style=getComputedStyle(el), font=style.fontSize+' '+style.fontFamily;
    const weight=style.fontWeight||'700', key=weight+' '+font+' '+char;
    let data=glyphs.get(key);
    if(!data){
      const fontValue=weight+' '+font;
      glyphProbe.font=fontValue;const m=glyphProbe.measureText(char), xpad=Math.ceil(max(1,m.actualBoundingBoxLeft))+2,
        w=Math.ceil(xpad+max(m.width,m.actualBoundingBoxRight)+3),h=Math.ceil(m.fontBoundingBoxAscent+m.fontBoundingBoxDescent+4);
      if(!w||!h||!Number.isFinite(w+h))return null;
      glyphProbe.canvas.width=w;glyphProbe.canvas.height=h;
      glyphProbe.font=fontValue;glyphProbe.fillText(char,xpad,m.fontBoundingBoxAscent+2);
      const a=glyphProbe.getImageData(0,0,w,h).data;
      if(glyphs.size>=192)glyphs.clear();
      data={top:makeTop(w,x=>{for(let y=0;y<h;y++)if(a[(y*w+x)*4+3]>155)return y-(m.fontBoundingBoxAscent+2);return Infinity}),xpad,advance:m.width};
      glyphs.set(key,data);
    }
    return data;
  }

  function surfaces(s,t) {
    if(!s.falling)return;

    if(t-s.mapAt<100&&t>=s.mapAt)return;
    s.mapAt=t;
    const b=s.c.getBoundingClientRect();
    const makeMap=()=>new Float32Array(s.w).fill(Infinity);
    const digits=makeMap(), back=makeMap(), front=makeMap(), title=makeMap(), controls=makeMap();
    const place=(dest,profile,x,y,scale=1)=>{const end=min(dest.length,Math.ceil(x+profile.length*scale));
      for(let j=max(0,Math.floor(x));j<end;j++){
        const at=Math.floor((j+.5-x)/scale);
        if(at>=0&&at<profile.length)dest[j]=min(dest[j],y+profile[at]);
      }
    };

    if(s.wet) {
      for(const el of s.hero.querySelectorAll('.home-daily-clock-glyph')){
        const box=el.getBoundingClientRect(), profile=digitTop(el), baseline=liveBaseline(el)-b.top;
        if(profile&&box.width>0&&box.height>0){const spacing=parseFloat(getComputedStyle(el).letterSpacing)||0;const shift=Math.max(-1,Math.min(10,(box.width-spacing-profile.advance)*.5))+spacing*.48;
          place(digits,profile.top,box.left-b.left-profile.xpad+shift,baseline);}
      }
    }
    if(s.snow) {
      const tag=s.hero.querySelector('.home-daily-title'), node=tag?.firstChild;
      if(node?.nodeType===Node.TEXT_NODE){
        const line=liveBaseline(tag,tag)-b.top, range=document.createRange(); let offset=0;
        for(const c of node.data){
          range.setStart(node,offset);offset+=c.length;range.setEnd(node,offset);
          if(!c.trim())continue;
          const box=range.getBoundingClientRect(), g=digitTop(tag,c);
          if(g&&box.width)place(title,g.top,box.left-b.left-g.xpad+(box.width-g.advance)*.46,line+.50);
        }
      }
      for(const el of s.hero.querySelectorAll('.home-daily-acts button')){
        const box=el.getBoundingClientRect(), w=Math.round(box.width); if(w<8)continue;
        const radius=min(w*.5,box.height*.5,parseFloat(getComputedStyle(el).borderTopLeftRadius)||8);
        const silhouette=makeTop(w,x=>{const over=max(0,radius-x-.5,x+.5-(w-radius));return radius-Math.sqrt(max(0,radius**2-over**2));});
        place(controls,silhouette,box.left-b.left,box.top-b.top+.25);
      }
    }
    const mapPocket=(el,dest,path,h,fraction)=>{
      if(!el)return;
      const box=el.getBoundingClientRect(); if(!box.width||!box.height)return;
      if(!pocketShapes.has(path)){
        const shape=new Path2D(path);
        pocketShapes.set(path,makeTop(204,x=>{for(let j=0;j<=h;j++)if(pocketProbe.isPointInPath(shape,x+.5,j+.5))return j;return Infinity;}));
      }
      const ph=box.height*fraction;
      const y=box.bottom-b.top-ph;
      const top=pocketShapes.get(path);
      place(dest,Float32Array.from(top,k=>k*ph/h),box.left-b.left,y,box.width/204);
      if(dest===back&&s.wet){
        const inverse=new Path2D();inverse.rect(0,0,s.w,s.h);
        inverse.addPath(new Path2D(path),new DOMMatrix([box.width/204,0,0,ph/h,box.left-b.left,y]));
        s.folderClip=inverse;
      }
    };
    const a=s.hero.querySelector('.glass-folder .gf-back'), f=s.hero.querySelector('.glass-folder .gf-front');
    const rear=getComputedStyle(a||s.hero).clipPath.match(/^path\("(.+)"\)$/)?.[1]; if(debug){s.clipText=rear; s.backBox=a?.getBoundingClientRect().toJSON();}
    s.folderClip=null;
    if(rear)mapPocket(a,back,rear,134,1);
    const h=parseFloat(f?getComputedStyle(f).maskSize.split(' ')[1]:'100');
    mapPocket(f,front,'M 0 12 Q 0 0 12 0 L 72 0 Q 82 0 88 8 L 94 14 Q 98 18 106 18 L 192 18 Q 204 18 204 30 L 204 74 Q 204 86 192 86 L 12 86 Q 0 86 0 74 Z',86,Number.isFinite(h)?clamp(h/100,.50,1):1);
    const fb=a?.getBoundingClientRect();
    s.rear=fb?{x:fb.left-b.left,w:fb.width}:null;
    s.maps={digits,back,front,title,controls};
  }

  function collision(s,p,x0,y0,ground) {
    const dy=p.y-y0, dx=p.x-x0;
    if(dy<=0)return null;
    let hit=p.y>=ground?{a:clamp((ground-y0)/dy),where:'rim',y:ground,slope:0}:null;
    if(!s.maps||(!p.near&&p.depth<(s.snow?.42:.58)))return hit;
    const {digits,back,front,title,controls}=s.maps,lay=p.forePocket?'front':'back';
    const maps=s.snow?[[title,'title','title'],[controls,'controls','controls'],[p.forePocket?front:back,'folder',lay]]:[[digits,'clock','digits'],[p.forePocket?front:back,'folder',lay]];
    const count=max(2,Math.ceil(Math.abs(dx)*2.3),Math.ceil(dy*1.55));
    let prev=0;
    for(let i=1;i<=count;i++){
      const step=i/count, pos=Math.floor(x0+dx*step);
      if(pos>=0&&pos<s.w){
        for(const [profile,where,surface] of maps){
          const y=profile[pos]; if(!Number.isFinite(y)||y<0||y>=ground)continue;
          // Intersect the roof height during this step; do not treat the side wall as a roof.
          const time=(y-y0)/dy;
          if(time<prev-.012||time>step+.012||time<0||time>1)continue;
          const at=Math.floor(x0+dx*time);
          if(at<0||at>=s.w||Math.abs(profile[at]-y)>1.5)continue;
          const left=profile[max(0,at-2)],right=profile[min(s.w-1,at+2)];
          const slope=Number.isFinite(left+right)?clamp((right-left)/4,-.60,.60):0;
          const rearUnit=s.rear?(x0+dx*time-s.rear.x)/s.rear.w:-1;
          const ledge=surface==='back'&&rearUnit>.48&&rearUnit<.985;
          if(!hit||time<hit.a)hit={a:time,where,y,surface,ledge,slope};
        }
      }
      if(hit&&hit.a<=step)return hit;
      prev=step;
    }
    return hit;
  }
  function snowBrush(tone){
    const key='snowBrush:'+tone;if(tiles.has(key))return tiles.get(key);
    const c=make(18,18),z=c.getContext('2d'),g=z.createRadialGradient(9,9,.4,9,9,8.8);
    g.addColorStop(0,tone==='light'?'#fbfdff':'#fff');g.addColorStop(.44,tone==='light'?'#d3e1ef':'#d7edff');g.addColorStop(1,'#b3cdea00');
    z.fillStyle=g;z.fillRect(0,0,18,18);tiles.set(key,c);return c;
  }

  function settle(s,where,surface,x,y,depth) {
    if(where==='rim'||where==='clock')return false;
    const levels=s.snowDepth[surface], points=s.snowBuds[surface];
    const center=Math.floor(x), limit=where==='title'?1.20:where==='controls'?1.9:4.2;
    if(!levels||!points||center<0||center>=s.w||points.length>=207||levels[center]>=limit)return false;
    const radius=(where==='title'?.52:.78)+depth*(where==='title'?.47:.66);
    const stack=Math.min(limit-.13,levels[center]*.74);
    points.push({x,y:y-radius*.47-stack,rad:radius});
    const reach=where==='folder'?2:1;
    for(let j=max(0,center-reach);j<min(s.w,center+reach+1);j++){
      levels[j]=min(limit,levels[j]+(.52+depth*.85)*(1-Math.abs(j-center)/(reach+1)));
    }
    s.settled++;return true;
  }
  function paintLeftFolderSnow(z,s) {
    if(!s.snowBuds)return;
    for(const [surface,points] of Object.entries(s.snowBuds)){
      const title=surface==='title';
      for(const v of points){
        z.globalAlpha=title?.86:.96;
        z.fillStyle=s.tone==='light'?'#edf7ff':'#deedfa';
        z.beginPath();z.ellipse(v.x,v.y,v.rad*.95,v.rad*.69,-.19,0,TAU);z.fill();
        if(s.tone==='light'){
          z.globalAlpha=title?.25:.32;z.strokeStyle='#6d8295';z.lineWidth=.39;z.stroke();
        }
      }
    }
    z.globalAlpha=1;
  }
  function flake(s,first=false){
    const r=s.rand, depth=r()**.76, v=28+depth*56+r()*18;
    const x=r()*s.w,y=first?r()*s.h:-3-r()*26;
    return {x,y,v,vx:-8-depth*13,depth,len:1.45+depth*3.55,alpha:.35+depth*.56,phase:r()*TAU,near:r()<.72,forePocket:r()<.21};
  }
  const wetLimit=122,impactLimit=46;
  function size(s){
    let w=s.c.clientWidth,h=s.c.clientHeight;
    if(!w||!h)return;
    const dpr=min(devicePixelRatio||1,1.25),fw=max(1,Math.round(w*dpr)),fh=max(1,Math.round(h*dpr));
    if(s.particles&&s.w===w&&s.h===h&&s.dpr===dpr&&s.tone===theme())return;
    s.w=w;s.h=h;s.dpr=dpr;s.c.width=fw;s.c.height=fh;s.tone=theme();
    s.context.setTransform(fw/w,0,0,fh/h,0,0);
    if(s.fx){s.fx.width=fw;s.fx.height=fh;s.fore.setTransform(fw/w,0,0,fh/h,0,0);}
    s.maps=null;s.mapAt=-Infinity;s.rear=null;s.folderClip=null;
    s.palette=skyArt(s.kind,s.tone);s.atlas=dropsAtlas(s.tone);s.streak=rainBrushes(s.tone);
    const count=s.wet?Math.min(wetLimit,Math.round(Math.max(31,w/15.7)*s.density)):s.snow?Math.min(142,Math.round(Math.max(42,w/14.8)*(s.kind==='snow-heavy'?1.57:1.04))):0;
    s.particles=Array.from({length:count},()=>s.snow?flake(s,true):resetDrop(s,true));s.splashes=[];
    if(s.snow){s.snowBrush=snowBrush(s.tone);const zones=['back','front','title','controls'];s.snowBuds=Object.fromEntries(zones.map(k=>[k,[]]));s.snowDepth=Object.fromEntries(zones.map(k=>[k,new Float32Array(w)]));}
    s.bolt=null;s.at=-1000;s.dirty=true;
  }
  function advance(s,t) {
    const delta=clamp((t-s.tick)/1000,0,.07); s.tick=t;
    if(!delta)return;
    const ground=s.h-2.25;
    if(s.falling)surfaces(s,t);
    for(let i=0;i<s.particles.length;i++){
      const p=s.particles[i],previousY=p.y,previousX=p.x;
      p.y+=p.v*delta;p.x+=(p.vx+(s.snow?Math.sin(t*.0023+p.phase)*(8+p.depth*13):0))*delta;
      const landed=collision(s,p,previousX,previousY,ground);
      if(landed){
        const {a,where,y,surface,ledge,slope}=landed,x=mix(previousX,p.x,a),rim=where==='rim';
        if(s.snow){if(x>5&&x<s.w-5&&settle(s,where,surface,x,y,p.depth)){s.hit++;s.hits[where]++;if(ledge)s.ledgeHits++;}}
        else if(x>9&&x<s.w-9&&s.splashes.length<impactLimit&&s.rand()<(ledge?.77:rim?.24:.59)+p.depth*.2&&(!ledge||!s.splashes.some(k=>k.ledge&&t-k.t<85&&Math.abs(k.x-x)<8))){
          s.splashes.push({x,y,where,surface,ledge,slope,t:t-(1-a)*delta*1000,kind:s.rand()*3|0,
            span:(ledge?108:rim?120:115)+p.depth*54+s.rand()*26,scale:(rim?.68:.72)+p.depth*.52,a:.50+p.depth*.39,drift:p.vx/p.v});
          s.hit++;s.hits[where]++;if(ledge)s.ledgeHits++;
        }
        s.particles[i]=s.snow?flake(s):resetDrop(s);
      } else if(p.x<-24) s.particles[i]=s.snow?flake(s):resetDrop(s);
    }
    s.splashes=s.splashes.filter(q=>t-q.t<q.span);
  }
  function render(s,t,staticOnly=false){
    if(!s.w||!s.palette)return;
    const {w,h,context:z}=s;z.clearRect(0,0,w,h);z.globalCompositeOperation='source-over';z.globalAlpha=1;
    const fore=s.fore||z;
    if(s.fore){fore.clearRect(0,0,w,h);fore.globalAlpha=1;}
    z.drawImage(s.palette.base,0,0,w,h);
    if(staticOnly)return;
    const ms=t-s.at,e=s.bolt&&ms>=0&&ms<660?ms:-1;
    const light=e<0?0:e<47?smooth(0,36,e)*.57:.57*Math.exp(-(e-47)/152);
    if(light>.004) {
      z.globalAlpha=light*(s.tone==='light'?.57:1);
      z.drawImage(s.palette.light,0,0,w,h);
      z.globalAlpha=light*.68;z.drawImage(s.bolt.plume,0,0,w,h);
    }
    if(e>=0&&e<275){
      z.globalAlpha=smooth(0,25,e)*(1-smooth(55,235,e))*.96;
      z.drawImage(s.bolt.line,0,0,w,h);
    }
    if(s.wet&&s.folderClip){fore.save();fore.clip(s.folderClip,'evenodd');}
    for(const p of s.particles){
      const side=smooth(2,46,p.x)*(1-smooth(w-38,w-2,p.x));
      if(side<=0||p.y<0)continue;
      const canvas=s.wet||p.near?fore:z;
      canvas.globalAlpha=side*min(.89,p.alpha*(1+light*1.85));
      if(s.snow){const size=p.len*(p.near?1.25:1);canvas.drawImage(s.snowBrush,p.x-size/2,p.y-size,size,size);continue;}
      canvas.save();canvas.translate(p.x,p.y);canvas.rotate(Math.atan2(-p.vx,p.v));
      canvas.drawImage(s.streak[p.shape],-p.wide/2,-p.len,p.wide,p.len);canvas.restore();
    }

    for(const p of s.splashes){
      const u=clamp((t-p.t)/p.span), pulse=(1-u)**1.9;
      if(u<=0||u>=1)continue;
      fore.save();fore.translate(p.x,p.y-.16);fore.rotate(Math.atan(p.slope)*.85);
      fore.strokeStyle=s.tone==='light'?'#879eaf':'#bfdfef';
      fore.fillStyle=s.tone==='light'?'#d6edf2':'#d5eff9';
      // A short broken pin-light and 2–4 uneven rebound droplets, no repeating white ring.
      foreachSpark: for(let i=0;i<2+(p.kind===2?2:1);i++){
        const offset=(-1.25+i*.91+(p.kind-1)*.22)*p.scale;
        const life=clamp((u-i*.065)/(1-i*.065));
        if(!life||life>.83)continue foreachSpark;
        const x=offset*(.55+life*6)+p.drift*life*4.5;
        const y=-(1.35+(i*7+p.kind*3)%5*.47)*p.scale*4*life*(1-life)-.28;
        fore.globalAlpha=p.a*pulse*(i===1?.92:.70);
        fore.beginPath();fore.ellipse(x,y,.30+p.scale*.15,.23+p.scale*.21,-.35,0,TAU);fore.fill();
      }
      if(u<.57){
        fore.globalAlpha=p.a*pulse*.62;
        fore.lineWidth=.62;fore.lineCap='round';fore.beginPath();fore.moveTo(-1.15-p.scale*u*2,-.45);fore.lineTo(.72+p.scale*u*2,-.37);fore.stroke();
      }
      fore.restore();
    }
    if(s.wet&&s.folderClip)fore.restore();
    if(s.snow)paintLeftFolderSnow(fore,s);
    z.globalAlpha=fore.globalAlpha=1;
  }
  function strike(s,t){s.bolt=lightning(s.w,s.h,s.rand);s.at=t;s.slots++}
  const now=()=>performance.now();
  function halt(){ if(frameId)cancelAnimationFrame(frameId); if(timer)clearTimeout(timer);frameId=timer=last=0;if(scene)scene.tick=0 }
  function schedule() {
    const s=scene;if(!s||preview||!mediaActive()||frameId||timer)return;
    const t=now();
    if(s.falling||s.storm&&(t-s.at<700||s.next<=t)||s.dirty)frameId=requestAnimationFrame(cycle);
    else if(s.storm)timer=setTimeout(()=>{timer=0;schedule()},max(25,s.next-t));
  }
  function cycle(t){
    frameId=0;const s=scene;if(!s||!mediaActive()||preview)return;
    if(t-last>=32.0){
      if(s.storm&&t>=s.next&&s.w&&s.h){strike(s,t);s.next=t+7900+s.rand()*7800;}
      if(!s.tick)s.tick=t;
      advance(s,t);render(s,t);last=t;s.dirty=false;s.renders++;
    }
    // Finish with a normal frame when the flash has fully faded, even in dry conditions.
    if(s.storm&&s.at>0&&t-s.at>=660&&t-s.at<780&&!s.wet){render(s,t);s.at=-1000;}
    schedule();
  }
  function stateChanged(){
    const s=scene;if(!s)return;halt();size(s);
    s.splashes=[];s.bolt=null;s.at=-1000;s.dirty=true;s.next=now()+3600+s.rand()*3800;
    s.c.hidden=!allowed(); if(s.fx)s.fx.hidden=!allowed();
    if(allowed())render(s,now(),!mediaActive()||preview);
    schedule();
  }
  function release(){
    if(!scene)return;halt();scene.resize.disconnect();scene.watch.disconnect();scene.c.remove();scene.fx?.remove();
    scene.layer.removeAttribute('data-rika-weather-replaced');scene=null;
  }
  const onChange=()=>stateChanged();
  motion.addEventListener('change',onChange);contrast.addEventListener('change',onChange);document.addEventListener('visibilitychange',onChange);
  new MutationObserver(()=>{if(scene&&!scene.hero.isConnected)release();else if(scene)stateChanged()})
    .observe(root,{attributes:true,attributeFilter:['data-theme','data-rika-presentation']});
  function sync(hero,layer){
    const kind=layer?.dataset.skyType;
    if(!hero||!usable.has(kind)){release();return;}
    if(scene?.hero===hero&&scene.layer===layer)return;
    release();
    const c=document.createElement('canvas');c.className='rika-weather-paper';c.setAttribute('aria-hidden','true');
    const context=c.getContext('2d');if(!context)return;
    const wet=kind==='rain'||layer.dataset.rikaWet==='yes',storm=kind==='storm',snow=kind==='snow'||kind==='snow-heavy',falling=wet||snow;
    const intensity=clamp(Number(layer.dataset.rikaRain)||.33),density=.68+intensity*.85;
    const rand=rng(preview?64222+(storm?4:0)+(wet?57:0):Math.random()*2**32|0);
    const fx=falling?document.createElement("canvas"):null, fore=fx?.getContext("2d");
    if(fx){fx.className="rika-weather-paper rika-weather-impact";fx.setAttribute("aria-hidden","true");hero.append(fx);}
    const s={c,context,fx,fore,hero,layer,kind,wet,storm,snow,falling,density,rand,at:-1000,next:0,tick:0,hit:0,hits:{rim:0,clock:0,folder:0,title:0,controls:0},settled:0,ledgeHits:0,slots:0,renders:0,dpr:0};
    s.resize=new ResizeObserver(()=>{size(s);render(s,now(),!mediaActive()||preview);schedule()});
    s.watch=new IntersectionObserver(([e])=>{
      const next=e.isIntersecting;if(visible===next)return;visible=next;if(scene===s)stateChanged();
    });
    visible=!!hero.getClientRects().length;
    layer.dataset.rikaWeatherReplaced='';
    hero.prepend(c);scene=s;s.resize.observe(hero);s.watch.observe(hero);stateChanged();
  }
  const api={sync};

  if(debug)api.probe=()=>{
    const s=scene, f=s?.fore, rear=s?.rear;
    if(!s?.wet||!rear||!f||!s.folderClip)return null;
    const sx=f.canvas.width/s.w,sy=f.canvas.height/s.h;
    const xa=Math.ceil((rear.x+6)*sx),xb=Math.floor((rear.x+rear.w-6)*sx);
    const ystop=Math.floor((s.backBox.bottom-s.c.getBoundingClientRect().top-10)*sy);
    const xwidth=xb-xa, sample=f.getImageData(xa,0,xwidth,ystop).data;
    let inside=0,above=0;
    for(let x=0;x<xwidth;x++){
      const roof=s.maps.back[Math.floor((x+xa)/sx)], roofPx=Math.ceil(roof*sy);
      for(let y=max(0,roofPx-11);y<ystop;y++){
        const a=sample[(y*xwidth+x)*4+3];
        if(y>roofPx+3&&a>9)inside++;
        if(y<=roofPx+1&&a>20)above++;
      }
    }
    return {inside,above};
  };
  if(debug)api.inspect=(at,force=false)=>{
    const s=scene;if(!s)return null;
    if(!s.particles)size(s);
    if(at!=null&&s.w&&s.particles){
      if(force&&s.storm&&mediaActive())strike(s,at);
      if(!s.tick)s.tick=at-33;
      if(mediaActive())advance(s,at);
      render(s,at,!mediaActive());
    }
    return {kind:s.kind,storm:s.storm,wet:s.wet,style:s.tone,size:[s.w,s.h],dpr:s.dpr,particles:s.particles.length,impacts:s.splashes.length,collisions:s.hit,
      hitTargets:{...s.hits}, rearShelf:s.ledgeHits,settledZones:s.snowBuds?Object.fromEntries(Object.entries(s.snowBuds).map(([k,v])=>[k,v.length])):null,clipped:!!s.folderClip,geom:{clip:s.clipText,box:s.backBox,rear:s.rear,back:s.rear&&Array.from([.1,.45,.53,.65,.80,.95],q=>s.maps.back[Math.floor(s.rear.x+s.rear.w*q)]),actual:s.splashes.filter(p=>p.ledge).slice(0,4).map(p=>[p.x,p.y])},snow:s.snow,settled:s.settled,safeRim:s.splashes.every(p=>p.where!=="rim"||Math.abs(p.y-(s.h-2.25))<.0001),pointer:s.fx?getComputedStyle(s.fx).pointerEvents:null,bolts:s.slots,flashAt:s.at,visible:mediaActive(),renders:s.renders,
      geometry:s.c.getBoundingClientRect().toJSON()};
  };
  window.RikaWeatherScene=Object.freeze(api);
})();
