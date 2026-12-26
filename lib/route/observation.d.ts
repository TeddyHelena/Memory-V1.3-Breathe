import type { ScoredEntry } from './types.js';
export interface QuerySource {
    session: string;
    seq: number;
}
type Assembly = {
    session?: {
        id?: unknown;
    };
    agent?: {
        id?: unknown;
        session?: {
            id?: unknown;
        };
    };
    signal?: {
        aborted: boolean;
    };
};
export declare class RouteObservations {
    private readonly warn;
    readonly batch: `${string}-${string}-${string}-${string}-${string}`;
    private readonly sessions;
    private readonly reasons;
    private readonly writeFailures;
    private readonly warned;
    constructor(warn: (message: string) => void);
    private session;
    boundary(id: unknown, type: 'turn/start' | 'turn/end', turn: unknown, seq: unknown): void;
    userMessage(id: unknown, seq: unknown, text: string): QuerySource | undefined;
    observe(input: {
        assembly?: Assembly;
        legacySession?: string;
        legacyTurn?: number;
        legacySource?: QuerySource;
        query: string;
        main?: readonly ScoredEntry[];
    }): {
        schemaVersion: number;
        batch: `${string}-${string}-${string}-${string}-${string}`;
        assemblySession: string | null;
        assemblyTurn: number | null;
        turnStartSeq: number | null;
        sourceSeq: number | null;
        sampleStatus: string;
        firstTrustedSample: boolean;
        selectedIds: string[] | null;
        comboHash: string | null;
        inSetSize: number | null;
        inSetChanged: boolean | null;
        topicOverlap: number | null;
        queryTermCount: number | null;
        relatedSelectedCount: number | null;
    };
    trouble(kind: string): void;
    snapshot(): {
        batch: `${string}-${string}-${string}-${string}-${string}`;
        reasons: {
            [x: string]: number;
        };
        failures: {
            [x: string]: number;
        };
    };
}
export {};
