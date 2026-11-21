#!/usr/bin/env node
/**
 * 会话日志解压：session.v3.jsonl.zstd → 纯 JSONL
 *
 * 为什么有这个脚本：DeepSeek Harness 的会话日志是「多帧 zstd 拼接」容器
 * （每批追加一个独立帧），常规 `zstd -d` 只解第一帧或直接报错。
 * 这里先用帧头结构扫描出全部帧边界，再逐帧解压后拼接。
 *
 * 用法:
 *   node session_log_extract.js <session.v3.jsonl.zstd> [输出.jsonl]
 *
 * 依赖: node >= 22.15（需要 zlib.zstdDecompressSync）
 */
const fs = require('node:fs');
const zlib = require('node:zlib');
const MAGIC = 0xFD2FB528;

function scanFrames(buf) {
  const out = [];
  let o = 0;
  while (o < buf.length) {
    const start = o;
    if (buf.length - o < 4) { out.push([start, buf.length]); break; }
    if (buf.readUInt32LE(o) !== MAGIC) throw new Error(`bad zstd magic at byte ${o}`);
    o += 4;
    if (o >= buf.length) { out.push([start, buf.length]); break; }
    const d = buf.readUInt8(o); o += 1;
    const csFlag = d >>> 6, single = (d & 0x20) !== 0, checksum = (d & 0x04) !== 0;
    const dictFlag = d & 0x03;
    const dictBytes = dictFlag === 3 ? 4 : dictFlag;
    const csBytes = csFlag === 0 ? (single ? 1 : 0) : (1 << csFlag);
    const rem = (single ? 0 : 1) + dictBytes + csBytes;
    if (buf.length - o < rem) { out.push([start, buf.length]); break; }
    o += rem;
    for (;;) {
      if (buf.length - o < 3) { o = buf.length; break; }
      const bh = buf.readUIntLE(o, 3); o += 3;
      const last = (bh & 1) === 1, type = (bh >>> 1) & 3, size = bh >>> 3;
      if (type === 3) o += 1;               // reserved（不合法，但按1字节跳，保持扫描不崩）
      else if (type === 2) o += size;       // compressed
      else o += size + (type === 1 ? 1 : 0); // raw / rle
      if (last) break;
    }
    if (checksum) o += 4;
    out.push([start, o]);
  }
  return out;
}

const src = process.argv[2];
const dst = process.argv[3] || src.replace(/\.zstd$/, '');
if (!src) { console.error('用法: node session_log_extract.js <session.v3.jsonl.zstd> [输出.jsonl]'); process.exit(1); }

const buf = fs.readFileSync(src);
const frames = scanFrames(buf);
const out = fs.createWriteStream(dst);
let ok = 0;
for (const [s, e] of frames) {
  let raw;
  try { raw = zlib.zstdDecompressSync(buf.subarray(s, e)); } catch { continue; }
  out.write(raw);
  ok += 1;
}
out.end(() => console.log(`解出 ${ok}/${frames.length} 帧 → ${dst}`));
