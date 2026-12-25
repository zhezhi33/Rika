'use strict';
const fs=require('fs'),crypto=require('crypto'),assert=require('assert/strict'),path=require('path');
const hash=b=>crypto.createHash('sha256').update(b).digest('hex');
const before="04c59158ec5d9508a2fea6f5e4baad04afb16a4e5c1e1369effe736400f69fc9", after="1359c7dbf21707ee031cfe66bf6af5c0cac466c39c7a946d12f02ce6b3ba849d";
const edits=[
  [
    "window.addEventListener(\"resize\",zt,{passive:!0}),t.addEventListener(\"webglcontextlost\"",
    "window.addEventListener(\"resize\",zt,{passive:!0}),window.addEventListener(\"rika-sidebar-settled\",zt,{passive:!0}),t.addEventListener(\"webglcontextlost\""
  ],
  [
    "let Q=()=>{let D=/flex|grid/.test(T.display),N=[];for(let V of f.childNodes){",
    "let Q=()=>{let D=/flex|grid/.test(T.display),N=[],items=f.childNodes;if(f.id===\"neteaseTogetherContactList\"&&f.children.length>16&&f.clientHeight>0){let clip=f.getBoundingClientRect(),rows=f.children,first=0,last=rows.length;while(first<last){let mid=(first+last)>>1;if(rows[mid].getBoundingClientRect().bottom<clip.top-1)first=mid+1;else last=mid}last=first;while(last<rows.length&&rows[last].getBoundingClientRect().top<=clip.bottom+1)last++;items=Array.prototype.slice.call(rows,first,last)}for(let V of items){"
  ],
  [
    "function wS(){let t=document.createElement(\"canvas\"),e=t.getContext(\"webgl2\",{alpha:!0,premultipliedAlpha:!0,antialias:!1});",
    "function wS(){let t=document.createElement(\"canvas\"),dpr=Math.min(window.devicePixelRatio||1,2);t.width=Math.max(300,Math.ceil(460*dpr/64)*64),t.height=Math.max(150,Math.ceil(128*dpr/64)*64);let e=t.getContext(\"webgl2\",{alpha:!0,premultipliedAlpha:!0,antialias:!1});"
  ],
  [
    "(t.width<z||t.height<P)&&(t.width=Math.max(t.width,z),t.height=Math.max(t.height,P))",
    "(t.width<z&&(t.width=z),t.height<P&&(t.height=P))"
  ]
];
const file=process.argv[2]||path.join(__dirname,'../vendor/liquid-glass/liquid-glass.js');
const orig=fs.readFileSync(file);if(hash(orig)===after){console.log('Already patched');process.exit(0)}assert.equal(hash(orig),before,'Expected original known bundle');let source=orig.toString('utf8');for(const [a,b] of edits){assert.equal(source.split(a).length,2);source=source.replace(a,b)}assert.equal(hash(Buffer.from(source)),after);new(require('vm').Script)(source);fs.writeFileSync(file,source);console.log('RIKA 2.0.3 liquid-glass patch applied and verified');
