import { randomUUID } from 'node:crypto';
import { entryTerms, overlap, sharesTerm, terms } from './terms.js';
const MAX_SESSIONS = 128;
const WARN_INTERVAL_MS = 60_000;
function isSequence(value) {
    return Number.isSafeInteger(value) && Number(value) >= 0;
}
function isSessionId(value) {
    return typeof value === 'string' && value.trim().length > 0;
}
function comboHash(value) {
    let hash = 5381;
    for (let i = 0; i < value.length; i++)
        hash = (hash * 33 + value.charCodeAt(i)) >>> 0;
    return hash.toString(16).padStart(8, '0');
}
export class RouteObservations {
    warn;
    batch = randomUUID();
    sessions = new Map();
    reasons = {};
    writeFailures = {};
    warned = new Map();
    constructor(warn) {
        this.warn = warn;
    }
    session(id) {
        const existing = this.sessions.get(id);
        const value = existing ?? { lastSeq: -1, lastTurn: 0 };
        this.sessions.delete(id);
        this.sessions.set(id, value);
        if (this.sessions.size > MAX_SESSIONS) {
            const oldest = this.sessions.keys().next();
            if (!oldest.done)
                this.sessions.delete(oldest.value);
        }
        return value;
    }
    boundary(id, type, turn, seq) {
        if (!isSessionId(id))
            return;
        const session = this.session(id);
        if (!isSequence(seq) || !isSequence(turn) || turn === 0) {
            session.open = undefined;
            return;
        }
        if (seq <= session.lastSeq)
            return;
        session.lastSeq = seq;
        if (type === 'turn/end') {
            session.open = undefined;
            return;
        }
        if (turn <= session.lastTurn) {
            session.query = undefined;
            session.selected = undefined;
        }
        session.lastTurn = turn;
        session.open = { turn, turnStartSeq: seq };
    }
    userMessage(id, seq, text) {
        if (!isSessionId(id) || !isSequence(seq))
            return;
        const session = this.session(id);
        if (seq > session.lastSeq) {
            session.lastSeq = seq;
            session.query = { session: id, seq, text };
        }
        if (session.query?.seq === seq && session.query.text === text)
            return { session: id, seq };
    }
    observe(input) {
        const agentId = input.assembly?.agent?.id;
        // DSH AssembleContext exposes `session` directly. Keep the nested agent
        // shape only for compatibility with older diagnostic fixtures.
        const assembledSession = input.assembly?.session?.id ?? input.assembly?.agent?.session?.id;
        const sessionId = assembledSession ?? agentId;
        const session = isSessionId(sessionId) ? this.sessions.get(sessionId) : undefined;
        const turn = session?.open;
        const query = session?.query;
        const ids = input.main?.map((entry) => entry.meta.id);
        const key = ids && JSON.stringify([...new Set(ids)].sort());
        const row = (status, first = false, queryTerms, prior) => {
            this.reasons[status] = (this.reasons[status] ?? 0) + 1;
            return {
                schemaVersion: 1,
                batch: this.batch,
                assemblySession: isSessionId(sessionId) ? sessionId : null,
                assemblyTurn: turn?.turn ?? null,
                turnStartSeq: turn?.turnStartSeq ?? null,
                sourceSeq: input.legacySource?.seq ?? null,
                sampleStatus: status,
                firstTrustedSample: first,
                selectedIds: ids ?? null,
                comboHash: key === undefined ? null : comboHash(key),
                inSetSize: ids?.length ?? null,
                inSetChanged: prior && key !== undefined ? prior.key !== key : null,
                topicOverlap: prior && queryTerms ? overlap(prior.terms, queryTerms) : null,
                queryTermCount: queryTerms?.size ?? null,
                relatedSelectedCount: queryTerms && input.main
                    ? input.main.filter((entry) => sharesTerm(entryTerms(entry.meta), queryTerms)).length : null,
            };
        };
        if (!isSessionId(sessionId))
            return row('missing-agent');
        if (agentId !== undefined && sessionId !== agentId)
            return row('conflicting-agent');
        if (!input.assembly?.signal)
            return row('diagnostic-assembly');
        if (input.assembly.signal.aborted)
            return row('cancelled-assembly');
        if (!session || !turn)
            return row('missing-open-turn');
        if (!ids || key === undefined)
            return row(input.query ? 'route-error' : 'empty-query');
        if (input.legacySession !== sessionId || input.legacyTurn !== turn.turn)
            return row('legacy-turn-mismatch');
        if (!query || input.legacySource?.session !== sessionId || input.legacySource.seq !== query.seq || input.query !== query.text) {
            return row('legacy-query-mismatch');
        }
        const previous = session.selected;
        if (previous?.turn === turn)
            return row(previous.seq === query.seq ? 'repeat-assembly' : 'same-turn-steering');
        const queryTerms = terms(query.text);
        const prior = previous?.turn.turn === turn.turn - 1 ? previous : undefined;
        const result = row('trusted', true, queryTerms, prior);
        session.selected = { seq: query.seq, turn, terms: queryTerms, key };
        return result;
    }
    trouble(kind) {
        this.writeFailures[kind] = (this.writeFailures[kind] ?? 0) + 1;
        const now = Date.now();
        const previous = this.warned.get(kind);
        if (previous !== undefined && now - previous < WARN_INTERVAL_MS)
            return;
        this.warned.set(kind, now);
        try {
            this.warn(`[V1.4] 路由观测失败 ${kind}（累计 ${this.writeFailures[kind]}）`);
        }
        catch { /* diagnostics only */ }
    }
    snapshot() {
        return { batch: this.batch, reasons: { ...this.reasons }, failures: { ...this.writeFailures } };
    }
}
