/**
 * landing.mjs —— 落点体检（门禁②）· 从他们的 `check_landing.ps1` 逐条移植
 *
 * ════════════════════════════════════════════════════════════════════
 * 它核哪两种病（判据原文照抄）
 * ════════════════════════════════════════════════════════════════════
 *   甲【写了要做什么、却没写落哪】：一句话在承诺一件事（承诺词 ＋ 动作词），却没有任何具体落点。
 *   乙【写了落点、而那个落点没人建】：一句话明说「由谁建 / 自建 / 新建 / 建一层」（创建承诺），
 *       而它点的那个路径在盘上不存在。运行期生成物走例外清单，不计在内。
 *
 * 判据只管「一句话」（句号／分号／换行切句），不管整段。
 * 例外机制：与指针体检共用 `audit_excludes.json`（三类正当例外）。
 *
 * 读数：落点句 共 N 句 ／ 有落点 M 句 ／ 无落点 K 句 ／ 创建承诺 C 句 ／ 落点无人建 H 处 ／ 例外豁免 E 处
 * 退出码语义（原脚本）：0 = 无缺口；1 = 脚本自身出错；2 = 有缺口；3 = 参数或清单读不出来
 *
 * ════════════════════════════════════════════════════════════════════
 * 移植时的适配（逐条写在 DEVIATIONS 里，⛔ 不留暗改）
 * ════════════════════════════════════════════════════════════════════
 *   · 顶层树名换成本库的（他们：系统-配置层／个人配置层／工具／数据…；我们：见 OUR_TREES）
 *   · 裸路径前缀表按库传（与指针体检同一套参数化办法）
 *   · 「工具树不进落点体检」这一条：我们的对应物是 `_backup/`（扫描层已排除）
 *   · 运行期生成物前缀：我们库没有他们那种「数据\」设计，据实留空
 *   · $rxNamedSpot 的具名物表：补我们自己的落点名词（施工单／验收报告／基线／发布清单…）
 *
 * ⚠️ 第一版**只量不治**（施工单 §二 A-4 判据）：从"无此读数"变成"有一栏读数"即可。
 *    ⛔ 第一版不设阈值、不设"必须降到 N 条"——还没量过，任何阈值都是编的。
 */

import fs from 'node:fs'
import path from 'node:path'

export const DEVIATIONS = [
  '顶层树名按本库改（原脚本写死 系统-配置层|个人配置层|工具|数据|节律部署_心跳_每日记录）',
  '裸路径前缀表按库传入（与指针体检同一套参数化；原脚本写死在 $rxBarePath 里）',
  '「工具树不进落点体检」→ 我们的对应物是 _backup/（扫描阶段已排除，理由同原脚本：那棵树装的是脚本与说明书，不是正文）',
  '运行期生成物前缀表：原脚本列的是他们「数据\\」「健康报告」这类设计内产物；我们库没有对应设计 ⇒ **据实留空**（不加戏）',
  '具名物表（$rxNamedSpot）补我们自己的落点名词（施工单／验收报告／基线读数／发布清单／施工单…）',
  '全角点归一、切句、豁免顺序、90 字截断：逐条照抄原脚本',
]

// ── 词表（逐字照抄原脚本，除注明处）─────────────────────────────────
const RX_MARK = /(落点|写入点|读取点|存放域|落盘位置|写入位置|存放位置|存到|存进|存入|落在|落到|写进|写到|写入|放进(?=到|在|往|至)|归档到|归档进|归档|备份|落一份|落盘|记下来|记一笔|留痕)/gu
const RX_PURE_TRACE = /^(记下来|记一笔|留痕)$/u
const RX_TRACE_NO_OBJ = /(记下来|记一笔|留痕)\s*[，,、。]/gu
const RX_ACTION = /(写入|写到|写进|存到|存进|存入|落在|落到|落盘|归档到|归档进|归档|放进|备份|新建|建一份|建一层|建出来|补一份|补上|补齐|记下来|记一笔|记一行|留痕)/gu
const RX_PROMISE = /(要|需要|必须|应当|应该|以后|下次|定期|待|补齐|补上|补一份|建一份|建一层|建出来|新建|创建|自建|由[^。；]{0,12}建)[^。；]{0,6}?(写入|写到|写进|存到|存进|存入|落在|落到|落盘|归档到|归档进|归档|放进|备份|新建|建一份|建一层|补上|补齐|补|记下来|记一笔|记一行|留痕)/gu
const RX_CREATOR = /(建一份|建一层|建出来|建目录|新建|创建|自建|第一次[^。；]{0,10}建|由[^。；]{0,14}建|由脚本|脚本自建|部署[后时][^。；]{0,8}生成|运行生成|随包附带|不手建|生成物)/gu
const RX_TICK_PATH = /`([^`\r\n]{1,140})`/gu
const RX_LEGAL_EMPTY = /(不适用|待定|暂无|没有落点|不落盘|不写文件|只在对话里|随对话结束即消失|不新建文件|不另起)/u
const RX_NAME_ONLY = /(写入规则|写入时机|写入日期|写入方式|写入口径|写入协议|写入点只有|写入点两处|写入点三处|写入点一处|写入前置|只读|读法|示例|列名|表头)/u
const RX_FIGURATIVE = /(之内|之外|之中|以内|以外|其中|之间)/u
const RX_EXT = /\.(md|ps1|txt|json|log|yml|yaml|csv)$/u

// 本库的顶层树（对应原脚本里那串顶层名）
export const OUR_TREES = ['00_记忆系统', 'docs', 'dsh-memory-container', 'recent_memory', 'locked', 'raw_memory', 'src', 'scripts', 'test']

// 具名物：原表逐字保留 + 补我们的落点名词
const RX_NAMED_SPOT = new RegExp(
  '(会话状态|启动文件|启动卡|记忆系统|记忆\\.md|我的道|个人风格指纹|拍档身份卡|域索引|场景路由索引|感知器配置|意图日志|判断基准|根配置|角色协议|工作流协议|结构化思考|节律部署|相处节律|认知健康体检|输出校验协议|拍档自检协议|同步规则|更新指引模板|域索引模板|领养仪式|商业授权说明|台账|当前任务|骨架|验收|确认记录|加工断点|焦点栈|字段清单|指纹记录|挂靠位|豁免清单|上次清单|时间感块|决策模式|进化日志|因果路径|萃取库|觉察记录|偏差档案|健康报告|心跳记录|每日记录|归档|备份清单|回滚记录|批量索引|原始材料|待办|收件箱'
  + '|施工单|验收报告|发布清单|基线读数|收口段|命名与承载表|工具缺陷清单)', 'gu')
const RX_NAMED_SPOT_TAIL = /^(系|模板|表|索引|配置)/u

/** 运行期生成物前缀（**逐字照抄他们的表**）：`数据\` 整棵树等按设计由程序自己生成 ⇒ 不算「没人建」 */
export const THEIR_RUNTIME_PREFIXES = [
  '数据\\', '数据/',
  '个人配置层\\健康报告', '个人配置层/健康报告',
  '个人配置层\\时间戳.md', '个人配置层/时间戳.md',
  '节律部署_心跳_每日记录\\',
  '硅基拍档_备份_', '硅基拍档_旧版本留底_', '硅基拍档_归档_', '硅基拍档_升级完成-',
  '_回滚-', '批量-',
]
/** 我们侧的对应表：本库没有他们那种「数据\」设计 ⇒ **据实留空**（不加戏）；将来真有设计内产物再填 */
export const RUNTIME_PREFIXES = []

const splitSents = (plain) => plain.split(/[。；]/u).map((s) => s).filter((s) => s.trim().length >= 6)

function testNamedSpot(s) {
  RX_NAMED_SPOT.lastIndex = 0
  let m
  while ((m = RX_NAMED_SPOT.exec(s)) !== null) {
    const after = s.slice(m.index + m[0].length)
    if (after.length === 0) return true
    if (!RX_NAMED_SPOT_TAIL.test(after)) return true
  }
  return false
}

function getConcretePaths(s, rxBarePath) {
  const out = new Set()
  RX_TICK_PATH.lastIndex = 0
  let m
  while ((m = RX_TICK_PATH.exec(s)) !== null) {
    const c = m[1].trim()
    if (c.length < 2) continue
    if (/[<>*?|]/u.test(c)) continue
    if (RX_EXT.test(c) || /[\\/]/u.test(c)) out.add(c)
  }
  RX_BARE.lastIndex = 0
  while ((m = RX_BARE.exec(s)) !== null) {
    const c = m[1].trim()
    if (c.length < 2) continue
    if (/[<>*?|]/u.test(c)) continue
    out.add(c)
  }
  return [...out]
}

// 裸路径：原脚本写死顶层名；这里按库传入（与指针体检同一套参数化）
let RX_BARE = null
function makeBareRx(trees) {
  const alts = trees.map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
  return new RegExp('((?:' + alts.join('|') + ')[\\\\/][^\\s`（）()【】「」，。；：、]{1,80})', 'gu')
}

/**
 * 跑一次落点体检。
 * @returns {{ sentTotal:number, sentWithPath:number, sentNoPath:number, creatorTotal:number, makerMissing:number, exempt:number, badNoPath:Array, badNoMaker:Array }}
 */
export function landingAudit({ root, rels, trees = OUR_TREES, skipRel = (rel) => false, isExempt = () => false, readFile, runtimePrefixes = RUNTIME_PREFIXES }) {
  RX_BARE = makeBareRx(trees)
  const st = { sentTotal: 0, sentWithPath: 0, sentNoPath: 0, creatorTotal: 0, makerMissing: 0, exempt: 0, badNoPath: [], badNoMaker: [] }
  for (const rel of rels) {
    if (skipRel(rel)) continue
    const text = readFile(rel)
    if (text == null) continue
    const lines = text.split(/\r\n|\n|\r/u)
    for (let i = 0; i < lines.length; i++) {
      let line = lines[i]
      if (!line || !line.trim()) continue
      line = line.replace(/\uFF0E/gu, '.')                       // 全角点归一半角（只在内存里）
      RX_MARK.lastIndex = 0
      if (!RX_MARK.test(line)) continue
      let isMeta = false
      if (line.trimStart().startsWith('|')) isMeta = true        // 表格行是口径说明的面
      if (/[\u2610\u2611]/u.test(line)) isMeta = true            // 检查清单行
      const plain = line.replace(/`[^`]*`/gu, ' ')
      let sents = splitSents(plain)
      if (sents.length === 0) sents = [plain]

      if (!isMeta) {
        for (const s of sents) {
          RX_MARK.lastIndex = 0
          if (!RX_MARK.test(s)) continue
          st.sentTotal++
          let paths = getConcretePaths(s, RX_BARE)
          if (paths.length === 0) paths = getConcretePaths(line, RX_BARE)
          if (paths.length > 0) { st.sentWithPath++; continue }
          RX_ACTION.lastIndex = 0
          if (!RX_ACTION.test(s)) continue                        // 没有「落到某处」的动作
          RX_PROMISE.lastIndex = 0
          if (!RX_PROMISE.test(s)) continue                       // 承诺词与动作词不同现 ⇒ 描述句
          // 纯留痕词 + 留痕动词后直接跟标点（整句无宾语）⇒ 口语，不报
          RX_MARK.lastIndex = 0
          const markHits = [...new Set([...s.matchAll(RX_MARK)].map((x) => x[0]))]
          RX_TRACE_NO_OBJ.lastIndex = 0
          if (RX_TRACE_NO_OBJ.test(s)) { st.exempt++; continue }
          if (s.trim().length < 12) { st.exempt++; continue }
          if (/（[^）]{4,}）|\([^)]{4,}\)/u.test(s)) { st.exempt++; continue }
          const lp = (s.match(/[（(]/gu) || []).length
          const rp = (s.match(/[）)]/gu) || []).length
          if (lp !== rp) { st.exempt++; continue }                // 切句切口落在括号里 ⇒ 碎片
          if (testNamedSpot(s)) { st.exempt++; continue }
          if (RX_LEGAL_EMPTY.test(s)) { st.exempt++; continue }
          if (RX_NAME_ONLY.test(s)) { st.exempt++; continue }
          if (RX_FIGURATIVE.test(s)) { st.exempt++; continue }     // 比喻义的「落」
          st.sentNoPath++
          st.badNoPath.push({ src: rel, line: i + 1, text: s.trim().slice(0, 90) })
        }
      }
      // 乙：创建承诺 ＋ 落在包内、而盘上不存在的路径
      RX_CREATOR.lastIndex = 0
      if (RX_CREATOR.test(line)) {
        st.creatorTotal++
        const paths2 = getConcretePaths(line, RX_BARE)
        RX_CREATOR.lastIndex = 0
        const makerWord = (RX_CREATOR.exec(line) || [''])[0]
        for (const p of paths2) {
          if (!/[\\/]/u.test(p)) continue                          // 只认带层级的路径
          if (/^[0-9]{2}[\u4e00-\u9fff]/u.test(p)) continue         // 用户域的东西归用户自己
          const p2 = p.replace(/\//gu, '\\').replace(/\\+$/u, '')
          const top = p2.split('\\')[0]
          if (!new RegExp('^(' + trees.map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|') + ')$', 'u').test(top)) continue
          if (isExempt(p2)) { st.exempt++; continue }
          let runtimeHit = false
          for (const pre of runtimePrefixes) {
            if (p2.startsWith(pre)) { runtimeHit = true; break }
            if (p2.includes(pre)) { runtimeHit = true; break }
            if (pre.replace(/[\\/].*$/u, '') === p2) { runtimeHit = true; break }   // 只写顶层名也算
          }
          if (runtimeHit) { st.exempt++; continue }
          if (existsInRoot(root, p2)) continue
          st.makerMissing++
          st.badNoMaker.push({ src: rel, line: i + 1, path: p2, maker: makerWord, text: line.trim().slice(0, 90) })
        }
      }
    }
  }
  return st
}

function existsInRoot(root, relPath) {
  try {
    const full = path.join(root, relPath)
    if (/[<>[\]|?*]/u.test(full)) return false     // 含这些字符的路径不可能是真件（照抄原脚本 Test-SafePath）
    return fs.existsSync(full)
  } catch { return false }
}
