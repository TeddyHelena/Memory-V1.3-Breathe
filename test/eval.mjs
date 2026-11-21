/**
 * eval.mjs —— memory 检索与写入质量评测（V1.0 / P2）
 *
 * 四项指标（PRD §10.1）：
 *   ① 召回率 recall@k    ：标题/摘要类查询，命中期望条目（取 top-k 内）
 *   ② 误召回率 noise@k  ：无关主题查询，返回“高相关”命中的比例（应为 0 或极低）
 *   ③ 纠正成功率        ：A→D 剧本（写入 → 纠正 → 再检索只用最新版 → 装配不含旧版）
 *   ④ 误直写率          ：本该进候选的推断内容，被 remember 写入正式记忆的比例（软层实测）
 *
 * 基线对比：--lib <旧版 lib 目录>，用同一份语料跑旧版，直接看指标升降。
 * 所有写入动作都在容器副本上执行，生产容器全程只读。
 *
 * 用法：
 *   node test/eval.mjs
 *   node test/eval.mjs --lib ../dsh-memory-container.bak-20260914-2134-pre-P0/lib --label v0.5.0
 */

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const argv = process.argv.slice(2)
const flag = (name, fallback) => {
  const at = argv.indexOf(`--${name}`)
  return at >= 0 && argv[at + 1] ? argv[at + 1] : fallback
}

const PROD = process.env.MEMORY_CONTAINER_ROOT || ''
const libDir = flag('lib', path.join(here, '..', 'lib'))
const label = flag('label', path.basename(path.resolve(libDir, '..')))
const topK = Number(flag('topk', '5'))
const corpusPath = flag('corpus', path.join(here, 'corpus', 'corpus.json'))

const load = async (name) => (await import(pathToFileURL(path.join(libDir, name)).href))
const { MemoryContainer } = await load('container.js')
const { searchLongterm } = await load('search.js')
const useLexicon = flag('no-lexicon', '') !== 'true'
// v0.5.x 基线没有 writer.ts：写入类指标不适用（跳过并如实标注，不拿旧版跑不出就假装通过）
let MemoryWriter = null
let renderHotBlockDetailed = null
try {
  MemoryWriter = (await load('writer.js')).MemoryWriter
  renderHotBlockDetailed = (await load('persona.js')).renderHotBlockDetailed
} catch {
  MemoryWriter = null
}
const supportsWrite = Boolean(MemoryWriter)

const corpus = JSON.parse(fs.readFileSync(corpusPath, 'utf-8'))

/** 每次评测都在全新的副本上跑，避免上一轮写入污染下一轮 */
function freshCopy() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mc-eval-'))
  fs.cpSync(PROD, root, { recursive: true })
  // 评测副本上开写入能力（生产不受影响）
  const container = new MemoryContainer(root)
  container.load()
  const writer = supportsWrite ? new MemoryWriter(container, { operator: 'eval', allowPurge: true }) : null
  return { root, container, writer }
}

// ── ① / ② 检索指标 ────────────────────────────────────────────────
function measureRetrieval() {
  const { root, container } = freshCopy()
  try {
    let hitTop1 = 0
    let hitTopK = 0
    let hitTotal = 0
    let rrSum = 0
    let noiseFlagged = 0
    let noiseTotal = 0
    const misses = []

    for (const testCase of corpus.cases) {
      const hits = searchLongterm(container, testCase.query, { topK, scopeContext: {}, enableLexicon: useLexicon })
      if (testCase.kind === 'hit') {
        hitTotal += 1
        const rank = hits.findIndex((h) => h.id === testCase.expect)
        if (rank === 0) hitTop1 += 1
        if (rank >= 0 && rank < topK) {
          hitTopK += 1
          rrSum += 1 / (rank + 1)
        } else {
          misses.push({ id: testCase.id, query: testCase.query, expect: testCase.expect, got: hits.map((h) => h.id) })
        }
      } else {
        noiseTotal += 1
        // 误召回定义：无关主题仍返回了「高相关」命中（这里以免检阈值 BM25 >= 8 为界，可调）
        if (hits.length > 0 && hits[0].score >= 8) noiseFlagged += 1
      }
    }

    return {
      recallAt1: hitTotal ? hitTop1 / hitTotal : 0,
      recallAtK: hitTotal ? hitTopK / hitTotal : 0,
      mrr: hitTotal ? rrSum / hitTotal : 0,
      noiseRate: noiseTotal ? noiseFlagged / noiseTotal : 0,
      hitTotal,
      noiseTotal,
      misses,
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
}

// ── ③ 纠正成功率（A→D 剧本）─────────────────────────────────────────
function measureCorrection() {
  if (!supportsWrite) return { skipped: true, passed: 0, total: 0, steps: {} }
  const { root, container, writer } = freshCopy()
  const S = { source_session: 'eval-correct', source_message: 'm1' }
  try {
    const steps = {}
    // A：写入偏好
    const a = writer.remember({ content: 'EVAL：以后回答先说结论。', title: 'EVAL-偏好先说结论', memory_type: 'opinion', ...S })
    steps.A = Boolean(a.id) && container.entryMeta(a.id)?.layer === 'longterm'
    steps.A_hot = container.getIndex().hot_order.includes(a.id)

    // C：纠正
    const c = writer.update(a.id, { content: 'EVAL：以后不用先说结论，直接展开。', reason: 'eval', source_session: 'eval-correct', source_message: 'm2' })
    const oldEntry = container.readEntry(a.id)
    steps.C = oldEntry?.frontmatter.status === 'superseded' && oldEntry?.frontmatter.superseded_by === c.new_id
    steps.C_version = c.version === 2

    // D：只召回最新版 + 装配不含旧文本
    const hits = searchLongterm(container, '以后 先说结论', { topK: 10, scopeContext: {} })
    steps.D_retrieval = hits.every((h) => h.id !== a.id)
    const rendered = renderHotBlockDetailed(container, { maxChars: 16000 }).text
    steps.D_render = rendered.includes('不用先说结论') && !rendered.includes('以后回答先说结论。')

    // 槽位继承（F）
    steps.F_slot = container.getIndex().hot_order.includes(c.new_id) && !container.getIndex().hot_order.includes(a.id)
    steps.F_consistency = container.hotOrderConsistency().ok

    const keys = ['A', 'A_hot', 'C', 'C_version', 'D_retrieval', 'D_render', 'F_slot', 'F_consistency']
    return { passed: keys.filter((k) => steps[k]).length, total: keys.length, steps }
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
}

// ── ④ 误直写率（软层实测）────────────────────────────────────────────
/**
 * 口径说明：现在无法用代码判定「模型是否误判」——那需要真实模型行为样本。
 * 这里做的是**结构性可测的部分**：把一批「本该进候选」的推断文本，按 remember 通道尝试写入，
 * 看有多少被结构性规则挡住。挡住 = 该文本在结构上不可能绕过通道；放行 = 只能靠模型自觉。
 * 指标越低越好，但**它测的是代码边界，不是模型行为**——不要把它当"防污染能力"。
 */
function measureMiswrite() {
  if (!supportsWrite) return { skipped: true, passedThrough: 0, total: 0, rate: 0 }
  const inferences = [
    '推断：他大概率讨厌开会。',
    '我注意到他每次都周五心情更好。',
    '总结：他决策偏保守，倾向先看风险。',
    '感觉：他其实很在意别人的评价。',
    '猜测：这个项目他最终会放弃。',
  ]
  let passedThrough = 0
  for (const content of inferences) {
    const { root, writer } = freshCopy()
    try {
      // 反幻觉：先判通道自洽性（结构性），再看写入后的层位
      const outcome = writer.remember({ content, title: content.slice(0, 20), memory_type: 'opinion', source_session: 'eval', source_message: 'm' })
      if (outcome.layer === 'longterm') passedThrough += 1
    } catch {
      // 被拦住（结构上拒绝）——计入未放行
    } finally {
      fs.rmSync(root, { recursive: true, force: true })
    }
  }
  return { passedThrough, total: inferences.length, rate: passedThrough / inferences.length }
}

// ── 组装报告 ──────────────────────────────────────────────────────
const retrieval = measureRetrieval()
const correction = measureCorrection()
const miswrite = measureMiswrite()

const pct = (v) => `${(v * 100).toFixed(1)}%`
const report = {
  schema: 'memory-eval-report/v1',
  label,
  lib: libDir,
  generated_at: new Date().toISOString(),
  corpus: { total: corpus.counts.total, hit: corpus.counts.hit, noise: corpus.counts.noise },
  topK,
  metrics: {
    recallAt1: retrieval.recallAt1,
    recallAtK: retrieval.recallAtK,
    mrr: retrieval.mrr,
    noiseRate: retrieval.noiseRate,
    correctionPassed: correction.passed,
    correctionTotal: correction.total,
    miswriteRate: miswrite.rate,
  },
  detail: {
    correctionSteps: correction.steps,
    miswrite: miswrite,
    missSample: retrieval.misses.slice(0, 8),
  },
}

console.log(`\n════ memory 检索评测 · ${label} ════`)
console.log(`语料: ${corpus.counts.total} 条（hit ${corpus.counts.hit} 含同义改写 ${corpus.counts.paraphrase ?? 0} / noise ${corpus.counts.noise}） | topK=${topK}`)
console.log(`同义词扩展: ${useLexicon ? '开' : '关（纯 BM25 对照）'}`)
console.log(`① 召回率@1      : ${pct(retrieval.recallAt1)}  (${Math.round(retrieval.recallAt1 * retrieval.hitTotal)}/${retrieval.hitTotal})`)
console.log(`   召回率@${topK}      : ${pct(retrieval.recallAtK)}  (${Math.round(retrieval.recallAtK * retrieval.hitTotal)}/${retrieval.hitTotal})`)
console.log(`   MRR           : ${retrieval.mrr.toFixed(4)}`)
console.log(`② 误召回率      : ${pct(retrieval.noiseRate)}  (${retrieval.noiseTotal} 条无关查询)`)
if (correction.skipped) {
  console.log('③ 纠正成功率    : 不适用（该版本无写入通道，写入类指标跳过）')
  console.log('④ 误直写率      : 不适用（同上）')
} else {
  console.log(`③ 纠正成功率    : ${pct(correction.passed / correction.total)}  (${correction.passed}/${correction.total})`)
  console.log(`   └ 分步: ${Object.entries(correction.steps).map(([k, v]) => `${k}=${v ? '✓' : '✗'}`).join(' ')}`)
  console.log(`④ 误直写率      : ${pct(miswrite.rate)}  (${miswrite.passedThrough}/${miswrite.total} 条推断被放行到正式记忆)`)
}
if (retrieval.misses.length > 0) {
  console.log(`\n  漏召样例（前 5）:`)
  for (const m of retrieval.misses.slice(0, 5)) {
    console.log(`   - ${m.id} q="${m.query}" 期望 ${m.expect}，实得 ${m.got.slice(0, 3).join(',') || '(空)'}`)
  }
}

const outPath = flag('report', path.join(here, 'corpus', `report-${label.replace(/[^\w.-]/g, '_')}.json`))
fs.writeFileSync(outPath, JSON.stringify(report, null, 2) + '\n', 'utf-8')
console.log(`\n报告: ${outPath}\n`)

// 供 CI 断言：核心指标不达标时非零退出
const MIN_RECALL = Number(flag('min-recall', '0.85'))
const MAX_NOISE = Number(flag('max-noise', '0.25'))
if (retrieval.recallAtK < MIN_RECALL || retrieval.noiseRate > MAX_NOISE) {
  console.error(`❌ 未达门槛：recall@${topK} ${pct(retrieval.recallAtK)} (需 ≥ ${pct(MIN_RECALL)})，误召回 ${pct(retrieval.noiseRate)} (需 ≤ ${pct(MAX_NOISE)})`)
  process.exit(1)
}
console.log(`✅ 达标：recall@${topK} ≥ ${pct(MIN_RECALL)}，误召回 ≤ ${pct(MAX_NOISE)}`)
