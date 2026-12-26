/** 每活跃日自动转正上限（与 selectPromotable 默认值同源）。 */
export const AUTO_PROMOTE_DAILY_CAP = 3;
export function selectPromotable(candidates, alreadyToday, options = {}) {
    const cap = options.cap ?? AUTO_PROMOTE_DAILY_CAP;
    const maxSim = options.maxSimilarity ?? 0.9;
    const out = [];
    for (const c of candidates) {
        if (out.length + alreadyToday >= cap)
            break;
        if (!c.source_session || !c.source_session.trim())
            continue;
        if ((c.similarity ?? 0) > maxSim)
            continue;
        out.push(c.id);
    }
    return out;
}
/**
 * 【P8 R6】把 `.auto-promote.jsonl` 聚合成 selftest 可读的只读摘要。
 * 坏行/读文件失败必须显形（badLines/error），⛔ 不许伪装成「今天 0 条」。
 */
export function summarizeAutoPromoteAudit(rows, input) {
    let todayPromoted = 0;
    let todayBlocked = 0;
    const blockedByReason = {};
    let lastWriteAt = null;
    let lastBatch = null;
    for (let i = rows.length - 1; i >= 0; i--) {
        const at = rows[i]?.at;
        if (typeof at === 'string' && at.length > 0) {
            lastWriteAt = at;
            break;
        }
    }
    for (const row of rows) {
        let day = '';
        try {
            day = input.dayOf(row?.at);
        }
        catch {
            day = '';
        }
        if (day !== input.today)
            continue;
        if (row?.action === 'promoted')
            todayPromoted++;
        else if (row?.action === 'blocked') {
            todayBlocked++;
            const reason = typeof row.reason === 'string' && row.reason ? row.reason : 'unknown';
            blockedByReason[reason] = (blockedByReason[reason] ?? 0) + 1;
        }
    }
    for (let i = rows.length - 1; i >= 0; i--) {
        const batch = rows[i]?.batch;
        if (typeof batch === 'string' && batch.trim()) {
            lastBatch = batch;
            break;
        }
    }
    const lastBatchRows = lastBatch === null ? [] : rows.filter((r) => r?.batch === lastBatch).map((r) => ({
        id: typeof r.id === 'string' ? r.id : null,
        action: typeof r.action === 'string' ? r.action : null,
        before: r.before ?? null,
        after: r.after ?? null,
        reason: typeof r.reason === 'string' ? r.reason : null,
    }));
    const persistedUsed = input.state && input.state.day === input.today ? Math.max(0, input.state.count) : 0;
    const used = Math.max(persistedUsed, todayPromoted);
    const badLines = Math.max(0, input.badLines ?? 0);
    return {
        enabled: input.enabled,
        today: input.today,
        todayPromoted,
        todayBlocked,
        blockedByReason,
        quota: { cap: AUTO_PROMOTE_DAILY_CAP, used, remaining: Math.max(0, AUTO_PROMOTE_DAILY_CAP - used) },
        lastBatch,
        lastBatchRows,
        audit: {
            lines: rows.length + badLines,
            validLines: rows.length,
            badLines,
            lastWriteAt,
            error: input.error ?? null,
        },
    };
}
