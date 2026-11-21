/**
 * R3 B 影子：只补 A 已召回、映射目标、ratio≥0.35 的候选；B.main ⊇ A.main。
 * 不修改生产 Router；C 仅从 R2 结果做单调性分析。
 */
import fs from 'node:fs'
import { MemoryContainer } from '/Users/admin/Desktop/Harness/plugin-dev/dsh-memory-container-breathe-exact/lib/container.js'
import { DEFAULT_ROUTE_CONFIG } from '/Users/admin/Desktop/Harness/plugin-dev/dsh-memory-container-breathe-exact/lib/route/types.js'
import { parseIntent, mergeIntent } from '../r2/intent.mjs'
import { decideB } from './b-policy.mjs'
import { estimateTextTokens, payloadText, TOKEN_SOURCE } from './token-meter.mjs'
const root='/tmp/run01/container';const c=new MemoryContainer(root);c.load({verify:true})
const base=JSON.parse(fs.readFileSync('/tmp/run01/r1-l1l2.json','utf8'))
const labels=JSON.parse(fs.readFileSync(new URL('../r2/intent-model.json',import.meta.url),'utf8'))
const hardCap=DEFAULT_ROUTE_CONFIG.budget.hard_cap
const metaOf=(id)=>{try{const e=c.readEntry(id);return e?.frontmatter||null}catch{return null}}
const projectOf=(id)=>{const m=metaOf(id);const s=(m?.title||'')+' '+(m?.summary||'')+' '+(m?.content||'');const p=['Alpha','Beta','Gamma','Delta'].find(x=>s.includes(x));return p||m?.scope_id||null}
const summaryOf=(id)=>{const m=metaOf(id);return (m?.summary||m?.title||'')}
const chars=(ids)=>ids.reduce((n,id)=>n+summaryOf(id).length,0)
const scopeOf=(x)=>x.scope?{workspaceId:'/b0',projectId:x.scope}:undefined

function referenceFor(x, target) {
  const tproject=projectOf(target)
  const same=x.hits.filter(h=>projectOf(h.id)===tproject)
  const pool=same.length?same:x.hits
  const max=Math.max(0,...pool.map(h=>h.score))
  return {score:max,source:same.length?'same_project':'fallback'}
}
const out=[]
const payloadOf=(ids)=>ids.map(id=>{const m=metaOf(id)||{};return {id,title:m.title||'',summary:m.summary||''}})
for(const x of base){
  const intent=mergeIntent(parseIntent(x.question),labels[x.id])
  const A=x.main.map(m=>m.id);let B=[...A];const trace=[]
  const eligible=['multi_aspect','multi_project','multi_project_compare'].includes(intent.intent_type)&&!intent.fallback_reason&&intent.confidence>=0.7&&!x.negative
  if(eligible){
    for(const t of x.targets){
      if(A.includes(t)) continue
      const hit=x.hits.find(h=>h.id===t)
      if(!hit){trace.push({target:t,status:'not_in_l1'});continue}
      const ref=referenceFor(x,t)
      if(!(ref.score>0)){trace.push({target:t,status:'ratio_unavailable',ref});continue}
      const ratio=hit.score/ref.score
      const fit=chars(B)+summaryOf(t).length<=hardCap
      const dec=decideB({ratio,fitsBudget:fit})
      if(dec.status!=='admitted'){trace.push({target:t,status:dec.status,ratio:Number(ratio.toFixed(3)),ref,score:hit.score});continue}
      B.push(t);trace.push({target:t,status:'admitted',ratio:Number(ratio.toFixed(3)),ref,score:hit.score})
    }
  } else trace.push({target:null,status:'not_applicable',intent:intent.intent_type,confidence:intent.confidence,fallback:intent.fallback_reason})
  const tokA=estimateTextTokens(payloadText(payloadOf(A)));const tokB=estimateTextTokens(payloadText(payloadOf(B)));out.push({case_id:x.id,negative:x.negative,targets:x.targets,intent,A_main:A,B_main:B,superset:A.every(id=>B.includes(id)),added:B.filter(id=>!A.includes(id)),removed:A.filter(id=>!B.includes(id)),trace,chars_A:chars(A),chars_B:chars(B),tokens_A:tokA,tokens_B:tokB,token_increase_pct:tokA?Number(((tokB-tokA)/tokA*100).toFixed(2)):null,token_source:TOKEN_SOURCE,hardCap})
}
fs.writeFileSync('/tmp/run01/r3-b.json',JSON.stringify(out,null,2))
const pos=out.filter(x=>!x.negative);const target=sum(pos,'targets');const hit=sum(pos,'targets',(x)=>x.targets.filter(t=>x.B_main.includes(t)).length);const aHit=sum(pos,'targets',(x)=>x.targets.filter(t=>x.A_main.includes(t)).length)
function sum(arr,_,fn){return arr.reduce((n,x)=>n+(fn?fn(x):x[_].length),0)}
console.log(JSON.stringify({A:round(aHit/target*100),B:round(hit/target*100),added:out.reduce((n,x)=>n+x.added.length,0),removed:out.reduce((n,x)=>n+x.removed.length,0),bulk:out.filter(x=>x.superset).length+'/'+out.length,charsA:pos.reduce((n,x)=>n+x.chars_A,0)/pos.length,charsB:pos.reduce((n,x)=>n+x.chars_B,0)/pos.length},null,2))
function round(x){return Number(x.toFixed(2))}
