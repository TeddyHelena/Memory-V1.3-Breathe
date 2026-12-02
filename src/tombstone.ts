/**
 * 墓碑口径（唯一实现，宿主与渲染层共用）。
 *
 * 墓碑 = `memory_forget` 的 tombstone 模式产物：正文/摘要被抹、标题换成
 * `[已遗忘] <日期> <id>` 的中性标识，**只为审计留元数据**，不是一条还能读的记忆。
 *
 * 判据二选一即可（`title` 前缀 / `summary` 哨兵）——只认其中一条，
 * 就会在「只修了数据的一半」时漏判，这类漏判在 2026-10-19 的渲染层修过一次。
 *
 * ⚠️ 判据**不看 status**：`l2-contract` 规定「判到期」只准走 `temporalState`，
 * 而墓碑认的是「抹除痕迹」不是「日期状态」—— 摘要哨兵本来也只会出现在墓碑上。
 *
 * ⛔ 本文件不依赖任何宿主 API：宿主（`ui-html.ts`）与浏览器半身（`client/entry-text.ts`）
 * 都 import 它，保证两边对「什么算墓碑」只有一个答案。
 */
export function isTombstone(entry: { title?: unknown; summary?: unknown } | null | undefined): boolean {
  if (!entry) return false
  if (/^\[已遗忘\]/.test(String(entry.title ?? ''))) return true
  return /（已删除：仅保留元数据）/.test(String(entry.summary ?? ''))
}
