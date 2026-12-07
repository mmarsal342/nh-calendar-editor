import './pdf-engine.js';

const {PDFDocument, PDFName, PDFRef, PDFDict, PDFRawStream} = globalThis.PDFLib;
const N = PDFName.of;
const metric = [3509.375,4959.375];
const toBytes = text => Uint8Array.from(text, c=>c.charCodeAt(0));
const matrixText = values=>values.map(x=>Number(x.toFixed(7)).toString()).join(' ');

export async function unlock(unit, secret) {
  if (!/^[A-Za-z0-9_-]{43}$/.test(secret)) throw Error('Tautan unit tidak lengkap.');
  const raw = Uint8Array.from(atob(secret.replaceAll('-','+').replaceAll('_','/')+'='),c=>c.charCodeAt(0));
  const key = await crypto.subtle.importKey('raw',raw,'AES-GCM',false,['decrypt']);
  const result = await fetch('./data-'+unit+'.bin');
  if (!result.ok) throw Error('Halaman kalender belum berhasil dimuat. Coba muat ulang.');
  const blob = new Uint8Array(await result.arrayBuffer());
  let opened;
  try {
    opened = new Uint8Array(await crypto.subtle.decrypt({
      name:'AES-GCM',iv:blob.subarray(0,12),additionalData:new TextEncoder().encode('nh2027:'+unit),
    },key,blob.subarray(12)));
  } catch { throw Error('Kunci tautan ini tidak cocok. Minta tautan unit yang lengkap.'); }
  const n = new DataView(opened.buffer).getUint32(0);
  return {meta:JSON.parse(new TextDecoder().decode(opened.subarray(4,4+n))), pdf:opened.subarray(4+n)};
}

export function crop(width,height,imageWidth,imageHeight,{zoom,x,y}) {
  const scale=Math.max(width/imageWidth,height/imageHeight)*zoom;
  const w=scale*imageWidth, h=scale*imageHeight;
  return {left:(width-w)*(1+x)/2,top:(height-h)*(1+y)/2,w,h};
}
function placement([x,y,w,h,u,v],image,edit) {
  const s=crop(w,h,edit.width,edit.height,edit);
  const base=[s.w*u,s.w*v,s.h*v,-s.h*u,x+s.left*u-(s.top+s.h)*v,y+s.left*v+(s.top+s.h)*u];
  const flips=[
    [1,0,0,1,0,0],[-1,0,0,1,1,0],[-1,0,0,-1,1,1],[1,0,0,-1,0,1],
    [0,-1,-1,0,1,1],[0,-1,1,0,0,1],[0,1,1,0,0,0],[0,1,-1,0,1,0],
  ];
  const [a,b,c,d,e,f]=base;
  const [g,h1,i,j,k,l]=flips[(edit.orientation||1)-1];
  return [a*g+c*h1,b*g+d*h1,a*i+c*j,b*i+d*j,a*k+c*l+e,b*k+d*l+f];
}

function replaceStream(context, ref, original, instructions) {
  const deflated=context.flateStream(toBytes(instructions));
  const attributes=original.dict.clone(context);
  attributes.delete(N('DecodeParms'));
  attributes.set(N('Filter'),N('FlateDecode'));
  context.assign(ref,PDFRawStream.of(attributes,deflated.contents));
}

export async function compose(master, meta, edits) {
  const pdf=await PDFDocument.load(master,{updateMetadata:false});
  const {context}=pdf;
  for (const frame of meta.frames) {
    const edit=edits[frame.id];
    if (!edit) continue;
    const ref=PDFRef.of(frame.ref);
    const form=context.lookup(ref,PDFRawStream);
    const objects=form.dict.lookup(N('Resources'),PDFDict).lookup(N('XObject'),PDFDict);
    const img=await embed(pdf,edit);
    objects.set(N(frame.name.slice(1)),img.ref);
    const transform=matrixText(placement(frame.axes,img,edit));
    replaceStream(context,ref,form,frame.before+transform+' cm'+frame.after);
  }
  const bg=edits.bg;
  if (bg && bg.opacity>0) {
    const ref=PDFRef.of(meta.form);
    const form=context.lookup(ref,PDFRawStream);
    const res=form.dict.lookup(N('Resources'),PDFDict);
    const img=await embed(pdf,bg);
    res.lookup(N('XObject'),PDFDict).set(N('NHStudioBackground'),img.ref);
    res.lookup(N('ExtGState'),PDFDict).set(N('NHStudioOpacity'),context.obj({ca:bg.opacity}));
    const transform=matrixText(placement([0,0,...metric,1,0],img,bg));
    replaceStream(context,ref,form,meta.bg.before+'\nq\n/NHStudioOpacity gs\n'+
      transform+' cm\n/NHStudioBackground Do\nQ\n'+meta.bg.after);
  }
  pdf.setSubject('NH Calendar Studio 2027 / '+meta.label);
  return pdf.save({useObjectStreams:false,updateFieldAppearances:false});
}
async function embed(doc,edit) {
  const bytes=await edit.file.arrayBuffer();
  return edit.kind==='jpeg' ? doc.embedJpg(bytes) : doc.embedPng(bytes);
}
export async function combine(cover, files, units) {
  const pdf=await PDFDocument.load(cover,{updateMetadata:false});
  for (let i=0;i<units.length;i++) {
    const part=await PDFDocument.load(await files[i].arrayBuffer(),{updateMetadata:false});
    if (part.getPageCount()!==1 || part.getSubject()!=='NH Calendar Studio 2027 / '+units[i]) {
      throw Error('Pilih PDF satu halaman yang diekspor dari editor '+units[i]+'.');
    }
    const [page]=await pdf.copyPages(part,[0]);
    pdf.addPage(page);
  }
  pdf.setTitle('Kalender NH 2027');
  return pdf.save({useObjectStreams:false,updateFieldAppearances:false});
}

export function jpegOrientation(bytes) {
  const data=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
  for(let i=2;i+4<bytes.length && bytes[i]===255;) {
    const marker=bytes[i+1];
    if (marker===218 || marker===217) return 1;
    const len=data.getUint16(i+2);
    if (len<2 || i+2+len>bytes.length) return 1;
    if (marker===225 && len>16 && String.fromCharCode(...bytes.slice(i+4,i+10))==='Exif\0\0') {
      const t=i+10, end=i+2+len, little=data.getUint16(t)===0x4949;
      if (data.getUint16(t+2,little)!==42) return 1;
      const table=t+data.getUint32(t+4,little);
      if (table+2>end) return 1;
      const n=data.getUint16(table,little);
      for(let k=0;k<n;k++){
        const item=table+2+12*k;
        if(item+12>end) break;
        if(data.getUint16(item,little)===274) {
          const value=data.getUint16(item+8,little);
          return value>=1&&value<=8 ? value : 1;
        }
      }
      return 1;
    }
    i+=len+2;
  }
  return 1;
}
