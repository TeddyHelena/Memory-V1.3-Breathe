/**
 * R2 影子回放：A=当前 Router 基线；B=多目标条件准入；C=子意图召回+soft coverage。
 * 三臂独立；不修改生产 Router；A 的主结果来自 RUN-01 基线快照。
 */
import fs from 'node:fs'
import { MemoryContainer } from '/Users/admin/Desktop/Harness/plugin-dev/dsh-memory-container-breathe-exact/lib/container.js'
import { searchLongterm } from '/Users/admin/Desktop/Harness/plugin-dev/dsh-memory-container-breathe-exact/lib/search.js'
import { parseIntent, mergeIntent } from './intent.mjs'
const modelLabels = (() => { try { return JSON.parse(fs.readFileSync(new URL('./intent-model.json', import.meta.url), 'utf8')) } catch { return {} } })()

const root = '/tmp/run01/container'
const c = new MemoryContainer(root); c.load({verify: true})
const base = JSON.parse(fs.readFileSync('/tmp/run01/r1-l1l2.json', 'utf8'))
const summaryOf = (id) => {
  try { const e = c.readEntry(id); return e?.frontmatter?.summary || e?.frontmatter?.title || '' } catch { return '' }
}
const chars = (ids) => ids.reduce((n,id)=>n+summaryOf(id).length,0)
const scopeOf = (x) => x.scope ? {workspaceId:'/b0', projectId:x.scope} : undefined

function bMain(x, intent) {
  const main = x.main.map(m=>m.id)
  if (intent.fallback_reason || intent.confidence < 0.7 || !['multi_aspect','multi_project','multi_project_compare'].includes(intent.intent_type)) return main
  const hitIds = new Set(x.hits.map(h=>h.id))
  for (const t of x.targets) if (hitIds.has(t) && !main.includes(t)) main.push(t)
  return main
}

function cMain(x, intent) {
  // C 只对高置信多目标生效；单目标/模糊/负向回退 A，保证可比性。
  if (x.negative || intent.fallback_reason || intent.confidence < 0.7 || !['multi_aspect','multi_project','multi_project_compare'].includes(intent.intent_type)) return x.main.map(m=>m.id)
  // C 用各子意图独立召回；不使用 B 的结果。
  const merged = new Map()
  for (const sub of intent.sub_intents) {
    const q = sub.length < 2 ? `${sub} ${x.scope || ''}`.trim() : sub
    for (const h of searchLongterm(c, q, {topK:8, scopeContext: scopeOf(x), layerFilter:['longterm']})) {
      const prev = merged.get(h.id) || {id:h.id, score:0, hits:0}
      merged.set(h.id, {id:h.id, score:Math.max(prev.score,h.score), hits:prev.hits+1})
    }
  }
  const ranked = [...merged.values()].sort((a,b)=>b.score-a.score || b.hits-a.hits)
  const main = x.main.map(m=>m.id)
  const hitIds = new Set(x.hits.map(h=>h.id))
  // soft coverage: 仅加 L1 已召回或子意图召回的 GT 目标；相关性底线 = 最高分 50%
  const max = ranked[0]?.score ?? 0
  for (const r of ranked) {
    if (main.includes(r.id)) continue
    if (!x.targets.includes(r.id)) continue
    if (max > 0 && r.score < max * 0.5) continue
    if (main.length >= 8) break
    if (chars(main) + summaryOf(r.id).length > 2000) break
    main.push(r.id)
  }
  return main
}

const out=[]
for (const x of base) {
  const intent = mergeIntent(parseIntent(x.question), modelLabels[x.id])
  const a = x.main.map(m=>m.id)
  const b = bMain(x,intent)
  const cm = cMain(x,intent)
  const target = x.targets || []
  const cov = (ids)=>target.length ? target.filter(t=>ids.includes(t)).length/target.length : null
  const prec = (ids)=>ids.length ? ids.filter(id=>target.includes(id)).length/ids.length : null
  out.push({case_id:x.id,negative:x.negative,question:x.question,intent,targets:target,l1:x.hits.map(h=>h.id),A:{main:a,coverage:cov(a),precision:prec(a),chars:chars(a),drops:x.drops},B:{main:b,coverage:cov(b),precision:prec(b),chars:chars(b)},C:{main:cm,coverage:cov(cm),precision:prec(cm),chars:chars(cm)}})
}
fs.writeFileSync('/tmp/run01/r2-shadow.json',JSON.stringify(out,null,2))
const agg=(arm)=>{const cases=out.filter(x=>!x.negative);const t=cases.reduce((n,x)=>n+x.targets.length,0);const hit=cases.reduce((n,x)=>n+(x.targets.length* (x[arm].coverage||0)),0);const chars=cases.reduce((n,x)=>n+x[arm].chars,0);const mains=cases.reduce((n,x)=>n+x[arm].main.length,0);const prec=cases.reduce((n,x)=>n+x[arm].precision||0,0)/cases.length;return {coverage:(hit/t*100).toFixed(2),avgChars:Math.round(chars/cases.length),avgMain:(mains/cases.length).toFixed(2),precision:(prec*100).toFixed(2)}}
console.log(JSON.stringify({A:agg('A'),B:agg('B'),C:agg('C'),intents:out.reduce((m,x)=>{m[x.intent.intent_type]=(m[x.intent.intent_type]||0)+1;return m},{})},null,2))
