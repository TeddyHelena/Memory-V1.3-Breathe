/**
 * ── 【P8 · 2026-10-19】候选转正配额（纯函数；接线开关默认关）────────────
 * 口径：每活跃日最多 3 条；必须有真会话 id；相似度超闸门的先不进。
 * ⛔ 只决定“谁可以转”，不执行转正本身。
 */
export interface PendingCandidate {
    id: string;
    source_session?: string;
    /** 与已有条目的最大相似度（0~1）；缺省 0 = 不拦 */
    similarity?: number;
}
/** 每活跃日自动转正上限（与 selectPromotable 默认值同源）。 */
export declare const AUTO_PROMOTE_DAILY_CAP = 3;
export declare function selectPromotable(candidates: readonly PendingCandidate[], alreadyToday: number, options?: {
    cap?: number;
    maxSimilarity?: number;
}): string[];
export interface AutoPromoteAuditSummary {
    enabled: boolean;
    today: string;
    todayPromoted: number;
    todayBlocked: number;
    blockedByReason: Record<string, number>;
    quota: {
        cap: number;
        used: number;
        remaining: number;
    };
    lastBatch: string | null;
    lastBatchRows: Array<{
        id: string | null;
        action: string | null;
        before: unknown;
        after: unknown;
        reason: string | null;
    }>;
    audit: {
        lines: number;
        validLines: number;
        badLines: number;
        lastWriteAt: string | null;
        error: string | null;
    };
}
/**
 * 【P8 R6】把 `.auto-promote.jsonl` 聚合成 selftest 可读的只读摘要。
 * 坏行/读文件失败必须显形（badLines/error），⛔ 不许伪装成「今天 0 条」。
 */
export declare function summarizeAutoPromoteAudit(rows: readonly Record<string, unknown>[], input: {
    badLines?: number;
    error?: string | null;
    enabled: boolean;
    today: string;
    dayOf: (at: unknown) => string;
    state?: {
        day: string;
        count: number;
    };
}): AutoPromoteAuditSummary;
