// node hashtree.js <system.img> <vbmeta_system.img>
// Recomputes the dm-verity tree from image data and compares it with the signed descriptor and the stored tree.
const fs = require('fs'), crypto = require('crypto');
const [img, vb] = process.argv.slice(2);
const b = fs.readFileSync(vb), u64 = o => Number(b.readBigUInt64BE(o));
const aux = 256 + u64(12), ds = aux + u64(96), de = ds + u64(104);
let d = null;
for (let o = ds; o < de; o += 16 + u64(o + 8)) if (u64(o) === 1) {
  const nl = b.readUInt32BE(o + 104), sl = b.readUInt32BE(o + 108), rl = b.readUInt32BE(o + 112), s = o + 180;
  d = { size: u64(o + 20), treeOff: u64(o + 28), treeSize: u64(o + 36), bs: b.readUInt32BE(o + 44), alg: b.toString('latin1', o + 72, o + 104).replace(/\0+$/, ''), name: b.toString('utf8', s, s + nl), salt: b.subarray(s + nl, s + nl + sl), root: b.subarray(s + nl + sl, s + nl + sl + rl) };
}
if (!d) throw Error('no hashtree descriptor');
console.log(`descriptor: ${d.name} size=${d.size} tree=${d.treeOff}+${d.treeSize} alg=${d.alg} block=${d.bs}`);
const dl = crypto.createHash(d.alg).digest().length;
let pad = 1; while (pad < dl) pad *= 2;
const H = x => crypto.createHash(d.alg).update(d.salt).update(x).digest();
const round = n => Math.ceil(n / d.bs) * d.bs;
const fd = fs.openSync(img, 'r');
let level = Buffer.alloc(round((d.size / d.bs) * pad)), n = 0;
const buf = Buffer.alloc(d.bs * 4096);
for (let off = 0; off < d.size;) {
  const r = fs.readSync(fd, buf, 0, Math.min(buf.length, d.size - off), off);
  if (!r) throw Error('short image');
  for (let i = 0; i < r; i += d.bs) H(buf.subarray(i, i + d.bs)).copy(level, pad * n++);
  off += r;
}
const levels = [level];
while (level.length > d.bs) {
  const next = Buffer.alloc(round((level.length / d.bs) * pad));
  for (let i = 0, k = 0; i < level.length; i += d.bs) H(level.subarray(i, i + d.bs)).copy(next, pad * k++);
  levels.push(level = next);
}
const rootOk = H(level).equals(d.root);
const tree = Buffer.concat(levels.reverse()), stored = Buffer.alloc(d.treeSize);
fs.readSync(fd, stored, 0, d.treeSize, d.treeOff);
const treeOk = tree.equals(stored);
console.log(`root digest=${rootOk ? 'OK' : 'BAD'}; stored tree=${treeOk ? 'OK' : 'BAD'}`);
process.exit(rootOk && treeOk ? 0 : 1);
