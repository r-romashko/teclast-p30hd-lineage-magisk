// fastbootd native-USB client with large-image sparse flashing.
// args: modPath vidHex pidHex op [a] [b] [c]
//   test                         -> getvar sweep
//   getvars VAR1,VAR2,...        -> query vars (a = comma list)
//   raw "<fastboot command>"     -> send literal command (a), print response
//   flash <imgPath> <partition>  -> small raw image (<= max-download-size) in one download
//   sparse <imgPath> <partition> [rawBytes]
//                                -> big image; split into sparse sub-images; DONT_CARE beyond rawBytes
//   reboot
const modPath = process.argv[2];
const VID = parseInt(process.argv[3],16), PID = parseInt(process.argv[4],16);
const op = process.argv[5] || 'test';
const fs = require('fs');
const native = require(modPath + '/index.js');

const BLK = 4096;
const SPARSE_MAGIC = 0xED26FF3A;
const CH_RAW = 0xCAC1, CH_FILL = 0xCAC2, CH_DONT_CARE = 0xCAC3;

function log(s){ process.stdout.write('['+new Date().toISOString().slice(11,23)+'] '+s+'\n'); }
async function maybe(p){ return (p && p.then) ? await p : p; }
function withTimeout(p, ms, label){ return Promise.race([ Promise.resolve(p), new Promise((_,rej)=>setTimeout(()=>rej(new Error('TIMEOUT '+label+' '+ms+'ms')), ms)) ]); }

function fileHeader(totalBlks, totalChunks){
  const h = Buffer.alloc(28);
  h.writeUInt32LE(SPARSE_MAGIC, 0);
  h.writeUInt16LE(1, 4);      // major
  h.writeUInt16LE(0, 6);      // minor
  h.writeUInt16LE(28, 8);     // file hdr size
  h.writeUInt16LE(12, 10);    // chunk hdr size
  h.writeUInt32LE(BLK, 12);   // block size
  h.writeUInt32LE(totalBlks >>> 0, 16);
  h.writeUInt32LE(totalChunks >>> 0, 20);
  h.writeUInt32LE(0, 24);     // image checksum (unused)
  return h;
}
function chunkHeader(type, chunkBlks, dataLen){
  const h = Buffer.alloc(12);
  h.writeUInt16LE(type, 0);
  h.writeUInt16LE(0, 2);
  h.writeUInt32LE(chunkBlks >>> 0, 4);
  h.writeUInt32LE((12 + dataLen) >>> 0, 8);
  return h;
}

function selftest(){
  const os=require('os'), path=require('path');
  // synthetic 10-block file, each block filled with its block index byte
  const totalBlks=10;
  const img=Buffer.alloc(totalBlks*BLK);
  for(let b=0;b<totalBlks;b++) img.fill(b+1, b*BLK, (b+1)*BLK);
  const tmp=path.join(os.tmpdir(),'sparse_selftest.img'); fs.writeFileSync(tmp,img);
  const winBlks=4;
  const nWin=Math.ceil(totalBlks/winBlks);
  const recon=Buffer.alloc(totalBlks*BLK); let reconFilled=Buffer.alloc(totalBlks,0);
  let allok=true;
  const fd=fs.openSync(tmp,'r');
  for(let wi=0; wi<nWin; wi++){
    const Si=wi*winBlks, Ei=Math.min(Si+winBlks,totalBlks);
    const dataBytes=(Ei-Si)*BLK; const dataBuf=Buffer.alloc(dataBytes);
    fs.readSync(fd,dataBuf,0,dataBytes,Si*BLK);
    const chunks=[]; let nChunks=0;
    if(Si>0){ chunks.push(chunkHeader(CH_DONT_CARE,Si,0)); nChunks++; }
    chunks.push(chunkHeader(CH_RAW,Ei-Si,dataBytes)); nChunks++; chunks.push(dataBuf);
    if(Ei<totalBlks){ chunks.push(chunkHeader(CH_DONT_CARE,totalBlks-Ei,0)); nChunks++; }
    const sub=Buffer.concat([fileHeader(totalBlks,nChunks),...chunks]);
    // parse back
    const magic=sub.readUInt32LE(0), bsz=sub.readUInt32LE(12), tb=sub.readUInt32LE(16), tc=sub.readUInt32LE(20);
    let off=28, sumBlk=0, cur=0, chk=0;
    while(off<sub.length && chk<tc){
      const type=sub.readUInt16LE(off), cblk=sub.readUInt32LE(off+4), tsz=sub.readUInt32LE(off+8); off+=12;
      sumBlk+=cblk;
      if(type===CH_RAW){ sub.copy(recon, cur*BLK, off, off+cblk*BLK); off+=cblk*BLK; if(tsz!==12+cblk*BLK){allok=false;log('  bad RAW total_sz');} for(let k=cur;k<cur+cblk;k++)reconFilled[k]=1; }
      else if(type===CH_DONT_CARE){ if(tsz!==12){allok=false;log('  bad DC total_sz');} }
      cur+=cblk; chk++;
    }
    if(magic!==SPARSE_MAGIC){allok=false;log('  bad magic win'+wi);}
    if(bsz!==BLK){allok=false;log('  bad blk_sz');}
    if(tb!==totalBlks){allok=false;log('  bad total_blks');}
    if(sumBlk!==totalBlks){allok=false;log('  win'+wi+' chunk blocks sum='+sumBlk+' != '+totalBlks);}
    log('win'+wi+' blocks['+Si+','+Ei+') sub='+sub.length+' chunks='+tc+' sumBlk='+sumBlk+' OK='+ (sumBlk===totalBlks));
  }
  fs.closeSync(fd);
  // only RAW-covered blocks reconstructed; all 10 should be covered across windows
  const covered=reconFilled.every(x=>x===1);
  const match=recon.equals(img);
  log('ALL blocks covered by RAW: '+covered+' | reconstruction matches original: '+match+' | structure OK: '+allok);
  fs.unlinkSync(tmp);
  process.exit(covered&&match&&allok?0:1);
}

async function main(){
  if(op==='selftest'){ selftest(); return; }
  let dev=null;
  for(let i=0;i<20 && !dev;i++){ try{ dev = await native.nativeFindDeviceByIds(VID, PID); }catch(e){} if(!dev){ if(i===0) log('waiting for '+VID.toString(16)+':'+PID.toString(16)+'...'); await new Promise(r=>setTimeout(r,1500)); } }
  if(!dev){ log('NO_DEVICE'); process.exit(2); }
  log('found '+VID.toString(16)+':'+PID.toString(16)+'; open...');
  await withTimeout(maybe(dev.open()), 8000, 'open');
  log('open ok');
  let ifaceNum=0, epIn=null, epOut=null;
  try{
    const cfg = (await withTimeout(Promise.resolve(dev.configurations),4000,'cfg'))[0];
    for(const iface of cfg.interfaces){ for(const alt of iface.alternates){
      if(alt.interfaceClass===0xFF && alt.interfaceSubclass===0x42 && (alt.interfaceProtocol===0x03||alt.interfaceProtocol===0x01)){
        ifaceNum = iface.interfaceNumber;
        for(const ep of alt.endpoints){ if(ep.direction==='in') epIn=ep.endpointNumber; else epOut=ep.endpointNumber; }
      }
    }}
    log('descriptor: iface='+ifaceNum+' epIn='+epIn+' epOut='+epOut);
  }catch(e){ log('cfg read err: '+e.message); }
  if(epIn===null||epOut===null){ epIn=epIn||1; epOut=epOut||1; log('using fallback epIn='+epIn+' epOut='+epOut); }
  try{ await withTimeout(maybe(dev.selectConfiguration(1)),4000,'selCfg'); }catch(e){ log('selCfg skip: '+e.message); }
  await withTimeout(maybe(dev.claimInterface(ifaceNum)), 6000, 'claim');
  log('claim ok iface='+ifaceNum);
  try{ await withTimeout(maybe(dev.selectAlternateInterface(ifaceNum,0)),4000,'selAlt'); }catch(e){}

  const toU8=(b)=>new Uint8Array(b.buffer,b.byteOffset,b.byteLength);
  async function write(buf,t){ return withTimeout(maybe(dev.nativeTransferOut(epOut,t,toU8(buf))), t+2000,'write'); }
  async function readRaw(t){ const r=await withTimeout(maybe(dev.nativeTransferIn(epIn,t,64)), t+2000,'read'); return Buffer.from(r.buffer,r.byteOffset,r.byteLength); }
  async function resp(t){ while(true){ const d=await readRaw(t); const h=d.slice(0,4).toString('ascii'); const m=d.slice(4).toString('ascii').replace(/\0+$/,''); if(h==='INFO'){ log('  INFO '+m); continue; } return {h,m}; } }
  async function cmd(str,t){ await write(Buffer.from(str,'ascii'),5000); return resp(t); }
  async function getvar(v){ try{ const r=await cmd('getvar:'+v,6000); return r.m; }catch(e){ return null; } }

  // send a complete image buffer via one download:+data, return response; does NOT send flash:
  const SENDCH=1048576;
  async function download(buf){
    let r=null;
    for(let a=0;a<3 && !(r&&r.h==='DATA');a++){
      try{ await write(Buffer.from('download:'+buf.length.toString(16).padStart(8,'0'),'ascii'),5000); r=await resp(8000); }
      catch(e){ log('  dl attempt '+(a+1)+' err '+e.message); r=null; }
    }
    if(!(r&&r.h==='DATA')){ throw new Error('DOWNLOAD not accepted: '+(r?r.h+' '+r.m:'null')); }
    for(let o=0;o<buf.length;o+=SENDCH){ await write(buf.slice(o,Math.min(o+SENDCH,buf.length)),20000); }
    r=await resp(20000);
    if(r.h!=='OKAY'){ throw new Error('post-data: '+r.h+' '+r.m); }
    return r;
  }
  async function finish(code){ try{await maybe(dev.releaseInterface(ifaceNum));}catch(e){} try{await maybe(dev.close());}catch(e){} process.exit(code); }

  if(op==='reboot'){
    const tgt = process.argv[6] ? ('reboot-'+process.argv[6]) : 'reboot';
    log('> '+tgt);
    try{ await write(Buffer.from(tgt,'ascii'),5000); try{ const rr=await resp(6000); log('  <- '+rr.h+' '+rr.m);}catch(e){ log('  (resp lost - expected)'); } }catch(e){ log('  err '+e.message); }
    return finish(0);
  }
  if(op==='test'){
    for(const v of ['is-userspace','current-slot','max-download-size','partition-size:system_a','partition-size:product_a','partition-size:vendor_a','partition-size:system_ext_a','partition-size:vbmeta_a','partition-size:vbmeta_system_a','is-logical:system_a','is-logical:product_a']){
      log('getvar:'+v+' -> '+(await getvar(v)));
    }
    return finish(0);
  }
  if(op==='getvars'){
    for(const v of (process.argv[6]||'').split(',').filter(Boolean)){ log('getvar:'+v+' -> '+(await getvar(v))); }
    return finish(0);
  }
  if(op==='raw'){
    const c=process.argv[6]; log('> '+c);
    try{ const r=await cmd(c,120000); log('  <- '+r.h+' '+r.m); return finish(r.h==='OKAY'?0:6); }
    catch(e){ log('  ERR '+e.message); return finish(7); }
  }
  if(op==='flash'){
    const imgPath=process.argv[6], partition=process.argv[7];
    const img=fs.readFileSync(imgPath);
    log('> flash '+partition+' ('+img.length+' bytes, raw)');
    await download(img);
    log('> flash:'+partition); const r=await cmd('flash:'+partition,180000); log('  <- '+r.h+' '+r.m);
    return finish(r.h==='OKAY'?0:6);
  }
  if(op==='sparse'){
    const imgPath=process.argv[6], partition=process.argv[7];
    const rawBytesArg = process.argv[8] ? parseInt(process.argv[8],10) : null;
    const st=fs.statSync(imgPath);
    const fileSize=st.size;
    if(fileSize % BLK !== 0){ log('ERROR: image size not multiple of '+BLK); return finish(8); }
    const totalBlks=fileSize/BLK;
    const rawBytes = rawBytesArg!=null ? rawBytesArg : fileSize;
    let rawBlks = Math.ceil(rawBytes/BLK); if(rawBlks>totalBlks) rawBlks=totalBlks;
    // pick window from max-download-size
    let maxDl=parseInt(await getvar('max-download-size'),16); if(!(maxDl>0)) maxDl=0x10000000;
    let winBlks = Math.floor((maxDl - (1<<20)) / BLK); // leave 1MB for headers
    if(winBlks>61440) winBlks=61440; if(winBlks<256) winBlks=256;
    const fd=fs.openSync(imgPath,'r');
    const nWin=Math.ceil(rawBlks/winBlks);
    log('sparse: fileSize='+fileSize+' totalBlks='+totalBlks+' rawBlks='+rawBlks+' winBlks='+winBlks+' windows='+nWin+' maxDl=0x'+maxDl.toString(16)+' part='+partition);
    const t0=Date.now();
    for(let wi=0; wi<nWin; wi++){
      const Si=wi*winBlks;
      const Ei=Math.min(Si+winBlks, rawBlks);
      const dataBytes=(Ei-Si)*BLK;
      const dataBuf=Buffer.alloc(dataBytes);
      fs.readSync(fd, dataBuf, 0, dataBytes, Si*BLK);
      // assemble sub-sparse: [DONT_CARE 0..Si][RAW Si..Ei][DONT_CARE Ei..totalBlks]
      const chunks=[];
      let nChunks=0;
      if(Si>0){ chunks.push(chunkHeader(CH_DONT_CARE, Si, 0)); nChunks++; }
      chunks.push(chunkHeader(CH_RAW, Ei-Si, dataBytes)); nChunks++;
      chunks.push(dataBuf);
      if(Ei<totalBlks){ chunks.push(chunkHeader(CH_DONT_CARE, totalBlks-Ei, 0)); nChunks++; }
      const sub=Buffer.concat([fileHeader(totalBlks, nChunks), ...chunks]);
      log('> window '+(wi+1)+'/'+nWin+' blocks['+Si+','+Ei+') subimg='+sub.length+' bytes');
      await download(sub);
      const r=await cmd('flash:'+partition,300000);
      if(r.h!=='OKAY'){ log('  FLASH_FAIL <- '+r.h+' '+r.m); fs.closeSync(fd); return finish(6); }
      const pct=Math.round((Ei/rawBlks)*100);
      const mb=Math.round((Ei*BLK)/1048576);
      const el=Math.round((Date.now()-t0)/1000);
      log('  OKAY '+pct+'% ('+mb+' MB, '+el+'s)');
    }
    fs.closeSync(fd);
    log('SPARSE_DONE '+partition);
    return finish(0);
  }
  log('unknown op: '+op);
  return finish(9);
}
main().catch(e=>{ log('ERR '+(e&&e.message?e.message:e)); process.exit(7); });
