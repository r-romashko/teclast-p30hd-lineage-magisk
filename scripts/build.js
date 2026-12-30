// Builds the four images for Teclast P30HD (M5P1): LineageOS 19.1 GSI + Magisk boot, signed so the bootloader accepts them.
//
// node scripts/build.js --vbmeta vbmeta-sign.img --stock-boot boot.img --magisk-boot magisk_patched.img
//                       --gsi lineage-19.1-...-arm64_bvN.img.gz --key rsa4096_vbmeta.pem [--out out]
//                       [--boot-salt HEX] [--untested]
//
// Nothing here talks to the tablet. No third-party modules are needed.
const fs = require('fs'), path = require('path'), crypto = require('crypto'), zlib = require('zlib');
const { pipeline } = require('stream/promises');
const { spawnSync } = require('child_process');

const TESTED = {
  fingerprint: 'Teclast/P30HD_ROW/P30HD:11/RP1A.201005.001/7443:user/release-keys',
  gsiRoot: 'd0d6b64916b70fd7494a979c416426df280231dab5a31684e891593e98487a04',
};
const BLOCK = 4096, BOOT_PART = 67108864, SYSTEM_PART = 2147483648, RELEASE = 'avbtool 1.3.0';

const arg = {};
for (let i = 2; i < process.argv.length; i++) {
  const m = /^--([a-z-]+)$/.exec(process.argv[i]);
  if (!m) throw Error('unexpected argument: ' + process.argv[i]);
  arg[m[1]] = m[1] === 'untested' ? true : process.argv[++i];
}
for (const k of ['vbmeta', 'stock-boot', 'magisk-boot', 'gsi', 'key']) if (!arg[k]) throw Error('missing --' + k);
const out = arg.out || 'out';

const u64 = (b, o) => Number(b.readBigUInt64BE(o));
const w64 = (b, v, o) => b.writeBigUInt64BE(BigInt(v), o);
const up = (n, a) => Math.ceil(n / a) * a;
const sha256 = (...parts) => { const h = crypto.createHash('sha256'); parts.forEach(p => h.update(p)); return h.digest(); };

function parse(b, base) {
  if (b.toString('latin1', base, base + 4) !== 'AVB0') throw Error('no AVB0 header');
  const auth = base + 256, aux = auth + u64(b, base + 12), end = aux + u64(b, base + 20);
  const p = { base, auth, aux, end, key: aux + u64(b, base + 64), keySize: u64(b, base + 72), desc: [] };
  const from = aux + u64(b, base + 96), to = from + u64(b, base + 104);
  for (let o = from; o < to;) { const n = 16 + u64(b, o + 8); p.desc.push({ tag: u64(b, o), off: o, raw: b.subarray(o, o + n) }); o += n; }
  return p;
}
function footer(b) { // b = whole image or its tail
  const o = b.length - 64;
  if (b.toString('latin1', o, o + 4) !== 'AVBf') return null;
  return { orig: u64(b, o + 12), vbOff: u64(b, o + 20), vbSize: u64(b, o + 28) };
}
function makeFooter(orig, vbOff, vbSize) {
  const f = Buffer.alloc(64); f.write('AVBf', 0, 'latin1');
  f.writeUInt32BE(1, 4); f.writeUInt32BE(0, 8); w64(f, orig, 12); w64(f, vbOff, 20); w64(f, vbSize, 28);
  return f;
}
function sign(b, p, priv) {
  const data = Buffer.concat([b.subarray(p.base, p.auth), b.subarray(p.aux, p.end)]);
  sha256(data).copy(b, p.auth);
  crypto.sign('sha256', data, priv).copy(b, p.auth + 32);
}
// Same layout avbtool produces: descriptors, then public key, both blocks padded to 64 bytes.
function makeVbmeta(descriptors, keyBlob, priv) {
  const desc = Buffer.concat(descriptors), key = keyBlob || Buffer.alloc(0);
  const authSize = priv ? up(32 + 512, 64) : 0, auxSize = up(desc.length + key.length, 64);
  const b = Buffer.alloc(256 + authSize + auxSize);
  b.write('AVB0', 0, 'latin1'); b.writeUInt32BE(1, 4);
  w64(b, authSize, 12); w64(b, auxSize, 20);
  b.writeUInt32BE(priv ? 2 : 0, 28); // SHA256_RSA4096 or NONE
  if (priv) { w64(b, 0, 32); w64(b, 32, 40); w64(b, 32, 48); w64(b, 512, 56); }
  w64(b, desc.length, 64); w64(b, key.length, 72);
  w64(b, desc.length + key.length, 80);
  w64(b, 0, 96); w64(b, desc.length, 104);
  b.write(RELEASE, 128, 'latin1');
  desc.copy(b, 256 + authSize); key.copy(b, 256 + authSize + desc.length);
  if (priv) sign(b, parse(b, 0), priv);
  return b;
}
function hashDescriptor(name, size, salt, digest) {
  const body = Buffer.concat([Buffer.from(name), salt, digest]);
  const b = Buffer.alloc(up(132 + body.length, 8));
  w64(b, 2, 0); w64(b, b.length - 16, 8); w64(b, size, 16); b.write('sha256', 24, 'latin1');
  b.writeUInt32BE(name.length, 56); b.writeUInt32BE(salt.length, 60); b.writeUInt32BE(digest.length, 64);
  body.copy(b, 132);
  return b;
}
function untested(what) {
  if (!arg.untested) throw Error(what + '\nThis combination was never tested. Add --untested only if you can recover the tablet with the stock PAC.');
  console.log('WARNING (untested): ' + what);
}

async function main() {
  fs.mkdirSync(out, { recursive: true });
  const priv = crypto.createPrivateKey(fs.readFileSync(arg.key));

  // --- main vbmeta: point the boot and vbmeta_system chains at the key that already signs the main vbmeta
  const vb = fs.readFileSync(arg.vbmeta), vp = parse(vb, 0);
  const keyBlob = Buffer.from(vb.subarray(vp.key, vp.key + vp.keySize));
  const n = Buffer.from(crypto.createPublicKey(priv).export({ format: 'jwk' }).n, 'base64url');
  if (!keyBlob.subarray(8, 8 + n.length).equals(n)) throw Error('the PEM is not the key that signs this vbmeta: this tablet/firmware is different, stop');
  if (vb.readUInt32BE(120) !== 0) throw Error('vbmeta flags are not 0: use the untouched stock vbmeta-sign.img');
  for (const name of ['boot', 'vbmeta_system']) {
    const c = vp.desc.find(d => d.tag === 4 && d.raw.toString('utf8', 92, 92 + d.raw.readUInt32BE(20)) === name);
    if (!c || c.raw.readUInt32BE(24) !== keyBlob.length) throw Error('no usable chain descriptor for ' + name);
    keyBlob.copy(vb, c.off + 92 + name.length);
  }
  sign(vb, vp, priv);
  fs.writeFileSync(path.join(out, 'vbmeta_a.img'), vb);
  console.log('vbmeta_a.img');

  // --- boot: Magisk-patched payload with a fresh AVB hash footer
  const sb = fs.readFileSync(arg['stock-boot']), sf = footer(sb);
  if (!sf) throw Error('stock boot has no AVB footer');
  const all = parse(sb, sf.vbOff).desc.filter(d => d.tag === 0).map(d => d.raw);
  if (!all.some(r => r.includes(TESTED.fingerprint))) untested('stock boot is not from firmware ' + TESTED.fingerprint);
  const mb = fs.readFileSync(arg['magisk-boot']), mf = footer(mb);
  if (mb.toString('latin1', 0, 8) !== 'ANDROID!') throw Error('magisk boot is not a boot image');
  if (!mf) throw Error('magisk boot has no AVB footer: patch the untouched stock boot.img');
  const payload = mb.subarray(0, mf.orig);
  if (payload.equals(sb.subarray(0, sf.orig))) throw Error('magisk boot is identical to stock: it was not patched');
  const salt = arg['boot-salt'] ? Buffer.from(arg['boot-salt'], 'hex') : crypto.randomBytes(32);
  const bv = makeVbmeta([hashDescriptor('boot', payload.length, salt, sha256(salt, payload)), ...all], keyBlob, priv);
  const boot = Buffer.alloc(BOOT_PART), bo = up(payload.length, BLOCK);
  if (bo + bv.length + 64 > BOOT_PART) throw Error('boot does not fit');
  payload.copy(boot, 0); bv.copy(boot, bo); makeFooter(payload.length, bo, bv.length).copy(boot, BOOT_PART - 64);
  fs.writeFileSync(path.join(out, 'boot_a.img'), boot);
  console.log('boot_a.img');

  // --- system: the GSI as published, minus its FEC data; vbmeta_system: the same hashtree, signed with our key
  const sys = path.join(out, 'system_a.img');
  console.log('unpacking the GSI, this takes a minute...');
  if (/\.gz$/i.test(arg.gsi)) await pipeline(fs.createReadStream(arg.gsi), zlib.createGunzip(), fs.createWriteStream(sys));
  else fs.copyFileSync(arg.gsi, sys);
  const fd = fs.openSync(sys, 'r+'), size = fs.fstatSync(fd).size;
  const tail = Buffer.alloc(64); fs.readSync(fd, tail, 0, 64, size - 64);
  const gf = footer(tail);
  if (!gf) throw Error('the GSI has no AVB footer');
  if (size > SYSTEM_PART || size % BLOCK) throw Error('unexpected GSI size ' + size);
  const gv = Buffer.alloc(gf.vbSize); fs.readSync(fd, gv, 0, gf.vbSize, gf.vbOff);
  const ht = parse(gv, 0).desc.find(d => d.tag === 1);
  if (!ht) throw Error('the GSI has no hashtree descriptor');
  const h = Buffer.from(ht.raw);
  const nl = h.readUInt32BE(104), sl = h.readUInt32BE(108), rl = h.readUInt32BE(112);
  if (h.toString('utf8', 180, 180 + nl) !== 'system') throw Error('hashtree is not for "system"');
  if (h.subarray(180 + nl + sl, 180 + nl + sl + rl).toString('hex') !== TESTED.gsiRoot) untested('this is not the GSI build the guide was tested with');
  h.writeUInt32BE(0, 52); w64(h, 0, 56); w64(h, 0, 64); // no FEC
  const dataEnd = u64(h, 28) + u64(h, 36), inner = makeVbmeta([h]);
  fs.ftruncateSync(fd, dataEnd); fs.ftruncateSync(fd, size); // zero everything after the tree
  fs.writeSync(fd, inner, 0, inner.length, dataEnd);
  fs.writeSync(fd, makeFooter(gf.orig, dataEnd, inner.length), 0, 64, size - 64);
  fs.closeSync(fd);
  fs.writeFileSync(path.join(out, 'vbmeta_system_a.img'), makeVbmeta([h], keyBlob, priv));
  console.log('system_a.img, vbmeta_system_a.img');

  // --- independent check of what was written
  const run = (...a) => { const r = spawnSync(process.execPath, a, { stdio: 'inherit' }); if (r.status !== 0) throw Error('verification FAILED, do not flash'); };
  run(path.join(__dirname, 'verify.js'), path.join(out, 'vbmeta_a.img'), path.join(out, 'boot_a.img'), path.join(out, 'vbmeta_system_a.img'));
  run(path.join(__dirname, 'hashtree.js'), sys, path.join(out, 'vbmeta_system_a.img'));
  const sums = [];
  for (const f of ['boot_a.img', 'system_a.img', 'vbmeta_a.img', 'vbmeta_system_a.img']) {
    const hash = crypto.createHash('sha256'); await pipeline(fs.createReadStream(path.join(out, f)), hash);
    sums.push(`${hash.digest('hex')}  ${f}`);
  }
  fs.writeFileSync(path.join(out, 'SHA256SUMS.txt'), sums.join('\n') + '\n');
  console.log(sums.join('\n') + '\nBUILD OK');
}
main().catch(e => {
  try { fs.unlinkSync(path.join(out, 'SHA256SUMS.txt')); } catch {} // flash.ps1 refuses to run without it
  console.error('ERROR: ' + e.message); process.exit(1);
});
