/**
 * build-corpus.mjs —— 从真实容器生成评测语料（V1.0 / P2）
 *
 * 为什么要有这个脚本：评测集必须可复现。手搓的语料无法回答「这版检索比上版好在哪」，
 * 也无法在容器变化后重新生成。本脚本以生产容器的真实条目为源，机械地生成三类用例。
 *
 * 三类用例：
 *   1. hit        —— 应当被召回（query 取自 title/summary）
 *   2. noise      —— 不应召回任何条目（容器里不存在的主题）
 *   3. correction —— 纠正后只召回新版本（在评测脚本里动态写入副本容器后执行）
 *
 * ⚠️ 召回类用例**只取 longterm 层**：默认检索的 layerFilter 就是 ['longterm']——
 *   hot 层本来就常驻注入（不靠检索），archive 层默认不参与检索。若把 h/a 条目写进召回期望，
 *   测出来的 46% 只是「评测集与检索默认口径不一致」，不是检索质量问题。
 *   archive 的召回能力由 --search-archive 场景单独测（见 eval.mjs）。
 *
 * 脱敏：正文只取前 N 字符作为 snippet 预览，不写入完整正文；query 走标题与摘要，不引入隐私细节。
 *
 * 用法：
 *   node test/corpus/build-corpus.mjs [--root <容器>] [--out test/corpus/corpus.json]
 */

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const argv = process.argv.slice(2)
const flag = (name, fallback) => {
  const at = argv.indexOf(`--${name}`)
  return at >= 0 && argv[at + 1] ? argv[at + 1] : fallback
}

const root = flag('root', process.env.MEMORY_CONTAINER_ROOT || '')
const out = flag('out', path.join(here, 'corpus.json'))

const index = JSON.parse(fs.readFileSync(path.join(root, 'index.json'), 'utf-8'))

/**
 * 停用词：只有年份/泛指词/通用词，检索上不具区分度。
 * 不加这层会出现「q=2026 期望 l43」这种用例——2026 在几十条里都有，
 * 那不是漏召，是用例本身没用。评测集的质量决定了指标的可信度。
 */
const STOPWORDS = new Set([
  '2026', '2025', '2027', '20', '21', '22', '23', '24',
  '全文', '完整', '相关', '当前', '内容', '说明', '记录', '问题',
  'the', 'and', 'for', 'with', 'from', 'this', 'that',
])

/** 取中文/英文词：中文按连续汉字块切，英文数字按词；过滤停用词与纯数字 */
function keywords(text) {
  const cleaned = String(text ?? '').replace(/[#>*|`\-\u3000]/g, ' ')
  const cjk = cleaned.match(/[\u4e00-\u9fa5]{2,}/g) ?? []
  const latin = cleaned.match(/[A-Za-z][A-Za-z0-9-]{2,}/g) ?? []
  return [...cjk, ...latin].filter((word) => {
    if (STOPWORDS.has(word) || STOPWORDS.has(word.toLowerCase())) return false
    if (/^\d+$/.test(word)) return false
    return true
  })
}

const cases = []
let seq = 0

for (const entry of index.entries) {
  // 已废弃/墓碑条目不参与召回类用例（它们本就不该被召回）
  if (entry.status === 'superseded' || entry.status === 'expired') continue
  // 只对「默认会被检索」的层造召回用例（见文件头说明）
  if (entry.layer !== 'longterm') continue
  const title = String(entry.title ?? '')
  const summary = String(entry.summary ?? '')
  // 提取标题主干：
  //   ① 去掉括号补充说明  ② 去掉开头的日期前缀（2026-08-27 / 2026-09-02 这类）
  //   ③ 只按「间隔号/破折号」截断，**不能按半角 - 截断**——否则 2026-08-27 会被切成 "2026"，
  //      生成一堆「q=2026」的无效用例（真实踩过）
  const stem = title
    .replace(/[（(].*?[)）]/g, '')
    .replace(/^\d{4}[-/.]\d{1,2}[-/.]\d{1,2}\s*/, '')
    .split(/[—–·|]/)[0]
    .trim()
  // 主干过短（少于 4 个字）或纯数字：不具备区分度，不造用例
  if (stem.length < 4 || /^\d+$/.test(stem)) continue

  // ① 标题精确查询：必须召回本条（最基础的一类）
  cases.push({
    id: `c${String(++seq).padStart(3, '0')}`,
    kind: 'hit',
    query: stem,
    expect: entry.id,
    note: 'title-exact',
  })

  // ② 摘要关键词查询：应召回本条（检验对正文/摘要的召回能力）
  const summaryKeys = keywords(summary).filter((k) => k.length >= 2).slice(0, 4)
  if (summaryKeys.length >= 2) {
    cases.push({
      id: `c${String(++seq).padStart(3, '0')}`,
      kind: 'hit',
      query: summaryKeys.slice(0, 3).join(' '),
      expect: entry.id,
      note: 'summary-keywords',
    })
  }
}

// ③ 同义改写用例（难集）：用「和原文不同措辞」的问法，别名源条目必须仍进 top-k。
//    为什么必须要有这一组：标题/摘要关键词查询对 BM25 是送分题（基线 100%），
//    测不出任何改进。真正会漏的是「换个说法问」——这也是 P2 同义词/混合检索要解决的问题。
const paraphraseCases = [
  { query: '怎么让插件写完记忆后立刻生效', expect: 'l52', note: 'paraphrase-写入即时生效' },
  { query: '避免把假设当成事实的回答纪律', expect: 'l53', note: 'paraphrase-来源与分类' },
  { query: '省 context 的注入预算控制', expect: 'l52', note: 'paraphrase-token预算' },
  { query: '把知识库从一处搬到另一处', expect: 'l31', note: 'paraphrase-迁移' },
  { query: '语音朗读图片内容的能力', expect: 'l53', note: 'paraphrase-识图' },
  { query: '聊天记录怎么长期保存', expect: 'l33', note: 'paraphrase-归档' },
  { query: '如何防止检索时把过期信息调出来', expect: 'l51', note: 'paraphrase-时间状态' },
  { query: '工作目录换地方了', expect: 'l32', note: 'paraphrase-路径迁移' },
].filter((c) => index.entries.some((e) => e.id === c.expect))
for (const c of paraphraseCases) {
  cases.push({ id: `c${String(++seq).padStart(3, '0')}`, kind: 'hit', query: c.query, expect: c.expect, note: c.note, difficulty: 'paraphrase' })
}

// ④ 误召回用例：容器里明确不存在的主题，检索不应返回高置信命中
const noiseQueries = [
  '量子纠缠退相干实验',
  '南极科考站发电机维护手册',
  '芭蕾舞足尖鞋选购尺寸',
  '鲸鱼迁徙路线的卫星追踪数据',
  '咖啡豆烘焙曲线脱水率',
  '十七世纪西班牙帆船索具图纸',
  '钢琴调律十二平均律偏差',
  '火山灰对航空发动机叶片腐蚀',
]
for (const query of noiseQueries) {
  cases.push({
    id: `c${String(++seq).padStart(3, '0')}`,
    kind: 'noise',
    query,
    expect: null,
    note: 'should-not-recall',
  })
}

const corpus = {
  schema: 'memory-eval-corpus/v1',
  generated_at: new Date().toISOString(),
  source_root: root,
  source_entry_count: index.entry_count,
  note: '由 test/corpus/build-corpus.mjs 从真实容器生成；query 取自标题/摘要，正文不入库。',
  counts: {
    total: cases.length,
    hit: cases.filter((c) => c.kind === 'hit').length,
    noise: cases.filter((c) => c.kind === 'noise').length,
    paraphrase: cases.filter((c) => c.difficulty === 'paraphrase').length,
  },
  cases,
}

fs.mkdirSync(path.dirname(out), { recursive: true })
fs.writeFileSync(out, JSON.stringify(corpus, null, 2) + '\n', 'utf-8')
console.log(`✅ 语料已生成：${out}`)
console.log(`   总数 ${corpus.counts.total}（hit ${corpus.counts.hit} 含同义改写 ${corpus.counts.paraphrase} / noise ${corpus.counts.noise}）`)
console.log(`   来源容器 ${root}（${index.entry_count} 条）`)
