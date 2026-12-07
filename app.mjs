import * as pdfjs from './pdf.min.mjs';
import {unlock,crop,compose,combine,jpegOrientation} from './studio-pdf.mjs';

pdfjs.GlobalWorkerOptions.workerSrc=new URL('./pdf.worker.min.mjs',import.meta.url).href;
const app=document.querySelector('#app');
const notify=document.querySelector('#message');
const [unit,key]=location.hash.slice(1).split('.');
const units={ra:'RA',mi:'MI',sdi:'SDI',mts:'MTs',ma:'MA',smk:'SMK'};
let payload, edits={}, current, pending, photo, viewingOriginal=false, loaded, revision=0, stage;
let locked=false, msgTimer, cache, editedCache;
const create=(tag,text,css)=>{
  const e=document.createElement(tag);
  if(text!==undefined) e.textContent=text;
  if(css) e.className=css;
  return e;
};
function status(text){
  notify.textContent=text;
  clearTimeout(msgTimer);
  msgTimer=setTimeout(()=>notify.textContent='',5500);
}
function button(text,fn,css){
  const b=create('button',text,css);
  b.type='button';
  b.onclick=async()=>{try{await fn(b);}catch(error){status(error.message);}};
  return b;
}
function heading(label,subtitle){
  const hero=create('section',undefined,'hero'), copy=create('div');
  copy.append(create('div','KALENDER 2027','tag'),create('h1',label),create('p',subtitle,'muted'));
  hero.append(copy);
  app.append(hero);
}
function db(){
  cache ||= new Promise((ok,no)=>{
    const open=indexedDB.open('nh-calendar-pages-2027',1);
    open.onupgradeneeded=()=>open.result.createObjectStore('drafts');
    open.onsuccess=()=>ok(open.result);
    open.onerror=()=>no(Error('Penyimpanan browser tidak tersedia.'));
  });
  return cache;
}
async function store(mode,value){
  const database=await db();
  return new Promise((ok,no)=>{
    const trans=database.transaction('drafts',mode);
    const buckets=trans.objectStore('drafts');
    const req=mode==='readonly'?buckets.get(unit):buckets.put(value,unit);
    trans.oncomplete=()=>ok(req.result);
    trans.onabort=()=>no(Error('Draf tidak berhasil disimpan di perangkat ini.'));
    trans.onerror=()=>no(Error('Draf tidak berhasil disimpan di perangkat ini.'));
  });
}
async function result(){
  if (!editedCache) {
    editedCache=Object.keys(edits).length || unit!=='cover'?
      compose(payload.pdf,payload.meta,edits).catch(error=>{editedCache=undefined;throw error;}):payload.pdf;
  }
  return editedCache;
}
function download(bytes,name){
  const href=URL.createObjectURL(new Blob([bytes],{type:'application/pdf'}));
  const a=create('a');
  a.href=href;
  a.download=name;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(()=>URL.revokeObjectURL(href),60000);
}
function showEditor(){
  app.replaceChildren();
  heading(payload.meta.label,payload.meta.months+' · Editor kalender');
  const grid=create('div',undefined,'grid');
  const panel=create('section',undefined,'panel preview-panel');
  const tools=create('div',undefined,'preview-tools');
  tools.append(create('h2','Pratinjau halaman'),button(viewingOriginal?'Lihat draf':'Lihat asli',()=>{
    viewingOriginal=!viewingOriginal;
    showEditor();
  }));
  const paper=create('div',undefined,'paper');
  stage=create('canvas');
  stage.setAttribute('aria-label','Pratinjau halaman PDF '+payload.meta.label);
  paper.append(stage);
  if(!viewingOriginal){
    for(const frame of payload.meta.frames){
      const hit=button('',()=>choose(frame),'hit');
      hit.setAttribute('aria-label','Edit '+frame.label);
      const [x,y,w,h]=frame.box;
      Object.assign(hit.style,{left:100*x+'%',top:100*y+'%',width:100*w+'%',height:100*h+'%'});
      paper.append(hit);
    }
  }
  panel.append(tools,paper);
  const rail=create('section',undefined,'panel rail');
  rail.append(create('h2','Foto halaman'));
  const choices=create('div',undefined,'choices');
  const frames=[...payload.meta.frames,{id:'bg',label:'Foto latar',width:842.25,height:1190.25}];
  for(const frame of frames){
    const choice=button(frame.label,()=>choose(frame),'choice');
    if(edits[frame.id]) choice.append(create('small','Diubah'));
    choices.append(choice);
  }
  rail.append(choices);
  if(current) rail.append(showCrop(current));
  rail.append(create('p','Draf disimpan di browser ini. Unduh PDF lalu kirim file ke admin.','muted'),
    button('Unduh PDF unit',async(b)=>{
      if(pending) throw Error('Simpan atau tutup pengaturan foto dulu.');
      if(locked) return;
      b.disabled=true;
      try{download(await result(),'Kalender-NH-2027-'+payload.meta.label+'.pdf');}
      finally{b.disabled=false;}
    },'primary'));
  grid.append(panel,rail);
  app.append(grid);
  render(stage);
}
async function render(canvas){
  const stamp=++revision;
  let job;
  try {
    const docBytes=viewingOriginal||!Object.keys(edits).length?payload.pdf:await result();
    if(stamp!==revision) return;
    if(loaded && loaded.bytes===docBytes){
      canvas.width=loaded.canvas.width;
      canvas.height=loaded.canvas.height;
      canvas.getContext('2d').drawImage(loaded.canvas,0,0);
      return;
    }
    job=pdfjs.getDocument({data:docBytes.slice(),useSystemFonts:true,useWasm:false,isEvalSupported:false});
    const documentPdf=await job.promise;
    const page=await documentPdf.getPage(1);
    const vp=page.getViewport({scale:.95});
    if(stamp!==revision) return;
    canvas.width=Math.ceil(vp.width);
    canvas.height=Math.ceil(vp.height);
    await page.render({canvas,canvasContext:canvas.getContext('2d'),viewport:vp}).promise;
    if(stamp===revision) loaded={bytes:docBytes,canvas};
  } catch(error) {
    if(stamp===revision) status('Pratinjau gagal dimuat. '+error.message);
  } finally {await job?.destroy();}
}
async function choose(frame){
  if(locked) return;
  if(pending && !confirm('Tutup pengaturan foto tanpa menyimpan?')) return;
  photo?.close?.();
  photo=undefined;
  current=frame;
  pending=edits[frame.id]?{...edits[frame.id]}:undefined;
  if(pending) photo=await createImageBitmap(pending.file,{imageOrientation:'from-image'});
  showEditor();
  document.querySelector('.editor').scrollIntoView({block:'nearest'});
}
function showCrop(frame){
  const patch=create('section',undefined,'editor');
  patch.append(create('h3',frame.label));
  const file=create('input');
  file.type='file';
  file.accept='image/jpeg,image/png,image/webp';
  file.hidden=true;
  file.onchange=async()=>{
    if(!file.files[0]||locked) return;
    locked=true;
    try{
      const input=file.files[0];
      if(input.size>30*1024*1024) throw Error('Ukuran foto maksimal 30 MB.');
      const decoded=await createImageBitmap(input,{imageOrientation:'from-image'});
      if(decoded.width*decoded.height>60000000) {
        decoded.close();
        throw Error('Foto maksimal 60 megapiksel.');
      }
      const bytes=new Uint8Array(await input.arrayBuffer());
      const jpg=bytes[0]===255&&bytes[1]===216;
      const png=bytes[0]===137&&bytes[1]===80&&bytes[2]===78&&bytes[3]===71;
      let source=input;
      if(!jpg&&!png){
        const exportCanvas=create('canvas');
        exportCanvas.width=decoded.width;
        exportCanvas.height=decoded.height;
        exportCanvas.getContext('2d').drawImage(decoded,0,0);
        source=await new Promise(ok=>exportCanvas.toBlob(ok,'image/png'));
        if(!source) { decoded.close(); throw Error('Foto terlalu besar untuk browser ini. Coba JPG.'); }
      }
      photo?.close?.();
      photo=decoded;
      pending={file:source,kind:jpg?'jpeg':'png',orientation:jpg?jpegOrientation(bytes):1,
        width:decoded.width,height:decoded.height,zoom:1,x:0,y:0,opacity:.25};
      showEditor();
      document.querySelector('.editor').scrollIntoView({block:'nearest'});
    }catch(error){status(error.message||'Foto tidak dapat dibuka. Coba JPG, PNG, atau WebP.');}
    finally{locked=false;}
  };
  patch.append(file,button('Pilih foto',()=>file.click()));
  if(frame.id==='bg') patch.append(create('p','Latar terlihat di celah transparan desain asli.','muted'));
  if(pending&&photo) controls(patch,frame);
  const row=create('div',undefined,'actions');
  const save=button('Simpan draf',()=>commit({...edits,[frame.id]:pending}),'primary');
  save.disabled=!pending||!photo;
  row.append(save);
  if(edits[frame.id]) row.append(button('Pulihkan asli',()=>{
    const next={...edits};
    delete next[frame.id];
    return commit(next);
  }));
  row.append(button('Tutup',()=>{
    if(locked) return;
    photo?.close?.();
    pending=current=photo=undefined;
    showEditor();
  }));
  patch.append(row);
  return patch;
}
async function commit(next){
  if(locked) return;
  locked=true;
  try{
    await store('readwrite',next);
    edits=next;
    editedCache=undefined;
    photo?.close?.();
    pending=current=photo=undefined;
    viewingOriginal=false;
    showEditor();
    status('Draf tersimpan di perangkat ini.');
  } finally{locked=false;}
}
function controls(panel,{width,height,id}){
  const canvas=create('canvas',undefined,'crop');
  canvas.width=640;
  canvas.height=Math.round(640*height/width);
  canvas.style.width='min(100%, '+(52*canvas.width/canvas.height)+'vh)';
  canvas.setAttribute('aria-label','Crop foto');
  panel.append(canvas,create('p','Geser foto atau cubit dengan dua jari.','muted'));
  const context=canvas.getContext('2d');
  const fields=[];
  for(const [fieldId,label,min,max] of [['zoom','Zoom',1,5],['x','Posisi mendatar',-1,1],
    ['y','Posisi vertikal',-1,1],...(id==='bg'?[['opacity','Opasitas',0,1]]:[])]){
    const row=create('label',undefined,'field'), range=create('input'), output=create('output');
    Object.assign(range,{type:'range',min,max,step:.01,value:pending[fieldId]});
    range.oninput=()=>{pending[fieldId]=Number(range.value);paint();};
    row.append(create('span',label),range,output);
    panel.append(row);
    fields.push([fieldId,range,output]);
  }
  const scale=()=>crop(canvas.width,canvas.height,pending.width,pending.height,pending);
  function paint(){
    const v=scale();
    context.fillStyle='#fff';
    context.fillRect(0,0,canvas.width,canvas.height);
    context.globalAlpha=id==='bg'?pending.opacity:1;
    context.drawImage(photo,v.left,v.top,v.w,v.h);
    context.globalAlpha=1;
    for(const [k,r,o] of fields){
      r.value=pending[k];
      o.textContent=k==='zoom'?pending[k].toFixed(2)+'×':Math.round(pending[k]*100)+'%';
    }
  }
  const points=new Map(), clamp=(n,min,max)=>Math.min(max,Math.max(min,n));
  const distance=()=>{
    const [a,b]=points.values();
    return b?Math.hypot(a.x-b.x,a.y-b.y):0;
  };
  canvas.onpointerdown=e=>{
    if(points.size>=2) return;
    points.set(e.pointerId,{x:e.clientX,y:e.clientY});
    canvas.setPointerCapture(e.pointerId);
  };
  canvas.onpointermove=e=>{
    const old=points.get(e.pointerId);
    if(!old) return;
    const prior=distance();
    points.set(e.pointerId,{x:e.clientX,y:e.clientY});
    if(prior>0) pending.zoom=clamp(pending.zoom*distance()/prior,1,5);
    else{
      const r=canvas.getBoundingClientRect(),v=scale();
      if(v.w>canvas.width+1) pending.x=clamp(pending.x-2*(e.clientX-old.x)*canvas.width/r.width/(v.w-canvas.width),-1,1);
      if(v.h>canvas.height+1) pending.y=clamp(pending.y-2*(e.clientY-old.y)*canvas.height/r.height/(v.h-canvas.height),-1,1);
    }
    paint();
  };
  for(const event of ['pointerup','pointercancel','lostpointercapture']) canvas.addEventListener(event,e=>points.delete(e.pointerId));
  paint();
}
function showCover(){
  app.replaceChildren();
  heading('Gabungkan kalender','Pilih enam PDF hasil editor. Cover asli ditambahkan otomatis.');
  const form=create('section',undefined,'panel rail');
  const inputs=Object.values(units).map(unitName=>{
    const label=create('label',undefined,'pdf-field');
    const input=create('input');
    input.type='file';
    input.accept='application/pdf,.pdf';
    label.append(create('span',unitName),input);
    form.append(label);
    return input;
  });
  form.append(button('Unduh kalender · 7 halaman',async(b)=>{
    const files=inputs.map(i=>i.files[0]);
    if(files.some(f=>!f)) throw Error('Pilih keenam PDF unit terlebih dahulu.');
    b.disabled=true;
    try{download(await combine(payload.pdf,files,Object.values(units)),'Kalender-NH-2027.pdf');}
    finally{b.disabled=false;}
  },'primary'));
  app.append(form);
}
(async()=>{
  try{
    if(key && (units[unit]||unit==='cover')){
      payload=await unlock(unit,key);
      if(unit==='cover'){showCover();return;}
      try{edits=await store('readonly')||{};}catch(error){status(error.message);}
      showEditor();
      return;
    }
    app.replaceChildren();
    heading('Kalender NH 2027','Buka tautan lengkap yang diberikan admin untuk mulai mengedit.');
  }catch(error){app.replaceChildren(create('p',error.message,'panel'));}
  finally{app.removeAttribute('aria-busy');}
})();
window.addEventListener('hashchange',()=>location.reload());
