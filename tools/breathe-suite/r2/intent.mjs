/** R2 查询意图解析：规则 + 确定性回退；模型层只产出结构，不决定注入。 */
const PROJECTS = ['Alpha', 'Beta', 'Gamma', 'Delta']

export function parseIntent(q) {
  const text = String(q)
  const projects = PROJECTS.filter((p) => text.includes(p))
  const allProjects = /所有项目|哪些项目|分别在哪些/.test(text)
  const compare = /比较|区别|分别|不同|和.+(的|在)/.test(text)
  const ambiguous = /上次|之前|那个|那个方案|上次说/.test(text) && projects.length === 0
  const negative = /吗[？?]?$/.test(text) && !/还是|是否/.test(text) ? 'possible' : 'none'
  let sub = []
  let type = 'single'
  let confidence = 0.9
  let fallback = null

  // 显式的并列目标：缓存/锁、审计/索引重建、项目 A/B
  if (/缓存和锁|缓存.*锁|锁.*缓存/.test(text)) {
    sub = ['缓存', '锁']; type = 'multi_aspect'; confidence = 0.86
  } else if (/审计和索引重建|审计.*索引重建|索引重建.*审计/.test(text)) {
    sub = ['审计', '索引重建']; type = 'multi_aspect'; confidence = 0.86
  } else if (/Alpha.*Beta|Beta.*Alpha/.test(text) && /同步层|缓存|部署|锁/.test(text)) {
    sub = PROJECTS.filter((p) => text.includes(p)).map((p) => [p, (text.match(/同步层|缓存|部署|锁/) || [''])[0]].filter(Boolean).join(' '));
    type = 'multi_project_compare'; confidence = 0.88
  } else if (/Gamma.*Delta|Delta.*Gamma/.test(text)) {
    sub = PROJECTS.filter((p) => text.includes(p)).map((p) => [p, (text.match(/部署|发布|参数|灰度/) || [''])[0]].filter(Boolean).join(' '));
    type = 'multi_project_compare'; confidence = 0.82
  } else if (allProjects && /灰度|部署|锁|缓存|审计|索引|同步层/.test(text)) {
    sub = ['灰度', '部署', '锁', '缓存', '审计', '索引'].filter((x) => text.includes(x));
    type = sub.length > 1 ? 'multi_aspect' : 'multi_project'; confidence = 0.8
  }

  if (ambiguous) { type = 'ambiguous'; confidence = 0.35; fallback = 'ambiguous_reference' }
  if (sub.length === 0) { sub = [text]; }
  if (sub.length > 1 && type === 'single') { type = 'multi_aspect'; confidence = 0.75 }
  if (compare && sub.length === 1 && !allProjects) { type = 'multi_project_compare'; confidence = Math.min(confidence, 0.7); fallback = 'no_explicit_sub_intent' }

  return {
    query: text,
    intent_type: type,
    sub_intents: sub,
    target_dimensions: [...new Set(sub.map((s) => s.replace(/^(Alpha|Beta|Gamma|Delta)\s*/, '')))],
    project_scope: projects.length ? projects : (allProjects ? 'all' : []),
    confidence,
    fallback_reason: fallback,
  }
}

/** 合并规则与模型：模型只提结构；低置信/冲突/缺字段时确定性回退规则。 */
export function mergeIntent(rule, model) {
  if (!model || typeof model !== 'object') return { ...rule, source: 'rule', model_used: false }
  const types = ['single', 'multi_aspect', 'multi_project', 'multi_project_compare', 'ambiguous']
  const ok = types.includes(model.intent_type) && Array.isArray(model.sub_intents) && model.sub_intents.length > 0 && Number.isFinite(model.confidence)
  if (!ok || model.confidence < 0.7) return { ...rule, source: 'rule', model_used: false, fallback_reason: model.fallback_reason || 'low_confidence_or_invalid' }
  if (rule.intent_type !== 'single' && model.intent_type === 'single' && rule.confidence >= 0.8) {
    return { ...rule, source: 'rule', model_used: false, fallback_reason: 'model_rule_conflict' }
  }
  return {
    ...rule,
    intent_type: model.intent_type,
    sub_intents: model.sub_intents,
    target_dimensions: Array.isArray(model.target_dimensions) ? model.target_dimensions : rule.target_dimensions,
    project_scope: model.project_scope ?? rule.project_scope,
    confidence: model.confidence,
    fallback_reason: model.fallback_reason ?? null,
    source: 'model',
    model_used: true,
    rule_intent_type: rule.intent_type,
  }
}
