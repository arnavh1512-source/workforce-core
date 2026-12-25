// Makes the public site's typefaces from the Inter that is installed on the build machine (SIL OFL 1.1,
// see ../fonts/LICENSE.txt): Latin only, as WOFF2, with nothing but Node. Glyph numbers stay as they are,
// so kerning and features keep working; the outlines that are not needed are blanked, and pack to nothing.
// Run: node apps/front/tools/fonts.mjs
import { readFileSync, writeFileSync } from "node:fs";
import { brotliCompressSync, constants } from "node:zlib";

const FROM = "/usr/share/fonts/opentype/inter/";
const FONTS = [["Inter-Regular", "text-400"], ["Inter-SemiBold", "text-600"], ["InterDisplay-Medium", "display-500"]];
/** Also the unicode-range in front.css. */
const RANGES = [[0x20, 0x7e], [0xa0, 0xff], [0x2013, 0x2014], [0x2018, 0x201d], [0x2022, 0x2022], [0x2026, 0x2026], [0x20b9, 0x20b9], [0x2190, 0x2193], [0x2212, 0x2212], [0x2713, 0x2713]];
const KNOWN = ["cmap", "head", "hhea", "hmtx", "maxp", "name", "OS/2", "post", "cvt ", "fpgm", "glyf", "loca", "prep", "CFF ", "VORG", "EBDT", "EBLC", "gasp", "hdmx", "kern", "LTSH", "PCLT", "VDMX", "vhea", "vmtx", "BASE", "GDEF", "GPOS", "GSUB"];

const tables = (f) => Array.from({ length: f.readUInt16BE(4) }, (_, i) => {
  const at = 12 + i * 16, tag = f.toString("latin1", at, at + 4), off = f.readUInt32BE(at + 8);
  return [tag, Buffer.from(f.subarray(off, off + f.readUInt32BE(at + 12)))];
}).filter(([tag]) => tag !== "DSIG");

/** Character -> glyph, from a format 4 or 12 cmap. */
function glyphsFor(cmap, codes) {
  const subs = Array.from({ length: cmap.readUInt16BE(2) }, (_, i) => cmap.readUInt32BE(4 + i * 8 + 4));
  const found = new Set([0]);
  for (const o of subs) {
    const format = cmap.readUInt16BE(o);
    if (format === 12) for (let i = 0; i < cmap.readUInt32BE(o + 12); i++) {
      const at = o + 16 + i * 12, a = cmap.readUInt32BE(at), b = cmap.readUInt32BE(at + 4), g = cmap.readUInt32BE(at + 8);
      for (const c of codes) if (c >= a && c <= b) found.add(g + c - a);
    }
    if (format === 4) {
      const n = cmap.readUInt16BE(o + 6) / 2, ends = o + 14, starts = ends + n * 2 + 2, deltas = starts + n * 2, ranges = deltas + n * 2;
      for (const c of codes) for (let i = 0; i < n; i++) {
        if (c > cmap.readUInt16BE(ends + i * 2) || c < cmap.readUInt16BE(starts + i * 2)) continue;
        const r = cmap.readUInt16BE(ranges + i * 2), d = cmap.readUInt16BE(deltas + i * 2);
        const g = r ? cmap.readUInt16BE(ranges + i * 2 + r + (c - cmap.readUInt16BE(starts + i * 2)) * 2) : c;
        if (g) found.add((g + d) & 0xffff);
        break;
      }
    }
  }
  return found;
}

/** Adds every glyph a substitution can turn a kept one into (tabular figures, ligatures, alternates). */
function closure(gsub, kept) {
  const u16 = (o) => gsub.readUInt16BE(o);
  const coverage = (o) => u16(o) === 1
    ? Array.from({ length: u16(o + 2) }, (_, i) => u16(o + 4 + i * 2))
    : Array.from({ length: u16(o + 2) }, (_, i) => o + 4 + i * 6).flatMap((r) => Array.from({ length: u16(r + 2) - u16(r) + 1 }, (_, k) => u16(r) + k));
  const list = u16(8);
  const subtables = [];
  for (let i = 0; i < u16(list); i++) {
    const l = list + u16(list + 2 + i * 2);
    for (let s = 0; s < u16(l + 4); s++) {
      let at = l + u16(l + 6 + s * 2), type = u16(l);
      if (type === 7) { type = u16(at + 2); at += gsub.readUInt32BE(at + 4); }
      subtables.push([type, at]);
    }
  }
  for (let before = -1; before !== kept.size;) {
    before = kept.size;
    for (const [type, at] of subtables) {
      if (type !== 1 && type !== 3 && type !== 4) continue;
      coverage(at + u16(at + 2)).forEach((g, i) => {
        if (!kept.has(g)) return;
        if (type === 1) kept.add(u16(at) === 1 ? (g + gsub.readInt16BE(at + 4)) & 0xffff : u16(at + 6 + i * 2));
        else if (type === 3) { const set = at + u16(at + 6 + i * 2); for (let k = 0; k < u16(set); k++) kept.add(u16(set + 2 + k * 2)); }
        else {
          const set = at + u16(at + 6 + i * 2);
          for (let k = 0; k < u16(set); k++) {
            const lig = set + u16(set + 2 + k * 2);
            if (Array.from({ length: u16(lig + 2) - 1 }, (_, j) => u16(lig + 4 + j * 2)).every((c) => kept.has(c))) kept.add(u16(lig));
          }
        }
      });
    }
  }
  return kept;
}

/** A CFF INDEX at `at`: where each entry lies, and where the INDEX ends. */
function index(cff, at) {
  const count = cff.readUInt16BE(at);
  if (!count) return { items: [], end: at + 2 };
  const size = cff[at + 2];
  const off = (i) => cff.readUIntBE(at + 3 + i * size, size);
  const base = at + 3 + (count + 1) * size - 1;
  return { items: Array.from({ length: count }, (_, i) => [base + off(i), base + off(i + 1)]), end: base + off(count) };
}
function dict(cff, [from, to]) {
  const out = new Map();
  let stack = [];
  for (let i = from; i < to;) {
    const b = cff[i];
    if (b <= 21) { const op = b === 12 ? 1200 + cff[++i] : b; out.set(op, stack); stack = []; i++; }
    else if (b === 28) { stack.push(cff.readInt16BE(i + 1)); i += 3; }
    else if (b === 29) { stack.push(cff.readInt32BE(i + 1)); i += 5; }
    else if (b === 30) { i++; while ((cff[i] & 0x0f) !== 0x0f && cff[i] >> 4 !== 0x0f) i++; i++; stack.push(0); }
    else if (b <= 246) { stack.push(b - 139); i++; }
    else if (b <= 250) { stack.push((b - 247) * 256 + cff[i + 1] + 108); i += 2; }
    else { stack.push(-(b - 251) * 256 - cff[i + 1] - 108); i += 2; }
  }
  return out;
}

function blankCff(cff, kept) {
  const names = index(cff, cff[2]), tops = index(cff, names.end), strings = index(cff, tops.end), globals = index(cff, strings.end);
  const top = dict(cff, tops.items[0]);
  if (top.has(1236)) throw new Error("a CID font is not handled");
  const chars = index(cff, top.get(17)[0]);
  const [size, at] = top.get(18);
  const priv = dict(cff, [at, at + size]);
  const locals = priv.has(19) ? index(cff, at + priv.get(19)[0]) : { items: [] };
  const bias = (n) => (n < 1240 ? 107 : n < 33900 ? 1131 : 32768);
  const used = { local: new Set(), global: new Set() };
  const walk = ([from, to], state) => {
    for (let i = from; i < to;) {
      const b = cff[i];
      if (b === 28) { state.stack.push(cff.readInt16BE(i + 1)); i += 3; }
      else if (b === 255) { state.stack.push(cff.readInt32BE(i + 1) / 65536); i += 5; }
      else if (b >= 32) {
        if (b <= 246) { state.stack.push(b - 139); i++; }
        else if (b <= 250) { state.stack.push((b - 247) * 256 + cff[i + 1] + 108); i += 2; }
        else { state.stack.push(-(b - 251) * 256 - cff[i + 1] - 108); i += 2; }
      } else if (b === 10 || b === 29) {
        const list = b === 10 ? locals : globals;
        const n = state.stack.pop() + bias(list.items.length);
        used[b === 10 ? "local" : "global"].add(n);
        walk(list.items[n], state);
        i++;
        if (state.done) return;
      } else if (b === 11) return;
      else if (b === 14) { state.done = true; return; }
      else if (b === 19 || b === 20) { state.stems += state.stack.length >> 1; state.stack = []; i += 1 + Math.ceil(state.stems / 8); }
      else {
        if (b === 1 || b === 3 || b === 18 || b === 23) state.stems += state.stack.length >> 1;
        state.stack = [];
        i += b === 12 ? 2 : 1;
      }
    }
  };
  chars.items.forEach((item, g) => { if (kept.has(g)) walk(item, { stack: [], stems: 0, done: false }); });
  const blank = ([from, to], first) => { if (to > from) { cff.fill(0, from, to); cff[from] = first; } };
  chars.items.forEach((item, g) => { if (!kept.has(g)) blank(item, 14); });
  locals.items.forEach((item, n) => { if (!used.local.has(n)) blank(item, 11); });
  globals.items.forEach((item, n) => { if (!used.global.has(n)) blank(item, 11); });
  return cff;
}

const base128 = (n) => { const out = [n & 0x7f]; while ((n >>>= 7)) out.unshift((n & 0x7f) | 0x80); return Buffer.from(out); };
function woff2(flavor, list) {
  const directory = Buffer.concat(list.map(([tag, data]) => {
    const known = KNOWN.indexOf(tag);
    return Buffer.concat([Buffer.from([known < 0 ? 63 : known]), known < 0 ? Buffer.from(tag, "latin1") : Buffer.alloc(0), base128(data.length)]);
  }));
  const packed = brotliCompressSync(Buffer.concat(list.map(([, d]) => d)), { params: { [constants.BROTLI_PARAM_QUALITY]: 11, [constants.BROTLI_PARAM_MODE]: constants.BROTLI_MODE_FONT } });
  const length = (48 + directory.length + packed.length + 3) & ~3;
  const head = Buffer.alloc(48);
  head.write("wOF2", 0, "latin1");
  head.writeUInt32BE(flavor, 4);
  head.writeUInt32BE(length, 8);
  head.writeUInt16BE(list.length, 12);
  head.writeUInt32BE(12 + list.length * 16 + list.reduce((n, [, d]) => n + ((d.length + 3) & ~3), 0), 16);
  head.writeUInt32BE(packed.length, 20);
  head.writeUInt16BE(1, 24);
  return Buffer.concat([head, directory, packed, Buffer.alloc(length - 48 - directory.length - packed.length)]);
}

const codes = RANGES.flatMap(([a, b]) => Array.from({ length: b - a + 1 }, (_, i) => a + i));
for (const [from, to] of FONTS) {
  const file = readFileSync(`${FROM}${from}.otf`);
  const list = tables(file);
  const get = (tag) => list.find(([t]) => t === tag)[1];
  const kept = closure(get("GSUB"), glyphsFor(get("cmap"), codes));
  blankCff(get("CFF "), kept);
  const out = woff2(file.readUInt32BE(0), list);
  writeFileSync(new URL(`../fonts/${to}.woff2`, import.meta.url), out);
  console.log(to, kept.size, "glyphs", out.length, "bytes");
}
