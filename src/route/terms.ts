const STOP_WORDS = new Set(`
  的 了 是 在 和 就 这 那 我 你 他 她 它 我们 你们 他们 什么 怎么 为什么
  一个 一下 可以 需要 应该 现在 然后 但是 因为 所以 如果 还是 就是 没有
  这个 那个 一个 一些 已经 可能 比较 进行 通过 关于 对于 以及 或者
  the a an and or of to in is are was were for with on at by this that
`.trim().split(/\s+/))

function normalize(text: string): string {
  return text.replace(/[\u3000\uff01-\uff5e]/g, (char) =>
    char === '\u3000' ? ' ' : String.fromCharCode(char.charCodeAt(0) - 0xfee0),
  ).toLowerCase().trim()
}

export function terms(text: string): Set<string> {
  const normalized = normalize(text)
  const result = new Set(normalized.match(/[a-z0-9_]{2,}/g) ?? [])
  for (const run of normalized.match(/[\u4e00-\u9fa5]+/g) ?? []) {
    for (let i = 1; i < run.length; i++) result.add(run.slice(i - 1, i + 1))
  }
  for (const word of STOP_WORDS) result.delete(word)
  return result
}

export function entryTerms(meta: { title?: string; summary?: string; tags?: readonly string[] }): Set<string> {
  return terms(`${meta.title ?? ''} ${meta.summary ?? ''} ${(meta.tags ?? []).join(' ')}`)
}

export function sharesTerm(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
  for (const term of a) if (b.has(term)) return true
  return false
}

export function overlap(a: ReadonlySet<string>, b: ReadonlySet<string>): number {
  if (a.size === 0 && b.size === 0) return 1
  let intersection = 0
  for (const term of a) if (b.has(term)) intersection += 1
  return intersection / (a.size + b.size - intersection)
}
