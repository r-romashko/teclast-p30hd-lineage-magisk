// node scripts/verify.js <vbmeta.img> <boot.img> <vbmeta_system.img>
// Checks signatures, the boot digest, and that the chain keys in the main vbmeta match the images. Changes nothing.
const fs = require('fs'), crypto = require('crypto');
const sha1 = b => crypto.createHash('sha1').update(b).digest('hex');
const u64 = (b, o) => Number(b.readBigUInt64BE(o));

function parse(b, base = 0) {
  if (b.toString('latin1', base, base + 4) !== 'AVB0') throw Error('no AVB0 header');
  const auth = base + 256, aux = auth + u64(b, base + 12);
  const p = { base, auth, aux, end: aux + u64(b, base + 20), flags: b.readUInt32BE(base + 120), chains: {}, hashes: {} };
  p.hash = b.subarray(auth + u64(b, base + 32), auth + u64(b, base + 32) + u64(b, base + 40));
  p.sig = b.subarray(auth + u64(b, base + 48), auth + u64(b, base + 48) + u64(b, base + 56));
  p.key = b.subarray(aux + u64(b, base + 64), aux + u64(b, base + 64) + u64(b, base + 72));
  const from = aux + u64(b, base + 96), to = from + u64(b, base + 104);
  for (let o = from; o < to; o += 16 + u64(b, o + 8)) {
    const tag = u64(b, o);
    if (tag === 4) {
      const nl = b.readUInt32BE(o + 20), kl = b.readUInt32BE(o + 24);
      p.chains[b.toString('utf8', o + 92, o + 92 + nl)] = b.subarray(o + 92 + nl, o + 92 + nl + kl);
    } else if (tag === 2) {
      const nl = b.readUInt32BE(o + 56), sl = b.readUInt32BE(o + 60), dl = b.readUInt32BE(o + 64), s = o + 132;
      p.hashes[b.toString('utf8', s, s + nl)] = { size: u64(b, o + 16), salt: b.subarray(s + nl, s + nl + sl), digest: b.subarray(s + nl + sl, s + nl + sl + dl) };
    }
  }
  return p;
}
let ok = true;
const test = (label, good) => { console.log(`${good ? 'OK ' : 'BAD'} ${label}`); ok = ok && good; };
function signature(label, b, p) {
  const d = Buffer.concat([b.subarray(p.base, p.auth), b.subarray(p.aux, p.end)]);
  const n = p.key.subarray(8, 8 + p.key.readUInt32BE(0) / 8).toString('base64url');
  const pub = crypto.createPublicKey({ format: 'jwk', key: { kty: 'RSA', e: 'AQAB', n } });
  test(`${label}: hash and signature (key ${sha1(p.key)}, flags ${p.flags})`,
    crypto.createHash('sha256').update(d).digest().equals(p.hash) && crypto.verify('sha256', d, pub, p.sig) && p.flags === 0);
}
const [vf, bf, sf] = process.argv.slice(2);
if (!sf) { console.error('usage: node verify.js <vbmeta.img> <boot.img> <vbmeta_system.img>'); process.exit(2); }
const v = fs.readFileSync(vf), vp = parse(v); signature('vbmeta', v, vp);
const b = fs.readFileSync(bf), ft = b.length - 64;
if (b.toString('latin1', ft, ft + 4) !== 'AVBf') throw Error('boot has no AVB footer');
const bp = parse(b, u64(b, ft + 20)); signature('boot', b, bp);
const h = bp.hashes.boot;
test('boot content digest', !!h && crypto.createHash('sha256').update(h.salt).update(b.subarray(0, h.size)).digest().equals(h.digest));
test('vbmeta -> boot chain key', !!vp.chains.boot && vp.chains.boot.equals(bp.key));
const s = fs.readFileSync(sf), sp = parse(s); signature('vbmeta_system', s, sp);
test('vbmeta -> vbmeta_system chain key', !!vp.chains.vbmeta_system && vp.chains.vbmeta_system.equals(sp.key));
console.log(ok ? 'RESULT OK' : 'RESULT FAIL'); process.exit(ok ? 0 : 1);
