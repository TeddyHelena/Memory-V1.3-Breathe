/**
 * R3 影子 payload Token：使用 DSH tokenMeter 的 estimateMessage 实现（同一启发式）。
 * 这不是宿主流式请求的 provider usage；不能冒充 Agent 实际输入 Token。
 */
import TokenMeter from '/Users/admin/Desktop/Harness/dsh-src-0.1.7-rc.2/packages/llm/token-meter/lib/index.js'
const meter = Object.create(TokenMeter.prototype)
export const TOKEN_SOURCE = 'TokenMeter.estimateMessage (heuristic, chars/4+overhead)'
export function estimateTextTokens(text) {
  return meter.estimateMessage({ role: 'user', content: [{ type: 'text', text }] })
}
export function payloadText(entries) {
  return '【本轮唤起】\n' + entries.map((e) => `- ${e.id} ${e.title}：${e.summary || ''}`).join('\n')
}
