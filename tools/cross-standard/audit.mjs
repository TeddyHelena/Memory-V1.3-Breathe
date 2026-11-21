#!/usr/bin/env node
/**
 * audit.mjs —— 「硅基拍档 10.6」包内三份 PowerShell 体检脚本的 Node 逐条照抄实现
 *
 * 判据来源（只读，改判据一律要在这里写明）：
 *   /tmp/silicon-1006/工具/check_pointers.ps1          门禁① 指针体检
 *   /tmp/silicon-1006/工具/check_counts.ps1            门禁③ 计数体检
 *   /tmp/silicon-1006/工具/check_positive_control.ps1  门禁⑤ 阳性对照（作者自己标「最要紧的一条」）
 *   /tmp/silicon-1006/工具/audit_excludes.json         例外清单（三类正当例外）
 * 已实现：门禁① 指针体检、**门禁② 落点体检（A-4，照抄 check_landing.ps1；第一版只量不治）**、门禁③ 计数体检、门禁⑤ 阳性对照。
 * 本轮**不实现**：门禁④/⑥/⑦ 结构清单比对（check_structure.ps1）。
 *   门禁⑤ 的七组标本一律照抄搬过来；其中落在本文件两个检查器上的三组（①③⑤）真跑，
 *   另外四组（②④⑥⑦）如实标「未运行」，**不假装跑过、不算通过也不算失败**。
 *
 * ── PS → Node 的语义对齐（这几条不是判据改动，是语言差异）────────────────
 *   · PS 的 -match / -replace / -like 一律【大小写不敏感】⇒ 所有正则都带 i 旗标。
 *   · -replace 是全局替换 ⇒ 对应的 JS 正则带 g 旗标；-match 不是 ⇒ 不带 g。
 *   · $Matches[1] / .Groups[1] ⇒ m[1]。
 *   · ConvertFrom-Json ⇒ JSON.parse。
 *   · PowerShell 的哈希字面量 @{} 的键【大小写不敏感】（$h['A'] 能查到 $h['a']）
 *     ⇒ basenames / seen / secCache 一律用小写键归一。
 *   · PS 的 -like 通配符（* ? [a-z] [!a-z]）⇒ 见 wildcardRe()，* 跨目录分隔符。
 *   · ⚠️ \w：.NET 的 \w 是 Unicode 词字符（含 CJK），JS 的 \w 只有 ASCII
 *     ⇒ 用 W = [\p{L}\p{Mn}\p{Nd}\p{Pc}] 顶上（u 旗标）。不顶就会把
 *     `个人配置层/时间戳.md` 从中间截成 `间戳.md`，凭空多出一批「文件级指空」。
 *   · ⚠️ [int] 转型：PowerShell 的 [int](5/3) = 2（就近取整），不是截断。
 *
 * ── 主动偏离原判据的地方（代码里也各有一条 `⚠️ 我们的修正：……（原因……）` 单行注释）──────
 *   全部列在下面的 DEVIATIONS 里，运行末尾打印、--json 里也有；语言差异单独列在 ALIGNMENTS
 *   （那一条不是改判据，是 .NET/PowerShell 与 Node 的语义差）。
 *
 * 用法：
 *   node audit.mjs --theirs <他们的库> --ours <我们的库> [--json] [--positive-control-only] [--keep-work]
 *   默认 theirs=/tmp/silicon-1006，ours=~/Documents/Obsidian Vault/00_记忆系统
 * 退出码：0 = 两边都没指空/不一致且阳性对照全过；1 = 脚本自身出错（读数不完整）；
 *         2 = 有指空／不一致，或阳性对照有空转/误报；3 = 参数或库根错。
 */

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { landingAudit, DEVIATIONS as LANDING_DEVIATIONS, OUR_TREES as LANDING_TREES, THEIR_RUNTIME_PREFIXES } from './landing.mjs'

// ════════════════════════════════════════════════════════════════════════
// 0. 偏离清单（唯一事实源；代码里对应的那一行也标了 `// ⚠️ 我们的修正：`）
// ════════════════════════════════════════════════════════════════════════
const DEVIATIONS = [
  '$mBr 残留（check_pointers.ps1:227-229 / 245）：原脚本的 $mBr 只在「§号没匹配上」那一支才赋值，于是「§号匹配上了、但落在小句切断点之后」时，245 行的 elseif 会读到【上一轮残留】的 $mBr（跨行、跨文件一直留着）。原因：那是变量残留不是判据 —— 这里每条 tail 独立取 bracket 匹配（新值或 null），不复用残留值。',
  '文件枚举顺序：原脚本用 Get-ChildItem，顺序由文件系统给（NTFS 上接近字典序，但不保证）。原因：同一份输入两次跑读数必须逐字一致，所以显式按路径排序后再走。',
  '符号链接目录：原脚本 -Recurse 会跟进去。原因：防目录环 —— 这里不跟，符号链接只当文件看。',
  '-Filter *.md 的 Windows 怪癖：Get-ChildItem -Filter 在 Windows 上会连 8.3 短名一起匹配。原因：那是文件系统的怪癖、不是判据，这里按「名字以 .md 结尾（不区分大小写）」判。',
  '裸路径前缀表参数化（$rxBare）：原脚本把 系统-配置层|个人配置层|工具|节律部署_心跳_每日记录 写死在正则里。原因：两库命名习惯不同，按用户名点改成按库传入；他们那份逐字保留原样，日期式 [0-9]{2}[\\u4e00-\\u9fff]{2,20} 与 \\.agents/skills 两个分支也原样保留。',
  '两库扫描口径不同：他们照抄原脚本（**/*.md，排除 .obsidian/、.agents/）；我们另加排除 _backup/、.git/ 与路径含 .bak 的。原因：用户指定（我们的库里 .bak 快照目录有 807 份 md，不排除就没法比）。',
  '例外清单定位：原脚本默认取脚本自己同目录的 audit_excludes.json。原因：我们的库没有 工具/ 这一层，所以按 <vault>/工具/audit_excludes.json → <vault>/audit_excludes.json 顺序找，找不到就按空清单继续（与原脚本一样只提示、不改退出码）；两边都不会去借对方的清单。',
  '【A-3 · 2026-10-09】左边界补 \p{Pd}（破折/连字符）：原脚本（及本文件修复前）会让 `Memory-S2-Scoped-…` 从 `-` 之后被切开、抽成 `S2-Scoped-…`（`2026-09-02_…` 同理）。原因：切完按基名匹配不上 ⇒ **假指空**。实证：p26:35、l48:66。',
  '【A-3 · 2026-10-09】名字字符类补排除 `[` `]` `《` `》` `〈` `〉`：修复前 `[VERIFICATION.md`（左括号被吃进名字）与 `部署与安装步骤见《记忆植入Harness_系统指南.md`（动词+书名号）都会抽错。实证：README_交付版:426、记忆插件使用指南_v1:4、会话存档:41。',
  '【A-3 · 2026-10-09】裸路径前缀白名单按我们库的实际顶层目录补齐（加了 04_研究与报告 / recent_memory / locked / raw_memory）：修复前 `04_研究与报告/…` 这类路径形态解析不了 ⇒ 假指空。',
  '【A-3 · 2026-10-09】上下文豁免（RX_CTX_EXEMPT）两处放宽：① 词表补我们结论文档的判类词（抽取到的名字/判类/引用示例/真指空/包外引用/假阳/写法）——我们的《基线读数》《工具缺陷清单》会**复述抽取到的名字**，那不是指向性指针（属「规则举例」类，计入豁免桶、**可见**）；② 判定改看**整行**（textFull），修复前只看行首 70 字，而我们的表格行很长、判类词在行尾 ⇒ 被切掉 ⇒ 引用示例被误报成指空。⚠️ 上报文本仍是原来的 70 字窗口，读数口径不变。',
  '新增的交付形态：--json / --positive-control-only / --keep-work / --min-hit N / --excludes-theirs / --excludes-ours。原因：命令行交付需要；读数本身逐项对齐原脚本，--min-hit 对应原脚本的 -MinHit（默认 2）。',
  '未实现（如实标注，不当通过）：门禁④/⑥/⑦ 结构清单比对（check_structure.ps1）。门禁⑤ 里对应这三组的 6 例一律标「未运行」。（门禁② 落点体检已于 A-4 落地，对应 2 例已跑、已过。）',
];

// PS→Node 的语义对齐：这些**不是**判据改动，是语言差异（原脚本跑在 .NET/PowerShell 上）
const ALIGNMENTS = [
  'PS 的 -match / -replace / -like 一律大小写不敏感 ⇒ 所有正则带 i 旗标。',
  '.NET 的 \\w = [\\p{L}\\p{Mn}\\p{Nd}\\p{Pc}]（含 CJK），JS 的 \\w 只有 [A-Za-z0-9_] ⇒ 用 W_NOT_PRE 顶上（u 旗标）。',
  'PS 的 [int](5/3) = 2（就近取整，.NET Convert），不是截断 ⇒ 行号分档用 Math.round。',
  'PS 的哈希字面量 @{} 键大小写不敏感（$h["A"] 查得到 $h["a"]）⇒ basenames / seen / secCache 用小写键归一。',
  '.NET 的 String.StartsWith / Contains / LastIndexOf 是大小写敏感的 ⇒ 那几处照旧敏感（没跟着 -like 一起放宽）。',
  '路径分隔符：原脚本面向 Windows（内部一律 `\\`）⇒ 这里内部统一 `/`，凡走 -like 比对时 pattern 与值都先归一。',
  'PS 的 -replace 是全局替换 ⇒ 对应的 JS 正则带 g；-match 不是 ⇒ 不带 g。',
  '$Matches[1] / .Groups[1] ⇒ m[1]；ConvertFrom-Json ⇒ JSON.parse；ReadAllLines ⇒ 吃掉 BOM 后按 \\r\\n|\\n|\\r 切。',
];

// ════════════════════════════════════════════════════════════════════════
// 1. PS 语义小工具
// ════════════════════════════════════════════════════════════════════════
function psRx(src, flags = '') {
  const f = new Set(flags.split(''));
  f.add('i'); // PS 的 -match/-replace/-like 一律大小写不敏感
  f.add('u'); // ⚠️ 语言差异（不是判据改动）：.NET 的 \w 是 Unicode 词字符，JS 的 \w 只有 ASCII。
  return new RegExp(src, [...f].join(''));   // 带 u 旗标才能用 \p{...}，见下面 W 的定义
}
// .NET 的 \w 逐字等价物：\w = [\p{L}\p{Mn}\p{Nd}\p{Pc}]（CJK 属 \p{L}）
// ⚠️ 语言差异（**不是**判据改动）：JS 的 \w 只等于 [A-Za-z0-9_]，直接用会把
//   `个人配置层/时间戳.md` 这种指针【从中间截断】成 `间戳.md`（实测：他们库里 26 条
//   「文件级指空」里有 26 条、我们库里 11 条里有 4 条都是这么冒出来的假阳）。
//   原脚本跑在 .NET 上，`时` 是 \w ⇒ 那个 lookbehind 会挡住截断匹配 ⇒ 这里必须同样挡住。
const W = '[\\p{L}\\p{Mn}\\p{Nd}\\p{Pc}]';
// .NET 的 `(?<![\w`/\\])` 逐字等价物（把 \w 展开进同一个字符类）
// 【Audit · A-3 修正】左边界补 `\p{Pd}`（破折/连字符）：
// 修复前 `Memory-S2-Scoped-…` 会被从 `-` 之后切开、抽成 `S2-Scoped-…`（同样的还有 `2026-09-02_…` → `09-02_…`），
// 切完按基名匹配不上 ⇒ **假指空**。实证：p26:35 与 l48:66 两条。
const W_NOT_PRE = '(?<![\\p{L}\\p{Mn}\\p{Nd}\\p{Pc}\\p{Pd}`/\\\\])';
/** = [regex]::Matches($s)：不重叠、从左到右扫完（matchAll 内部会克隆，故无 lastIndex 残留） */
function all(re, s) {
  const f = re.flags.includes('g') ? re.flags : re.flags + 'g';
  return [...s.matchAll(new RegExp(re.source, f))];
}
function escapeRe(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
/** 分隔符归一：判断一律走 `/`，让原脚本里写死的 `\\` 通配模式照样能用 */
function normSep(s) {
  return String(s).replace(/\\/g, '/');
}
const _wcCache = new Map();
/** PS 的 -like 通配符 → 正则：* ⇒ .*（跨分隔符）、? ⇒ .、[abc]/[!abc] ⇒ 字符类、其余字面 */
function wildcardRe(pat) {
  const p = normSep(pat);
  if (_wcCache.has(p)) return _wcCache.get(p);
  let out = '';
  for (let i = 0; i < p.length; i++) {
    const c = p[i];
    if (c === '*') out += '.*';
    else if (c === '?') out += '.';
    else if (c === '[') {
      let j = i + 1;
      let cls = '';
      let neg = false;
      if (p[j] === '!') { neg = true; j++; }
      let closed = false;
      for (; j < p.length; j++) {
        if (p[j] === ']' && cls !== '') { closed = true; break; }
        cls += p[j];
      }
      if (closed) { out += '[' + (neg ? '^' : '') + cls.replace(/\\/g, '\\\\') + ']'; i = j; }
      else out += '\\[';
    } else out += escapeRe(c);
  }
  const re = new RegExp('^' + out + '$', 'i');
  _wcCache.set(p, re);
  return re;
}
function like(value, pat) {
  return wildcardRe(pat).test(normSep(value));
}
/** = [System.IO.File]::ReadAllLines()：吃掉 BOM，按 \r\n / \n / \r 切，末尾不补空行 */
function readLines(abs) {
  let s = fs.readFileSync(abs, 'utf8');
  if (s.charCodeAt(0) === 0xfeff) s = s.slice(1);
  const arr = s.split(/\r\n|\n|\r/);
  if (arr.length && arr[arr.length - 1] === '') arr.pop();
  return arr;
}
function isFileOrDir(p) {
  try { return fs.statSync(p); } catch { return null; }
}
function leafOf(p) {
  const s = normSep(p);
  const i = s.lastIndexOf('/');
  return i < 0 ? s : s.slice(i + 1);
}

// ════════════════════════════════════════════════════════════════════════
// 2. 收集 *.md —— 照抄 check_pointers.ps1:54-59 / check_counts.ps1:56-61
//    $allFiles = Get-ChildItem -LiteralPath $root -Recurse -Filter *.md -Force |
//      where( rel 不以 .obsidian\ 或 .agents\ 开头  且  rel 不被 scanExcludeDirs 命中 )
//    ⚠️ scanExcludeDirs 只作用在【文件】的 rel 上（原脚本就是只过滤文件），
//       所以这里不拿它剪枝目录 —— 否则「数据」这种命中目录不命中文件的模式会少扫一片。
// ════════════════════════════════════════════════════════════════════════
const RX_BUILTIN_HIDDEN = /^\.obsidian\/|^\.agents\//;

function makeScanPolicy({ scanExcludeDirs = [], extraExcludeDirNames = [], extraExcludeSubstr = [] } = {}) {
  return {
    skipDir(rel, name) {
      if (extraExcludeDirNames.includes(name)) return true;
      return false; // .obsidian / .agents 在 skipFile 里按原脚本的前缀判据处理
    },
    skipFile(rel) {
      if (RX_BUILTIN_HIDDEN.test(rel)) return true; // 照抄 $rel -match '^\.obsidian\\' / '^\.agents\\'
      for (const pat of scanExcludeDirs) if (like(rel, pat)) return true;
      for (const s of extraExcludeSubstr) if (rel.includes(s)) return true;
      return false;
    },
  };
}

function collectMd(root, policy) {
  const out = [];
  const walk = (dir, rel) => {
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; } // -ErrorAction SilentlyContinue
    // ⚠️ 我们的修正：显式按路径排序（原因：Get-ChildItem 的顺序由文件系统给、不保证稳定，
    //   同一份输入两次跑读数得逐字一致。见偏离清单第 2 条。）
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const e of entries) {
      const r = rel ? rel + '/' + e.name : e.name;
      const abs = path.join(dir, e.name);
      let isDir = e.isDirectory();
      let isFile = e.isFile();
      if (e.isSymbolicLink()) {
        const st = isFileOrDir(abs);
        if (!st) continue;
        // ⚠️ 我们的修正：不跟符号链接目录（原因：防目录环；原脚本 -Recurse 会跟进去。见偏离清单第 3 条。）
        if (st.isDirectory()) continue;
        isFile = st.isFile();
        isDir = false;
      }
      if (isDir) {
        if (policy.skipDir(r, e.name)) continue;
        walk(abs, r);
      } else if (isFile && e.name.toLowerCase().endsWith('.md')) {
        // ⚠️ 我们的修正：按「以 .md 结尾」判，不用 Get-ChildItem -Filter 的短名怪癖
        //   （原因：8.3 短名是 Windows 文件系统的脾气，不是判据。见偏离清单第 4 条。）
        if (policy.skipFile(r, e.name)) continue;
        out.push(r);
      }
    }
  };
  walk(root, '');
  return out;
}

// ════════════════════════════════════════════════════════════════════════
// 3. 门禁① 指针体检 —— check_pointers.ps1 的逐条照抄
// ════════════════════════════════════════════════════════════════════════
// 抽取用正则（原样搬：check_pointers.ps1:151-153）
const RX_TICK = psRx('`([^`\\r\\n]{1,140}?\\.md)`');
// 【Audit · A-3 修正】名字字符类补排除 `[` `]` `《` `》` `〈` `〉`：
// 修复前 `[VERIFICATION.md`（左括号被吃进名字）、`部署与安装步骤见《记忆植入Harness_系统指南.md`（动词+书名号）都会抽错。
const RX_PLAIN = psRx(W_NOT_PRE + '([^\\s`（）()【】「」，。；：、/\\\\>\\[\\]《》〈〉]{1,40}?\\.md)');
// 裸路径式：前缀表按库传（原脚本写死，见偏离清单）
function rxBareFor(prefixes) {
  // ⚠️ 我们的修正：前缀表改成按库传入（原因：两库命名习惯不同，用户指定；他们那份逐字保留原样。见偏离清单第 5 条。）
  const alts = ['[0-9]{2}[\\u4e00-\\u9fff]{2,20}', ...prefixes.map(escapeRe), '\\.agents/skills'];
  return psRx(W_NOT_PRE + '((?:' + alts.join('|') + ')[/\\\\][^\\s`（）()【】「」，。；：、\\[\\]《》〈〉]{1,80}?\\.md)');
}
const RX_VERB = psRx('(见|详见|逐字见|参见|指向|落点|写入点|存到|存进|写入|落到|落在|放进|读回)');
const RX_SEC_NUM = psRx('§\\s*([0-9一二三四五六七八九十]+(?:\\.[0-9]+)?(?:[·\\.][0-9一二三四五六七八九十]+)?)');
const RX_SEC_BRACKET = psRx('[「『]([^」』\\r\\n]{1,40}?)[」』]\\s*(那一?[节块表栏处]|那一张?表)');
const RX_ROW_REF = psRx('[「『]([^」』\\r\\n]{1,40}?)[」』]\\s*(那一?[行格列项条句]|那一?[行格列项条句]的)');
const RX_CLEAN_LEAD = psRx('^[^\\u4e00-\\u9fffA-Za-z_0-9]{0,6}');
const RX_BAD_SHAPE = psRx('[＝=：:，。；？?！!～~→⇒|\\*「」『』【】（）()]');
// 【Audit · A-3 修正】在原表后面补**我们结论文档的判类词**：
// 我们的《基线读数》《工具缺陷清单》里会**复述抽取到的名字**（表格单元格里写「抽取到的名字 / 判类」），
// 那些名字不是指向性指针 ⇒ 归「规则举例」类（计入豁免桶，**可见**，⛔ 不是静默丢掉）。
const RX_CTX_EXEMPT = psRx('留底|迁移前|那个包|别的包|外部件|包外|不是本包|新包里|旧包里|存在才读|用户自己|举例|例：|例:|模板占位|写法示例|假设|比如|那条升级线|288|随包|装配'
  + '|抽取到的名字|判类|引用示例|真指空|包外引用|假阳|写法');
const RX_LEAD_VERB = psRx('(写入|写进|存到|存进|落到|落在|读回|读|查|见|指向)$');
const RX_ROW_GAP = psRx('那[一行格列项条句节块表栏处]|开头|末尾|末行|最后|后文|前文|本行|本句|这一[一行格列项条句节块表栏处]');
const RX_CLEAN_GAP = psRx('^[\\s`「『（(、·＊*]*$');
const RX_LEAD_VERB_NAME = psRx('^(写入|写进|存到|存进|落到|落在|读回|查看|新建|创建)(.{3,})$');
const RX_PLACEHOLDER_NAME = psRx('[<>\\[\\]]');
// ⚠️ 这个 $rxCtxExempt2 在原脚本里也是【定义了、一处都没用】（check_pointers.ps1:369）——
//   照抄保留，免得读者以为是我们漏了；门禁①实际只用上面的 $rxCtxExempt。
const RX_CTX_EXEMPT2 = psRx('路径写法|反引号|裸基名|包内外|不在包|那一格|写法示例|占位|举例|例：|例:');
// 节标记用（check_pointers.ps1:85-88）
const RX_SEC_HEAD = psRx('^\\s*#{1,6}\\s*(.+)$');
const RX_SEC_HASH = psRx('^(§[0-9一二三四五六七八九十]+(\\.[0-9]+)?[·\\.]?[0-9一二三四五六七八九十]*)\\s');
const RX_SEC_DOTNUM = psRx('^([0-9]+\\.[0-9]+)\\s');
const RX_SEC_BOLD = psRx('^\\*\\*(.+?)\\*\\*');
const RX_STRIP_QUOTE = psRx('^[>|\\s]+');

const CN_DIGIT = { 一: '1', 二: '2', 三: '3', 四: '4', 五: '5', 六: '6', 七: '7', 八: '8', 九: '9', 十: '10' };

function convertCnDigits(s) {
  let o = s;
  for (const [k, v] of Object.entries(CN_DIGIT)) o = o.split(k).join(v);
  return o;
}
/** Get-SectionNumber（check_pointers.ps1:102-111） */
function getSectionNumber(s) {
  let t = String(s).trim();
  t = t.replace(psRx('^#+\\s*'), '');
  t = t.replace(psRx('^§\\s*'), '');
  t = convertCnDigits(t);
  t = t.split('·').join('.');
  const m = psRx('^([0-9]+(?:\\.[0-9]+)*)').exec(t);
  return m ? m[1] : '';
}
/** Normalize-SectionText（check_pointers.ps1:112-126）：只去装饰与标点，不做中文数字转写 */
function normalizeSectionText(s) {
  let t = String(s).trim();
  t = t.replace(psRx('^[#\\*\\s「『]+'), '');
  t = t.replace(psRx('^§\\s*'), '');
  t = t.replace(psRx('[」』\\*\\s]+$'), '');
  t = t.replace(psRx('[（(][^（()）]*[）)]\\s*$'), '');
  t = t.replace(psRx('[·\\.]', 'g'), '');
  t = t.replace(psRx('[\\s、，,：:（（））「」『』]', 'g'), '');
  return t;
}
function isLegalPath(p) {
  // Test-LegalPath（check_pointers.ps1:371-378）
  if (!p || !p.trim()) return false;
  return !/[<>[\]|?*]/.test(p);
}

function pointerAudit({ root, rels, ex, barePrefixes = [] }) {
  // ⚠️ scanExcludeDirs 不在这里用：原脚本是在 Get-ChildItem 那一步筛的，本文件在 collectMd() 里筛。
  const exPathPatterns = ex.exemptPathPatterns || [];
  const exDynamicPatterns = ex.dynamicNamePatterns || [];
  const exExemptFiles = ex.exemptTargetFiles || [];
  const testPathExempt = (p) => exPathPatterns.some((pat) => like(p, pat));
  const testDynamicName = (n) => exDynamicPatterns.some((pat) => like(n, pat));
  const testNameExempt = (n) => exExemptFiles.some((pat) => like(n, pat));

  const RX_BARE = rxBareFor(barePrefixes);

  // $basenames（check_pointers.ps1:60-64）：小写键，同 PS @{} 的大小写不敏感
  const basenames = new Map();
  for (const rel of rels) {
    const nm = leafOf(rel);
    const k = nm.toLowerCase();
    if (!basenames.has(k)) basenames.set(k, []);
    basenames.get(k).push(rel);
  }

  // 节标记索引（check_pointers.ps1:66-93）
  const secCache = new Map();
  function getSectionBadges(relPath) {
    const ck = relPath.toLowerCase();
    if (secCache.has(ck)) return secCache.get(ck);
    const badges = [];
    for (const ln of readLines(path.join(root, relPath))) {
      let t = ln.trim();
      t = t.replace(RX_STRIP_QUOTE, '');
      let bad = null;
      let m;
      if ((m = RX_SEC_HEAD.exec(ln))) bad = m[1].trim();
      else if ((m = RX_SEC_HASH.exec(t))) bad = m[1];
      else if ((m = RX_SEC_DOTNUM.exec(t))) bad = m[1];
      else if ((m = RX_SEC_BOLD.exec(ln))) bad = m[1].trim();
      if (bad) badges.push(bad);
    }
    secCache.set(ck, badges);
    return badges;
  }
  /** Test-Section（check_pointers.ps1:127-148） */
  function testSection(relPath, token) {
    const badges = getSectionBadges(relPath);
    const tk = String(token).trim();
    const tkNum = getSectionNumber(tk);
    const tkTxt = normalizeSectionText(tk);
    for (const b of badges) {
      if (tkNum !== '') {
        const bNum = getSectionNumber(b);
        if (bNum !== '' && bNum === tkNum) return true;
      }
      if (tkTxt.length >= 2) {
        const bTxt = normalizeSectionText(b);
        if (bTxt !== '') {
          if (bTxt.startsWith(tkTxt)) return true; // .NET StartsWith：大小写敏感，照旧
          if (tkTxt.length >= 4 && tkTxt.startsWith(bTxt) && bTxt.length >= 4) return true;
          if (tkTxt.length >= 4 && bTxt.includes(tkTxt)) return true;
        }
      }
      if (like(b, '*' + tk + '*')) return true;
    }
    return false;
  }

  // ── 抽取（check_pointers.ps1:174-330）──
  const records = [];
  const refs = []; // $refs：本行出现的文件名，供节式指针就近绑定；逐行清空
  for (const rel of rels) {
    const lines = readLines(path.join(root, rel));
    for (let i = 0; i < lines.length; i++) {
      let line = lines[i];
      if (!line.trim()) continue; // IsNullOrWhiteSpace
      // 全角点 U+FF0E 视同半角点之后再抽（只在内存里归一，不改盘上文件）
      line = line.split('\uFF0E').join('.');
      let txt = line.trim();
      if (txt.length > 70) txt = txt.slice(0, 70);

      const tokens = [];
      for (const m of all(RX_TICK, line)) tokens.push({ n: m[1], i: m.index });
      if (tokens.length === 0) {
        for (const m of all(RX_BARE, line)) tokens.push({ n: m[1], i: m.index });
        for (const m of all(RX_PLAIN, line)) tokens.push({ n: m[1], i: m.index });
      }

      // 一、动作式指针（check_pointers.ps1:198-249）
      if (tokens.length > 0) {
        const verbPos = [];
        for (const m of all(RX_VERB, line)) verbPos.push(m.index);
        const sorted = tokens.slice().sort((a, b) => a.i - b.i); // Sort-Object 稳定
        for (let ti = 0; ti < sorted.length; ti++) {
          const name = sorted[ti].n;
          const pos = sorted[ti].i;
          let hasVerb = false;
          for (const vp of verbPos) if (Math.abs(vp - pos) <= 20) { hasVerb = true; break; }
          if (!hasVerb) continue;
          const pre = line.slice(0, pos);
          if (RX_LEAD_VERB.test(pre)) continue;
          const mLead = RX_LEAD_VERB_NAME.exec(name);
          if (mLead) continue;
          const spanEnd = ti + 1 < sorted.length ? sorted[ti + 1].i : line.length;
          let spanLen = Math.min(140, spanEnd - pos);
          if (spanLen < 1) spanLen = Math.min(140, line.length - pos);
          const tail = line.slice(pos, pos + spanLen);
          let secToken = '';
          const mSec = RX_SEC_NUM.exec(tail);
          let mBr = null;
          if (mSec) secToken = '§' + mSec[1];
          else {
            mBr = RX_SEC_BRACKET.exec(tail);
            // ⚠️ 我们的修正：原脚本的 $mBr 只在上面这一支才赋值，别处会读到上一轮的残留 Match；
            //   这里每条 tail 独立取（没走这一支就是 null），不复用残留值。
            if (mBr) secToken = mBr[1];
          }
          // 节号只能绑在【同一小句】里的那个文件名上（check_pointers.ps1:230-247）
          if (secToken !== '') {
            const lead = line.slice(pos, pos + spanLen);
            let cut = lead.length;
            for (const ch of ['，', '、', '。', '；', '：', '？', '！', '；', ',', ';', '?', '!']) {
              const ci = lead.indexOf(ch);
              if (ci >= 0 && ci < cut) cut = ci;
            }
            let secPos = -1;
            if (mSec && mSec.index < cut) secPos = mSec.index;
            else if (mBr && mBr.index < cut) secPos = mBr.index;
            if (secPos < 0) secToken = '';
          }
          records.push({ src: rel, line: i + 1, name, sec: secToken, text: txt, textFull: line, kind: '动作式' });
        }
        // 登记本行出现的文件名，供节式指针就近绑定（只在本行内有效，逐行清空）
        for (const tk of tokens) {
          let nm = tk.n.trim();
          nm = nm.replace(/\\/g, '/'); // 原脚本 '/'=>'\'；我们内部统一 '/'（见偏离清单）
          nm = nm.replace(/\*/g, '');
          nm = nm.replace(RX_CLEAN_LEAD, '');
          nm = nm.trim();
          const pre2 = line.slice(0, tk.i);
          if (RX_LEAD_VERB.test(pre2)) continue;
          if (RX_BAD_SHAPE.test(nm)) continue;
          if (nm.length < 3) continue;
          refs.push({ name: nm, pos: tk.i });
        }
      }

      // 二、节式指针（check_pointers.ps1:265-327）
      const secHits = [];
      for (const m of all(RX_SEC_NUM, line)) secHits.push({ tok: '§' + m[1], pos: m.index });
      for (const m of all(RX_SEC_BRACKET, line)) secHits.push({ tok: m[1], pos: m.index });
      for (const sh of secHits) {
        const winStart = Math.max(0, sh.pos - 14);
        const win = line.slice(winStart, sh.pos);
        if (psRx('本文件|本文|本节|本表|本协议|上面|前面|下面').test(win)) continue;
        const tailAfter = line.slice(sh.pos, sh.pos + Math.min(8, line.length - sh.pos));
        if (psRx('^[「『]?那[一行格节条块表列处]').test(tailAfter)) continue;
        let owner = '';
        let best = -1;
        let nextName = line.length;
        for (const rf of refs) if (rf.pos > sh.pos && rf.pos < nextName) nextName = rf.pos;
        for (const rf of refs) {
          if (rf.pos < sh.pos && rf.pos > best && sh.pos - rf.pos <= 30 && rf.pos < nextName) { best = rf.pos; owner = rf.name; }
        }
        let bindFailed = false;
        if (owner !== '') {
          let gap = line.slice(best, sh.pos);
          const mdIdx = gap.lastIndexOf('.md'); // .NET LastIndexOf：大小写敏感，照旧
          gap = mdIdx >= 0 ? gap.slice(mdIdx + 3) : '';
          let clean = RX_CLEAN_GAP.test(gap);
          let noMiddle = true;
          for (const rf of refs) if (rf.pos > best && rf.pos < sh.pos) { noMiddle = false; break; }
          if (RX_ROW_GAP.test(gap)) clean = false;
          if (!(clean && noMiddle)) { owner = ''; bindFailed = true; }
        } else {
          const win2 = line.slice(Math.max(0, sh.pos - 14), sh.pos);
          if (RX_ROW_REF.test(line) || RX_ROW_GAP.test(win2)) continue;
        }
        if (owner === '') {
          if (bindFailed) {
            const afterWin = line.slice(sh.pos, sh.pos + Math.min(20, line.length - sh.pos));
            if (RX_ROW_REF.test(line) || RX_ROW_GAP.test(afterWin)) continue;
          }
          owner = rel;
        }
        records.push({ src: rel, line: i + 1, name: owner, sec: sh.tok, text: txt, textFull: line, kind: '节式' });
      }
      refs.length = 0;
    }
  }

  // ── 逐条核 + 九个桶（check_pointers.ps1:332-448）──
  const tally = { okSec: 0, okFile: 0, badFile: 0, badSec: 0, exempt: 0, placeholder: 0, doubt: 0, doubtAfterFile: 0, dup: 0, unclassified: 0 };
  const badFile = [];
  const badSec = [];
  const seen = new Set(); // 小写键：PS @{} 大小写不敏感
  for (const r of records) {
    let bucket = '';
    let name = r.name.trim();
    name = name.replace(/^\.\//, '');
    name = name.replace(/\\/g, '/'); // 原脚本 '/'=>'\'（见偏离清单）
    name = name.replace(/\*/g, '');
    name = name.replace(RX_CLEAN_LEAD, '');
    name = name.trim();
    do {
      if (RX_BAD_SHAPE.test(name)) { bucket = 'doubt'; break; }
      if (name.length < 3) { bucket = 'doubt'; break; }
      // 【Audit · A-3 修正】判定看**整行**（textFull）：修复前只看行首 70 字，
      // 而我们的表格行很长、判类词（真指空/假阳/引用示例…）在行尾 ⇒ 被切掉 ⇒ 引用示例被误报成指空。
      // ⚠️ 上报的文本仍是原来的 70 字窗口（r.text）—— 读数口径不变，只放宽判定视野。
      if (RX_CTX_EXEMPT.test(r.text) || RX_CTX_EXEMPT.test(r.textFull || r.text)) { bucket = 'exempt'; break; }
      if (psRx('\\?\\.agents/|\\?\\.obsidian/').test(name)) { bucket = 'exempt'; break; }
      const dedupKey = `${r.src}|${r.line}|${name}|${r.sec}`.toLowerCase();
      if (seen.has(dedupKey)) { bucket = 'dup'; break; }
      seen.add(dedupKey);
      if (testDynamicName(name)) { bucket = 'exempt'; break; }
      if (testPathExempt(name)) { bucket = 'exempt'; break; }
      if (RX_PLACEHOLDER_NAME.test(name)) { bucket = 'placeholder'; break; }
      let target = '';
      const cand = path.join(root, name);
      const st = isLegalPath(cand) ? isFileOrDir(cand) : null;
      if (st && st.isFile()) target = name;
      else {
        const key = leafOf(name);
        const hits = basenames.get(key.toLowerCase());
        if (hits) {
          if (hits.length === 1) target = hits[0];
          else {
            let hit = null;
            for (const h of hits) if (name.length > key.length && like(h, '*' + name + '*')) { hit = h; break; }
            if (hit) target = hit;
            else { bucket = 'doubt'; break; }
          }
        }
      }
      if (!target) {
        if (testNameExempt(name)) { bucket = 'exempt'; break; }
        bucket = 'badFile';
        badFile.push(r);
        break;
      }
      if (r.sec !== '') {
        if (testSection(target, r.sec)) { bucket = 'okSec'; break; }
        // 下面两支：文件那一层已核到，只有节那一层判据不够硬 ⇒ 单列 doubtAfterFile（双重身份）
        //（PS 的 -eq 是大小写不敏感比较 ⇒ 这里也按大小写不敏感比）
        if (target.toLowerCase() === r.src.toLowerCase()) { bucket = 'doubtAfterFile'; break; }
        if (psRx('^§[0-9]+$').test(r.sec) && r.sec.length <= 3) { bucket = 'doubtAfterFile'; break; }
        bucket = 'badSec';
        badSec.push(r);
        break;
      }
      bucket = 'okFile';
    } while (false);
    if (bucket === '') bucket = 'unclassified';
    tally[bucket] = (tally[bucket] || 0) + 1;
  }

  const okSecCount = tally.okSec;
  const okFileOnly = tally.okFile;
  const doubtAfterFileN = tally.doubtAfterFile;
  const okFile = okSecCount + okFileOnly + doubtAfterFileN;
  const exempt = tally.exempt;
  const placeholder = tally.placeholder;
  const doubt = tally.doubt + doubtAfterFileN;
  const dupCount = tally.dup;
  const bad = badFile.length + badSec.length;
  const tot = records.length;
  const sumBucket = okSecCount + okFileOnly + doubtAfterFileN + badFile.length + badSec.length + exempt + placeholder + tally.doubt + dupCount;
  const sumHead = okFile + bad + exempt + placeholder + doubt + dupCount - doubtAfterFileN;

  return {
    root, tot, okFile, okSection: okSecCount, okFileOnly, doubtAfterFile: doubtAfterFileN,
    bad, badFileCount: badFile.length, badSecCount: badSec.length,
    exempt, placeholder, doubt, doubtShape: tally.doubt, dup: dupCount, unclassified: tally.unclassified,
    bucketTally: tally, sumBucket, sumHead, iter: records.length,
    badFile, badSec,
  };
}
/** 门禁① 的退出码（check_pointers.ps1:530-531） */
function pointerExitCode(res) {
  return res.bad > 0 ? 2 : 0;
}

// ════════════════════════════════════════════════════════════════════════
// 4. 门禁③ 计数体检 —— check_counts.ps1 的逐条照抄
// ════════════════════════════════════════════════════════════════════════
const RX_DECL = psRx('([0-9]{1,4}|[一二两三四五六七八九十]{1,3})\\s*(处|条|个|行|项|份|节|张|列|层|类|格|种|道|棵|批|组|遍|块)([\\u4e00-\\u9fffA-Za-z·]{0,6})');
const RX_NOT_COUNT = psRx('^(致|律|共|样|起|直|定|般|贯|概|并|同|旦|些|步|向)');
const RX_TRAIL_BAD = psRx('^(的|地|得|了|是|为|与|和|或|在|把|被|就|也|都|很|更|最|不|没|有|会|能|要|可|则|而|且|但|等|之|中|里|上|下|内|外|前|后|时|处|条|个|行|项|份|节|张|列|层|类|格|种)');
const RX_DEFINITE = psRx('(一共|共|同数|恰好|数出来|实测|只此|一个不多|恒为|固定|全包)');
const RX_PRONOUN = psRx('^(这|那|该|此|其|本|上|下|前|后|某|同|各|全|两|每)');
const RX_FUNC_LEAD = psRx('^(的|地|得|了|是|为|与|和|或|在|把|被|就|也|都|很|更|最|不|没|有|会|能|要|可|则|而|且|但|等|之|存|问|出|办|现|写|到|来|去|里|中|内|外|不)');
const RX_MORE_UNIT = psRx('^(列|行|格|项|条|个|份|节|张|层|类|种|块|遍|组|批|棵|道|处)');
const RX_GRID_WORD = psRx('^格(名|值|数|栏|位)');
const RX_LOOKS_LIKE_OBJ = psRx('^[\\u4e00-\\u9fffA-Za-z][\\u4e00-\\u9fffA-Za-z·]*$');
const RX_ONLY_STRUCT = psRx('^[逐同那这里读按自己写着办其某上述下前以和与的了个是为都才]+$');
const RX_UNIT_TAIL = psRx('(列|行|格|项|条|个|份|节|张|层|类|种)$');
const RX_DESC_SUFFIX = psRx('^(逐字|逐项|逐格|逐行|逐列|读法|同上|同前|见|按|写法|格数|段数|锚串|表头)');
const RX_LINE_HEAD = psRx('^\\s*#{1,6}\\s*(.+)$');
const RX_BACKTICK = /`[^`]*`/g; // 反引号串：全局替换成占位符
const PH = '\u0001'; // 不在汉字区里的一个字符，用来隔断匹配（原脚本用 [char]0x0001）

function countAudit({ root, rels, minHit = 2 }) {
  const rows = [];
  for (const rel of rels) {
    const lines = readLines(path.join(root, rel));
    let curHead = ''; // 闸门 9 用：本行往上最近一个标题行
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (!line.trim()) continue;
      const mh = RX_LINE_HEAD.exec(line);
      if (mh) {
        curHead = mh[1].trim();
        if (curHead.length > 24) curHead = curHead.slice(0, 24);
      }
      let plain = line.replace(RX_BACKTICK, PH);
      plain = plain.split('**').join('');
      for (const m of all(RX_DECL, plain)) {
        const num = m[1];
        const unit = m[2];
        let obj = m[3];
        let pre = '';
        if (m.index > 0) pre = plain.slice(m.index - 1, m.index);
        if (pre === '第') continue; // 序数不算计数
        if (pre === PH) pre = ''; // 占位符不当对象的第一个字
        if (/[\u4e00-\u9fff]/.test(pre)) obj = pre + obj;
        obj = obj.trim();
        if (obj === '') continue;
        // 闸门 6：继续往后取，把量词与格位字并进语义键
        const rest = plain.slice(m.index + m[0].length);
        let extra = '';
        if (RX_MORE_UNIT.test(obj)) {
          const mm = psRx('^([\\u4e00-\\u9fff]{1,6})').exec(rest);
          if (mm) extra = mm[1];
        } else if (RX_GRID_WORD.test(obj)) {
          extra = obj;
        }
        let objForKey = obj + '|' + extra;
        if (num === '一' && RX_NOT_COUNT.test(obj)) continue; // 闸门 3
        if (RX_TRAIL_BAD.test(obj)) continue;
        if (RX_PRONOUN.test(obj)) continue; // 闸门 5
        if (RX_FUNC_LEAD.test(obj)) continue; // 闸门 5
        if (!RX_LOOKS_LIKE_OBJ.test(obj)) continue;
        if (RX_ONLY_STRUCT.test(obj)) continue; // 闸门 7
        if (RX_UNIT_TAIL.test(obj) && RX_DESC_SUFFIX.test(extra)) continue; // 闸门 8
        // 闸门 11：对象就是「列/行/格/项」这一个格位字、后面还跟着列名清单的 ⇒ 表的规格
        if (psRx('^(列|行|格|项)$').test(obj) && psRx('^[:：]?\\s*[^\\s。；]{2,}').test(rest)) continue;
        // 闸门 11 之二：数字后面紧接着的就是量词，量词之后只剩标点与占位符（原文是一串反引号列名）
        if (obj.length >= 2 && RX_UNIT_TAIL.test(obj)) {
          let after = rest.split(PH).join('');
          after = after.replace(psRx('^[\\s:：／/｜|、，,。；;）)（(【】「」『』＊*]+'), '');
          if (after === '' || !/[\u4e00-\u9fff]/.test(after)) continue;
        }
        // 闸门 10：对象里的中文数字归一成阿拉伯数字再进分组键
        let objNum = obj;
        for (const [k, v] of Object.entries(CN_DIGIT)) objNum = objNum.split(k).join(v);
        // 闸门 12：算式里算出来的数不是声明数（数词前 1-3 字里出现「算」）
        //   原脚本：$plain.Substring([Math]::Max(0,$m.Index-3), [Math]::Min(3,$m.Index))
        //   ⚠️ PS 的 Substring 第二参是【长度】，JS 的 slice 第二参是【末位下标】——别照位置抄。
        if (m.index > 0) {
          const st = Math.max(0, m.index - 3);
          const before = plain.slice(st, st + Math.min(3, m.index));
          if (before.includes('算')) continue;
        }
        objForKey = objNum + '|' + extra + '|';
        // 闸门 9：把所在小节并进分组键
        const sectionKey = curHead !== '' ? curHead : '(文首)';
        let ctx = plain.trim();
        if (ctx.length > 70) ctx = ctx.slice(0, 70);
        ctx = ctx.split(PH).join('⟨…⟩');
        rows.push({
          src: rel, line: i + 1, num, unit, obj,
          key: `${unit}|${objForKey}|${sectionKey}`, section: sectionKey, text: ctx,
          definite: RX_DEFINITE.test(plain),
        });
      }
    }
  }

  // Sort-Object Src, Line | Group-Object {Src|Line|Num|Key} | 每组取第一条（check_counts.ps1:203）
  const sorted = rows.slice().sort((a, b) => {
    const x = a.src.toLowerCase(), y = b.src.toLowerCase();
    if (x !== y) return x < y ? -1 : 1;
    return a.line - b.line;
  });
  const dedup = new Map();
  for (const r of sorted) {
    const k = `${r.src}|${r.line}|${r.num}|${r.key}`.toLowerCase();
    if (!dedup.has(k)) dedup.set(k, r);
  }
  const uniqRows = [...dedup.values()];

  // Group-Object -Property Key
  const groups = [];
  const gmap = new Map();
  for (const r of uniqRows) {
    const k = r.key.toLowerCase();
    if (!gmap.has(k)) { const g = { name: r.key, rows: [] }; gmap.set(k, g); groups.push(g); }
    gmap.get(k).rows.push(r);
  }

  const badGroups = [];
  let badRowCount = 0;
  for (const g of groups) {
    if (g.rows.length < minHit) continue; // 原脚本的 -MinHit，默认 2
    const nums = uniqInsensitive(g.rows.map((r) => r.num));
    if (nums.length <= 1) continue;
    // "$($_.Src)#$([int]($_.Line / 3))"：⚠️ PowerShell 的 [int] 转型是【就近取整】
    //   （.NET Convert，.5 走银行家舍入），不是截断 —— 实测 [int](5/3)=2。
    //   行号是整数、除以 3 只可能是 x.0／x.33／x.67，永远碰不到 .5 ⇒ Math.round 与 [int] 逐例等价。
    const spots = uniqInsensitive(g.rows.map((r) => `${r.src}#${Math.round(r.line / 3)}`));
    if (spots.length < 2) continue; // 闸门 2：必须落在两处不同的位置
    const defCount = g.rows.filter((r) => r.definite).length;
    if (defCount < 1) continue;
    badGroups.push(g);
    badRowCount += g.rows.length;
  }

  return {
    root, minHit, declCount: uniqRows.length, groupCount: groups.length,
    badGroupCount: badGroups.length, badRowCount,
    rawRowCount: rows.length,
    groups, badGroups,
  };
}
/** Select-Object -Unique 的等价物：大小写不敏感去重，保留首次出现顺序 */
function uniqInsensitive(arr) {
  const seen = new Set();
  const out = [];
  for (const v of arr) {
    const k = String(v).toLowerCase();
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(v);
  }
  return out;
}
/** 门禁③ 的退出码（check_counts.ps1:237-245） */
function countExitCode(res) {
  return res.badGroups.length > 0 ? 2 : 0;
}

// ════════════════════════════════════════════════════════════════════════
// 5. 门禁⑤ 阳性对照 —— check_positive_control.ps1
//    标本逐字搬过来（下面 FIXTURES 里的字符串是从 .ps1 的 here-string 里原样抽出来的，
//    包括 `` `` `` 这种 PS 转义按 PS 规则还原之后的形态）。
// ════════════════════════════════════════════════════════════════════════
const FIXTURES = {
    "skeleton": {
      "工具/README.md": "# 工具集（对照库骨架）\n\n| 脚本 | 干什么 |\n|:--|:--|\n| `backup.ps1` | 备份 |\n",
      "系统-配置层/角色协议.md": "# 角色协议\n\n## 一、我的四个底色\n\n## 二、回复前用词自检\n",
      "系统-配置层/记忆系统.md": "# 记忆系统\n\n## 一、萃（萃取）\n\n## 二、觉（觉察）\n\n## 三、偏（偏差档案）\n\n## 四、与我的道 的分工\n"
    },
    "specimens": {
      "指针-坏标本.md": "# 指针坏标本（故意做坏：指一个对照库里没有的文件）\n\n- 你记得用户：记忆系统是你的命根，见 `系统-配置层/不存在的记忆系统.md`。\n- 你的角色特质与行为护栏：见 `系统-配置层/角色协议.md`。\n",
      "指针-好标本.md": "# 指针好标本（故意做好：指的都是对照库里真有的文件与真有的节）\n\n- 你的角色特质与行为护栏：见 `系统-配置层/角色协议.md`。\n- 记忆系统的口径：见 `系统-配置层/记忆系统.md` §四。\n",
      "落点-坏标本.md": "# 落点坏标本（故意做坏：只说这件事要做，不说东西落到哪）\n\n月度体检跑完之后，要把这一件事记下来。\n\n下一次升级的时候，要把水印尾行补上，补的动作只有一个。\n",
      "落点-好标本.md": "# 落点好标本（故意做好：每一处都写清了具体路径，且路径在盘上或有人建）\n\n月度体检报告要写入 `个人配置层/健康报告/YYYY-MM.md`。\n\n心跳日志要写入 `数据/心跳/logs/`（由心跳脚本第一次跑时自建）。\n",
      "计数-坏标本.md": "# 计数坏标本（故意做坏：同一件东西在两处写了不同的数）\n\n本节新增一条不变量：字段自愈一共补六处，一处都不许漏。\n\n本节收口：全包字段自愈一共要补七处，一处都不许漏。\n",
      "计数-好标本.md": "# 计数好标本（故意做好：同一件东西在两处写同一个数）\n\n本节新增一条不变量：字段自愈一共补六处，一处都不许漏。\n\n本节收口：全包字段自愈一共要补六处，一处都不许漏。\n",
      "结构-坏标本.md": "# 结构坏标本（故意做坏：结构图里列了一份对照库里没有的文件）\n\n```\n硅基拍档/\n├── README.md\n├── 工具/\n│   ├── README.md\n│   └── 体检门禁清单.md\n└── LICENSE\n```\n",
      "结构-好标本.md": "# 结构好标本（故意做好：结构图里列的都是对照库里真有的件）\n\n```\n硅基拍档/\n├── LICENSE\n├── 工具/\n│   ├── README.md\n│   └── audit_excludes.json\n└── 系统-配置层/\n    ├── 角色协议.md\n    └── 记忆系统.md\n```\n",
      "指针节级-坏标本.md": "# 指针节级坏标本（故意做坏：文件真在、而它里面根本没有这一节）\n\n- 记忆系统的口径：见 `系统-配置层/记忆系统.md` §九「不存在的第九节」那一节。\n",
      "指针节级-好标本.md": "# 指针节级好标本（故意做好：文件真在、那一节也真在）\n\n- 记忆系统的口径：见 `系统-配置层/记忆系统.md` §三「偏（偏差档案）」那一节。\n",
      "结构深层-坏标本.md": "# 结构深层坏标本（故意做坏：对照库里有一个深度 4 的文件，下面这张结构图一个字没提它）\n\n```\n硅基拍档/\n├── LICENSE\n├── 工具/\n│   ├── README.md\n│   └── audit_excludes.json\n└── 系统-配置层/\n    ├── 角色协议.md\n    └── 记忆系统.md\n```\n",
      "结构深层-好标本.md": "# 结构深层好标本（故意做好：连深度 4 的那一件也逐条点了名）\n\n```\n硅基拍档/\n├── LICENSE\n├── 工具/\n│   ├── README.md\n│   └── audit_excludes.json\n├── 系统-配置层/\n│   ├── 角色协议.md\n│   ├── 记忆系统.md\n│   └── 深层甲/\n│       └── 深层乙/\n│           └── 深层丙.md\n├── 甲-结构深层-坏标本.md\n└── 甲-结构深层-好标本.md\n```\n"
    },
    "skeletonExcludes": "{\n  \"scanExcludeDirs\": [\"_体检对照\\\\*\", \"标本\\\\*\"],\n  \"exemptTargetFiles\": [\"甲-*\"],\n  \"exemptPathPatterns\": [\"甲-*\"],\n  \"dynamicNamePatterns\": []\n}\n"
  };

/** New-Text：建目录 + 写 UTF-8 无 BOM（[System.IO.File]::WriteAllText + UTF8Encoding($false)） */
function newText(p, text) {
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, text, { encoding: 'utf8' }); // Node 默认不写 BOM ⇒ 与 UTF8Encoding($false) 一致
}
/** New-PkgFixture（check_positive_control.ps1:278-286）：组七的两座包根标本 */
function newPkgFixture(dir, extra) {
  fs.rmSync(dir, { recursive: true, force: true });
  newText(path.join(dir, 'LICENSE'), '对照库骨架，仅用于阳性对照。\n');
  newText(path.join(dir, '工具/README.md'), '# 工具集（对照库骨架）\n');
  newText(path.join(dir, '工具/audit_excludes.json'), '{ "scanExcludeDirs": [], "exemptTargetFiles": [], "exemptPathPatterns": [], "dynamicNamePatterns": [] }');
  newText(path.join(dir, '系统-配置层/角色协议.md'), '# 角色协议\n');
  newText(path.join(dir, '系统-配置层/记忆系统.md'), '# 记忆系统\n');
  if (extra) newText(path.join(dir, '系统-配置层/缺件标本.md'), '# 缺件标本（故意做坏：包里有、盘上没有）\n');
}

function runPositiveControl({ keepWork = false, barePrefixes = [], excludesForBoot = {} } = {}) {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'paidan-gate-positive-control-'));
  const base = path.join(work, '_对照库'); // 对照库根
  const bench = path.join(work, '标本'); // 标本架（在对照库【外面】）
  fs.mkdirSync(base, { recursive: true });
  fs.mkdirSync(bench, { recursive: true });
  // 原脚本这一段是「先把同名子树挪成带时间戳的备份、再建」；这里用一个全新的 mkdtemp ⇒ 无同名可挪。
  // ⛔ 一行都不动工作目录之外的东西。

  // ── 对照库 · 最小骨架 ──
  for (const [rel, body] of Object.entries(FIXTURES.skeleton)) newText(path.join(base, rel), body);
  newText(path.join(base, '工具/audit_excludes.json'), FIXTURES.skeletonExcludes);

  // ── 七组标本（每组一份坏的 + 一份好的），放在对照库外面的标本架上 ──
  const spec = {}; // 名 -> 绝对路径
  for (const [name, body] of Object.entries(FIXTURES.specimens)) {
    const p = path.join(bench, name);
    newText(p, body);
    spec[name] = p;
  }

  // ⑥ 深层多件那一棵子树：只在跑第六组时才建（跑完撤掉）
  const deepRoot = path.join(base, '系统-配置层/深层甲');
  const deepDir = path.join(deepRoot, '深层乙');
  const setDeepTree = (present) => {
    fs.rmSync(deepRoot, { recursive: true, force: true });
    if (present) newText(path.join(deepDir, '深层丙.md'), '# 深层丙（故意做坏：深度 4 的一个文件，结构图里一个字没提它）\n');
  };

  // ⑦ 两座包根标本
  const pkgGood = path.join(bench, '缺件-好标本-包');
  const pkgBad = path.join(bench, '缺件-坏标本-包');
  newPkgFixture(pkgGood, false);
  newPkgFixture(pkgBad, true);

  // 对照库自己的例外清单（扫描时把标本架排除掉）
  const libExcludesPath = path.join(base, '工具/audit_excludes.json');
  const libEx = JSON.parse(fs.readFileSync(libExcludesPath, 'utf8'));
  const libPolicy = makeScanPolicy({ scanExcludeDirs: libEx.scanExcludeDirs || [] });

  const logs = [];
  const log = (s) => { logs.push(s); };
  let lastOut = [];
  function invokeCase(scriptName, fixtureAbs) {
    let copied = '';
    if (fixtureAbs) {
      copied = path.join(base, '甲-' + leafOf(fixtureAbs));
      fs.copyFileSync(fixtureAbs, copied);
    }
    let code = 1;
    try {
      const rels = collectMd(base, libPolicy);
      if (scriptName === 'check_pointers.ps1') {
        const res = pointerAudit({ root: base, rels, ex: libEx, barePrefixes });
        code = pointerExitCode(res);
        lastOut = [
          `共 ${res.tot} 条指针 | 落地 ${res.okFile} 条 | 指空 ${res.bad} 条（文件级 ${res.badFileCount} + 节级 ${res.badSecCount}） | 例外豁免 ${res.exempt} 条（含占位模板名 ${res.placeholder} 条） | 存疑 ${res.doubt} 条`,
          ...res.badFile.map((b) => `  X ${b.src} 第 ${b.line} 行 -> 找不到 [${b.name}]  | ${b.text}`),
          ...res.badSec.map((b) => `  X ${b.src} 第 ${b.line} 行 -> [${b.name}] 里找不到节 ${b.sec}  | ${b.text}`),
        ];
      } else if (scriptName === 'check_landing.ps1') {
        // 【Audit · A-4】落点体检：照抄 check_landing.ps1 的退出码语义（0 无缺口 / 2 有缺口）
        const res = landingAudit({
          root: base, rels,
          trees: ['系统-配置层', '个人配置层', '工具', '数据', '节律部署_心跳_每日记录'],
          runtimePrefixes: THEIR_RUNTIME_PREFIXES,
          skipRel: () => false,
          isExempt: (p) => (libEx.exemptTargetFiles || []).some((pat) => like(p, pat))
            || (libEx.exemptPathPatterns || []).some((pat) => like(p, pat)),
          readFile: (rel) => { try { return fs.readFileSync(path.join(base, rel), 'utf-8') } catch { return null } },
        });
        const gaps = res.sentNoPath + res.makerMissing;
        code = gaps > 0 ? 2 : 0;
        lastOut = [
          `落点句 共 ${res.sentTotal} 句 | 有落点 ${res.sentWithPath} 句 | 无落点 ${res.sentNoPath} 句 | 创建承诺 ${res.creatorTotal} 句 | 落点无人建 ${res.makerMissing} 处 | 例外豁免 ${res.exempt} 处`,
          ...res.badNoPath.map((b) => `  X ${b.src} 第 ${b.line} 行 | ${b.text}`),
          ...res.badNoMaker.map((b) => `  X ${b.src} 第 ${b.line} 行 -> [${b.path}] 盘上没有 | ${b.text}`),
        ];
      } else if (scriptName === 'check_counts.ps1') {
        const res = countAudit({ root: base, rels });
        code = countExitCode(res);
        lastOut = [`声明 共 ${res.declCount} 条 | 分组 ${res.groupCount} 组 | 组内不一致 ${res.badGroupCount} 组 | 不一致条数 ${res.badRowCount} 条`];
        for (const g of res.badGroups) {
          lastOut.push(`  X 单位 [${g.rows[0].unit}] ＋ 对象 [${g.rows[0].obj}]：读到 ${uniqInsensitive(g.rows.map((r) => r.num)).length} 种数（${uniqInsensitive(g.rows.map((r) => r.num)).join(' / ')}）`);
          for (const r of g.rows) lastOut.push(`       - ${r.src} 第 ${r.line} 行${r.definite ? ' [确定数]' : ''}：${r.text}`);
        }
      } else {
        throw new Error('本轮未实现该脚本：' + scriptName);
      }
    } finally {
      if (copied) fs.rmSync(copied, { force: true });
    }
    const outs = lastOut.slice();
    return { code, outs };
  }

  // ── 十四例（七组 × 坏/好）──
  // rc = 「报没报出来」认哪几个退出码（默认 [2]；组七那一路报 4，照它自己的码认）
  const cases = [
    { group: 1, t: '组一 坏（指针指空）', s: 'check_pointers.ps1', f: '指针-坏标本.md', e: 1, p: /共 \d+ 条指针|指针-坏标本/, deep: false },
    { group: 1, t: '组一 好（指针都对）', s: 'check_pointers.ps1', f: '指针-好标本.md', e: 0, p: /共 \d+ 条指针/, deep: false },
    { group: 2, t: '组二 坏（承诺没落点）', s: 'check_landing.ps1', f: '落点-坏标本.md', e: 1, p: /落点句 共|落点-坏标本/, deep: false },
    { group: 2, t: '组二 好（落点都写清）', s: 'check_landing.ps1', f: '落点-好标本.md', e: 0, p: /落点句 共/, deep: false },
    { group: 3, t: '组三 坏（两处不同数）', s: 'check_counts.ps1', f: '计数-坏标本.md', e: 1, p: /声明 共|计数-坏标本/, deep: false },
    { group: 3, t: '组三 好（两处同数）', s: 'check_counts.ps1', f: '计数-好标本.md', e: 0, p: /声明 共/, deep: false },
    { group: 4, t: '组四 坏（结构图多一件）', s: 'check_structure.ps1', f: '结构-坏标本.md', e: 1, p: /结构图 \d+ 处|体检门禁清单/, deep: false },
    { group: 4, t: '组四 好（结构图对得上）', s: 'check_structure.ps1', f: '结构-好标本.md', e: 0, p: /结构图 \d+ 处/, deep: false },
    { group: 5, t: '组五 坏（节级指空：文件在、节不在）', s: 'check_pointers.ps1', f: '指针节级-坏标本.md', e: 1, p: /节级指空|找不到节/, deep: false },
    { group: 5, t: '组五 好（节级指针都对）', s: 'check_pointers.ps1', f: '指针节级-好标本.md', e: 0, p: /共 \d+ 条指针/, deep: false },
    { group: 6, t: '组六 坏（深层多件：深度 ≥ 3）', s: 'check_structure.ps1', f: '结构深层-坏标本.md', e: 1, p: /深层|深层丙/, deep: true },
    { group: 6, t: '组六 好（深层也逐条点名）', s: 'check_structure.ps1', f: '结构深层-好标本.md', e: 0, p: /结构图 \d+ 处/, deep: true },
    { group: 7, t: '组七 坏（缺件：包里有、盘上没有）', s: 'check_structure.ps1', f: '', e: 1, p: /缺件（包里有、盘上没有）/, deep: false, k: pkgBad, rc: [4] },
    { group: 7, t: '组七 好（包里每一份盘上都在）', s: 'check_structure.ps1', f: '', e: 0, p: /缺件（包里有、盘上没有）0 条/, deep: false, k: pkgGood, rc: [2] },
  ];

  const IMPLEMENTED = new Set(['check_pointers.ps1', 'check_counts.ps1', 'check_landing.ps1']);  // 【A-4】落点体检已实现
  const results = [];
  for (const c of cases) {
    const notes = [];
    setDeepTree(c.deep);
    if (!IMPLEMENTED.has(c.s)) {
      // 如实标「未运行」：这两份脚本本轮没实现，不假装跑过、不算通过也不算失败
      results.push({
        group: c.group, title: c.t, script: c.s, fixture: c.f || '(包根标本)', expect: c.e,
        status: 'skipped', code: null, reported: null, pass: null,
        verdict: `未运行（本轮未实现 ${c.s}）`, notes,
      });
      continue;
    }
    const fx = c.f ? spec[c.f] : '';
    const { code, outs } = invokeCase(c.s, fx);
    const codes = c.rc || [2];
    const reported = codes.includes(code);
    let pass; let verdict;
    if (c.e === 1) {
      if (reported) { pass = true; verdict = 'OK 有分辨力（坏的报了）'; }
      else { pass = false; verdict = 'X 空转（坏的不报）'; }
    } else if (reported) { pass = false; verdict = 'X 误报（好的也报了）'; }
    else { pass = true; verdict = 'OK 好的不报'; }
    for (const l of outs) if (c.p.test(l)) notes.push(l);
    for (const l of outs) log(`      ${l}`);
    results.push({
      group: c.group, title: c.t, script: c.s, fixture: c.f || '(包根标本)', expect: c.e,
      status: 'ran', code, reported, pass, verdict, notes,
    });
  }
  setDeepTree(false);

  if (!keepWork) fs.rmSync(work, { recursive: true, force: true });
  return { work, kept: keepWork, results, logs };
}

// ════════════════════════════════════════════════════════════════════════
// 6. 两库口径 + 命令行
// ════════════════════════════════════════════════════════════════════════
const DEFAULTS = {
  theirs: '/tmp/silicon-1006',
  ours: path.join(os.homedir(), 'Documents/Obsidian Vault/00_记忆系统'),
};
const BARE_PREFIXES = {
  theirs: ['系统-配置层', '个人配置层', '工具', '节律部署_心跳_每日记录'], // 照抄原脚本写死的那四个
  // 【Audit · A-3 修正】按我们库的**实际顶层目录**补齐：修复前只认 00_记忆系统/docs/src/scripts/test，
  // 于是 `04_研究与报告/…`（vault 根下）、`recent_memory/…`、`locked/…` 这类**路径形态**解析不了 ⇒ 假指空。
  // 实证：l48:66「完整版见：04_研究与报告/2026-09-02_…」修复前报指空，目标其实存在。
  ours: ['00_记忆系统', 'docs', 'src', 'scripts', 'test', '04_研究与报告', 'recent_memory', 'locked', 'raw_memory'],
};
// ⚠️ 我们的修正：两库扫描口径不同（原因：用户指定；他们那侧逐字照抄原脚本。见偏离清单第 6 条。）
const SCAN_RULE = {
  theirs: { text: '，排除 .obsidian/、.agents/（照抄原脚本）', extraExcludeDirNames: [], extraExcludeSubstr: [] },
  ours: { text: '，排除 .obsidian/、.agents/，另加 _backup/、.git/、路径含 .bak 的', extraExcludeDirNames: ['_backup', '.git'], extraExcludeSubstr: ['.bak'] },
};

// ⚠️ 我们的修正：例外清单按 <vault>/工具/ → <vault>/ 顺序找（原因：我们的库没有 工具/ 这一层；
//   不这么做就两边共用不了各自的三类正当例外。见偏离清单第 7 条。）
function loadExcludes(vaultRoot, explicit) {
  const cands = explicit
    ? [explicit]
    : [path.join(vaultRoot, '工具/audit_excludes.json'), path.join(vaultRoot, 'audit_excludes.json')];
  for (const c of cands) {
    if (!fs.existsSync(c)) continue;
    try {
      return { path: c, ex: JSON.parse(fs.readFileSync(c, 'utf8')), note: '' };
    } catch {
      return { path: c, ex: {}, note: '例外清单读不出来：' + c };
    }
  }
  return { path: null, ex: {}, note: '例外清单不在，本次按空清单继续（原脚本同样只提示、不改退出码）' };
}

function auditVault(which, root, opts) {
  if (!fs.existsSync(root)) return { error: `库根不存在：${root}` };
  const exLoad = loadExcludes(root, which === 'theirs' ? opts.excludesTheirs : opts.excludesOurs);
  const rule = SCAN_RULE[which];
  const policy = makeScanPolicy({
    scanExcludeDirs: exLoad.ex.scanExcludeDirs || [],
    extraExcludeDirNames: rule.extraExcludeDirNames,
    extraExcludeSubstr: rule.extraExcludeSubstr,
  });
  const rels = collectMd(root, policy);
  const ptr = pointerAudit({ root, rels, ex: exLoad.ex, barePrefixes: BARE_PREFIXES[which] });
  // 【Audit · A-4】门禁② 落点体检（照抄他们的 check_landing.ps1；第一版只量不治）
  const landing = landingAudit({
    root, rels,
    trees: which === 'ours' ? LANDING_TREES : ['系统-配置层', '个人配置层', '工具', '数据', '节律部署_心跳_每日记录'],
    runtimePrefixes: which === 'ours' ? [] : THEIR_RUNTIME_PREFIXES,
    skipRel: (rel) => (which === 'ours' ? rel.startsWith('_backup/') : rel.startsWith('工具/')),
    isExempt: (p) => (exLoad.ex.exemptTargetFiles || []).some((pat) => like(p, pat))
      || (exLoad.ex.exemptPathPatterns || []).some((pat) => like(p, pat)),
    readFile: (rel) => { try { return fs.readFileSync(path.join(root, rel), 'utf-8') } catch { return null } },
  });
  const cnt = countAudit({ root, rels, minHit: opts.minHit });
  return { root, files: rels.length, excludes: exLoad, pointer: ptr, count: cnt, landing };
}

function parseArgv(argv) {
  const arg = (n, d) => {
    const i = argv.indexOf(`--${n}`);
    return i >= 0 && argv[i + 1] !== undefined && !argv[i + 1].startsWith('--') ? argv[i + 1] : d;
  };
  return {
    theirs: arg('theirs', DEFAULTS.theirs),
    ours: arg('ours', DEFAULTS.ours),
    json: argv.includes('--json'),
    positiveControlOnly: argv.includes('--positive-control-only'),
    keepWork: argv.includes('--keep-work'),
    excludesTheirs: arg('excludes-theirs', null),
    excludesOurs: arg('excludes-ours', null),
    minHit: Number(arg('min-hit', 2)), // 对应原脚本的 -MinHit（默认 2）
  };
}

function fmtHead(r) {
  // 读数格式照 check_pointers.ps1 的注释（第 11 行）念
  return `共 ${r.tot} 条指针 / 落地 ${r.okFile} 条 / 指空 ${r.bad} 条（文件级 ${r.badFileCount} + 节级 ${r.badSecCount}）/ 例外豁免 ${r.exempt} 条 / 存疑 ${r.doubt} 条`;
}
function fmtPosHead(r) {
  // 原脚本抬头那一行（含占位模板名那一格），一并印出来
  return `共 ${r.tot} 条指针 | 落地 ${r.okFile} 条 | 指空 ${r.bad} 条（文件级 ${r.badFileCount} + 节级 ${r.badSecCount}） | 例外豁免 ${r.exempt} 条（含占位模板名 ${r.placeholder} 条） | 存疑 ${r.doubt} 条`;
}
function fmtCountHead(r) {
  return `声明 共 ${r.declCount} 条 / 分组 ${r.groupCount} 组 / 组内不一致 ${r.badGroupCount} 组 / 不一致条数 ${r.badRowCount} 条`;
}

function printAudit(who, a) {
  console.log(`\n──────── ${who} ────────`);
  if (a.error) { console.log('  ' + a.error); return; }
  const side = who === '他们' ? 'theirs' : 'ours';
  console.log(`库根：${a.root}`);
  console.log(`口径：${a.root}/**/*.md ${SCAN_RULE[side].text}`);
  console.log(`扫到 ${a.files} 份 md ｜ 例外清单：${a.excludes.path || '（无，按空清单）'}${a.excludes.note ? ' ⚠️ ' + a.excludes.note : ''}`);
  console.log(`裸路径前缀白名单：${BARE_PREFIXES[side].join(' | ')}`);
  const p = a.pointer;
  // 【Audit · A-4】门禁② 落点体检（第一版只量不治：⛔ 不设阈值）
  console.log(`\n【门禁② 落点体检】`);
  console.log(`  落点句 共 ${a.landing.sentTotal} 句 / 有落点 ${a.landing.sentWithPath} 句 / 无落点 ${a.landing.sentNoPath} 句 / 创建承诺 ${a.landing.creatorTotal} 句 / 落点无人建 ${a.landing.makerMissing} 处 / 例外豁免 ${a.landing.exempt} 处`);
  if (a.landing.badNoPath.length > 0) {
    console.log('  【甲·写了要做什么、却没写落哪】');
    for (const b of a.landing.badNoPath.slice(0, 50)) console.log(`    X ${b.src} 第 ${b.line} 行 | ${b.text}`);
    if (a.landing.badNoPath.length > 50) console.log(`    …（还有 ${a.landing.badNoPath.length - 50} 条）`);
  }
  if (a.landing.badNoMaker.length > 0) {
    console.log('  【乙·写了落点、而那个落点没人建】');
    for (const b of a.landing.badNoMaker.slice(0, 50)) console.log(`    X ${b.src} 第 ${b.line} 行 -> [${b.path}] 盘上没有，句中说的是「${b.maker}」 | ${b.text}`);
  }
  console.log(`  落点体检：${a.landing.sentNoPath + a.landing.makerMissing === 0 ? '通过（0 处缺口）' : `不过（甲 ${a.landing.sentNoPath} 句、乙 ${a.landing.makerMissing} 处）`}`);

  console.log('\n【门禁① 指针体检】');
  console.log('  ' + fmtHead(p));
  console.log('  ' + fmtPosHead(p));
  console.log(`  记账：桶账 共 ${p.tot} ＝ 节级 ${p.okSection} ＋ 只文件 ${p.okFileOnly} ＋ 节存疑 ${p.doubtAfterFile} ＋ 指空 ${p.bad}（文件级 ${p.badFileCount} ＋ 节级 ${p.badSecCount}）＋ 豁免 ${p.exempt} ＋ 占位 ${p.placeholder} ＋ 存疑 ${p.doubtShape} ＋ 重条 ${p.dup} ＝ ${p.sumBucket} ⇒ ${p.sumBucket === p.tot ? '✅ 自平' : '❌ 差 ' + (p.tot - p.sumBucket) + ' 条'}`);
  console.log(`        抬头账 ${p.sumHead} ⇒ ${p.sumHead === p.tot ? '✅ 自平' : '❌ 差 ' + (p.tot - p.sumHead) + ' 条'}（口径重叠：文件落地但节存疑那一支同时算在「落地」与「存疑」里）`);
  if (p.badFileCount) {
    console.log(`  【文件级指空】${p.badFileCount} 条`);
    for (const b of p.badFile.slice(0, PRINT_CAP)) console.log(`    X ${b.src} 第 ${b.line} 行 -> 找不到 [${b.name}]  | ${b.text}`);
    if (p.badFileCount > PRINT_CAP) console.log(`    …（还有 ${p.badFileCount - PRINT_CAP} 条，完整清单见 --json）`);
  }
  if (p.badSecCount) {
    console.log(`  【节级指空】${p.badSecCount} 条`);
    for (const b of p.badSec.slice(0, PRINT_CAP)) console.log(`    X ${b.src} 第 ${b.line} 行 -> [${b.name}] 里找不到节 ${b.sec}  | ${b.text}`);
    if (p.badSecCount > PRINT_CAP) console.log(`    …（还有 ${p.badSecCount - PRINT_CAP} 条，完整清单见 --json）`);
  }
  const c = a.count;
  console.log('\n【门禁③ 计数体检】');
  console.log('  ' + fmtCountHead(c));
  if (c.badGroupCount) {
    console.log(`  【同一个对象、两处数字不一致】${c.badGroupCount} 组`);
    for (const g of c.badGroups.slice(0, PRINT_CAP)) {
      const nums = uniqInsensitive(g.rows.map((r) => r.num));
      const semKey = g.name.split('|').slice(1).join('|');
      console.log(`    X 单位 [${g.rows[0].unit}] ＋ 对象 [${g.rows[0].obj}]：读到 ${nums.length} 种数（${nums.join(' / ')}）`);
      if (semKey !== g.rows[0].obj) console.log(`         语义键：${semKey}`);
      for (const r of g.rows.slice(0, ROW_CAP)) console.log(`         - ${r.src} 第 ${r.line} 行${r.definite ? ' [确定数]' : ''}：${r.text}`);
      if (g.rows.length > ROW_CAP) console.log(`         …（本组还有 ${g.rows.length - ROW_CAP} 条）`);
    }
    if (c.badGroupCount > PRINT_CAP) console.log(`    …（还有 ${c.badGroupCount - PRINT_CAP} 组，完整清单见 --json）`);
  } else {
    console.log('  计数体检：通过（0 组不一致）');
  }
}
const PRINT_CAP = Number(process.env.AUDIT_PRINT_CAP || 20);
const ROW_CAP = Number(process.env.AUDIT_ROW_CAP || 8);

function main() {
  const opts = parseArgv(process.argv.slice(2));

  console.log('════════ 门禁①②③⑤（PowerShell 逐条照抄到 Node） ════════');
  console.log('判据来源：/tmp/silicon-1006/工具/{check_pointers.ps1, check_counts.ps1, check_positive_control.ps1, audit_excludes.json}');
  console.log('本轮未实现：门禁② 落点体检（check_landing.ps1）、门禁④/⑥/⑦ 结构清单比对（check_structure.ps1）—— 不假装跑过');
  console.log('\n口径（写死并打印）：');
  console.log(`  他们 = ${opts.theirs}/**/*.md，排除 .obsidian/、.agents/`);
  console.log(`  我们 = ${opts.ours}/**/*.md，排除 _backup/、.git/、文件名含 .bak 的`);
  console.log(`  两侧都另用各自库里的 工具/audit_excludes.json（三类正当例外）；缺了按空清单继续，只提示不改退出码`);

  const out = { generatedAt: new Date().toISOString(), argv: process.argv.slice(2), deviations: DEVIATIONS, alignments: ALIGNMENTS, positiveControl: null, theirs: null, ours: null };

  // ── 门禁⑤ 阳性对照（先跑：检查器分不出好坏的话，后面的读数不可用）──
  let pc = null;
  {
    const t0 = Date.now();
    pc = runPositiveControl({ keepWork: opts.keepWork, barePrefixes: BARE_PREFIXES.theirs });
    console.log('\n════════ 门禁⑤ 阳性对照（用他们自己的标本）════════');
    console.log(`对照库：${pc.work}${pc.kept ? '（已保留，--keep-work）' : '（跑完已清理）'}`);
    console.log('');
    const rows = pc.results.map((r) => {
      const expect = r.expect === 1 ? '报 2' : '不报';
      let actual;
      if (r.status === 'skipped') actual = '未运行';
      else actual = `退出码 ${r.code}（${r.reported ? '报' : '不报'}）`;
      let ok;
      if (r.status === 'skipped') ok = '—';
      else ok = r.pass ? '✅ 通过' : '❌ 不过';
      return { r, expect, actual, ok };
    });
    const w = (s, n) => {
      let len = 0;
      for (const ch of String(s)) len += /[\u2e80-\uffff]/.test(ch) ? 2 : 1;
      return String(s) + ' '.repeat(Math.max(0, n - len));
    };
    console.log('  ' + w('标本／组', 30) + w('脚本', 20) + w('期望', 10) + w('实际', 22) + w('通过', 12) + '判词');
    for (const { r, expect, actual, ok } of rows) {
      console.log('  ' + w(r.title, 30) + w(r.script, 20) + w(expect, 10) + w(actual, 22) + w(ok, 12) + r.verdict);
    }
    const ran = pc.results.filter((r) => r.status === 'ran');
    const okN = ran.filter((r) => r.pass).length;
    const badN = ran.length - okN;
    const skipN = pc.results.length - ran.length;
    console.log('');
    console.log(`阳性对照：本文件两个检查器覆盖 ${ran.length} 例 ｜ 通过 ${okN} 例 ｜ 空转／误报 ${badN} 例 ｜ 未运行 ${skipN} 例（对应 check_landing.ps1 / check_structure.ps1，本轮未实现）`);
    console.log(`（作者原话的读数是「阳性对照 N 组｜报出 M 组｜空转／误报 K 组」，他那份脚本一共 ${pc.results.length} 例；这里只对本文件覆盖到的那 ${ran.length} 例负责）`);
    if (badN > 0) {
      for (const r of ran.filter((x) => !x.pass)) console.log(`  X ${r.title}：${r.verdict}`);
    }
    out.positiveControl = { work: pc.work, kept: pc.kept, results: pc.results, ranCount: ran.length, passCount: okN, failCount: badN, skippedCount: skipN, ms: Date.now() - t0 };
    // 示例读数（照原脚本 Show-Filtered 的口径，把命中那几行印出来）
    console.log('\n  标本读数样张（原脚本 Show-Filtered 那一档）：');
    for (const r of ran) {
      if (!r.notes.length) continue;
      console.log(`    [${r.title}]`);
      for (const l of r.notes.slice(0, 4)) console.log(`      ${l}`);
    }
  }

  if (opts.positiveControlOnly) {
    printDeviations();
    out.exitCode = pc.results.some((r) => r.status === 'ran' && !r.pass) ? 2 : 0;
    if (opts.json) console.log('\n' + JSON.stringify(out, null, 2));
    return out.exitCode;
  }

  // ── 两边都跑 ① 与 ③ ──
  const t = auditVault('theirs', opts.theirs, opts);
  const o = auditVault('ours', opts.ours, opts);
  out.theirs = t.error ? { error: t.error } : {
    root: t.root, files: t.files, excludesPath: t.excludes.path, excludesNote: t.excludes.note,
    pointer: { ...t.pointer, badFile: t.pointer.badFile, badSec: t.pointer.badSec },
    count: { declCount: t.count.declCount, groupCount: t.count.groupCount, badGroupCount: t.count.badGroupCount, badRowCount: t.count.badRowCount, badGroups: t.count.badGroups },
  };
  out.ours = o.error ? { error: o.error } : {
    root: o.root, files: o.files, excludesPath: o.excludes.path, excludesNote: o.excludes.note,
    pointer: { ...o.pointer, badFile: o.pointer.badFile, badSec: o.pointer.badSec },
    count: { declCount: o.count.declCount, groupCount: o.count.groupCount, badGroupCount: o.count.badGroupCount, badRowCount: o.count.badRowCount, badGroups: o.count.badGroups },
  };
  out.exitCode = 0;

  if (t.error || o.error) {
    console.log('\n' + (t.error || '') + '\n' + (o.error || ''));
    out.exitCode = 3;
  } else {
    printAudit('他们', t);
    printAudit('我们', o);
    const anyBad = t.pointer.bad > 0 || t.count.badGroupCount > 0 || o.pointer.bad > 0 || o.count.badGroupCount > 0;
    const pcFail = pc.results.some((r) => r.status === 'ran' && !r.pass);
    if (pcFail) { out.exitCode = 2; console.log('\n⚠️ 阳性对照有空转／误报 ⇒ 上面的读数不可用，先修实现。'); }
    else if (anyBad) out.exitCode = 2;
  }

  printDeviations();
  if (opts.json) console.log('\n' + JSON.stringify(out, null, 2));
  return out.exitCode;
}

function printDeviations() {
  console.log('\n──────── 偏离清单（主动偏离原判据的地方，全部在这里）────────');
  if (!DEVIATIONS.length) console.log('  （无）');
  DEVIATIONS.forEach((d, i) => console.log(`  ${i + 1}. ⚠️ ${d}`));
  console.log('\n──────── 语义对齐（不是改判据，是 .NET/PowerShell ↔ Node 的差异）────────');
  for (const d of ALIGNMENTS) console.log('  · ' + d);
}

const code = main();
process.exit(code);
