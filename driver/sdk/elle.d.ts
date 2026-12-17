import type { AssertionDetail, AssertionOptionInput } from "./types.js";
/**
 * A single read or append operation within an Elle `list-append` transaction.
 *
 * - `{ type: "r", key, value }`: observed list value for `key` (`null` means key absent / empty `[]`).
 * - `{ type: "append", key, value }`: unique positive integer appended to `key`.
 */
export type ElleReadOp = {
    type: "r";
    key: string;
    value: number[] | null;
};
export type ElleAppendOp = {
    type: "append";
    key: string;
    value: number;
};
export type ElleOp = ElleReadOp | ElleAppendOp;
/**
 * Outcome of a recorded transaction:
 * - `"ok"`: definitely committed.
 * - `"aborted"`: definitely aborted / rolled back (never committed).
 * - `"indeterminate"`: outcome unknown (e.g. network drop or timeout during COMMIT).
 */
export type ElleTxnStatus = "ok" | "aborted" | "indeterminate";
export interface ElleTxn {
    id: number;
    status: ElleTxnStatus;
    ops: ElleOp[];
    client?: string;
    node?: string;
    meta?: Record<string, unknown>;
}
export interface ElleTxnMeta {
    id?: number;
    client?: string;
    node?: string;
    meta?: Record<string, unknown>;
}
export interface ElleTxnInput extends ElleTxnMeta {
    status: ElleTxnStatus;
    ops: readonly ElleOp[];
}
export type ElleEdgeKind = "ww" | "wr" | "rw";
export interface ElleEdge {
    from: number;
    to: number;
    kind: ElleEdgeKind;
    key?: string;
}
export type ElleViolationKind = "g0" | "g1a" | "g1b" | "p2" | "p4" | "g1c" | "g_single" | "g2_item" | "durability";
export interface ElleViolation {
    kind: ElleViolationKind;
    message: string;
    key?: string;
    txns?: number[];
    cycle?: number[];
    cycleEdges?: ElleEdge[];
    detail?: Record<string, unknown>;
}
export type ElleIsolationLevel = "read_committed" | "repeatable_read" | "snapshot_isolation" | "serializable";
export interface ElleChecksConfig {
    g0?: boolean;
    g1a?: boolean;
    g1b?: boolean;
    p2?: boolean;
    p4?: boolean;
    g1c?: boolean;
    gSingle?: boolean;
    g2Item?: boolean;
    durability?: boolean;
}
export interface ElleCheckOptions {
    isolation?: ElleIsolationLevel;
    checks?: ElleChecksConfig;
}
export interface ElleAssertOptions extends ElleCheckOptions {
    prefix?: string;
}
export type ElleFinalState = ReadonlyMap<string, readonly number[]> | Readonly<Record<string, readonly number[]>>;
export interface ElleSdkLike {
    always(id: string, ok: boolean, detail?: AssertionDetail, options?: AssertionOptionInput): void;
    reachable(id: string): void;
}
export interface ElleStats {
    totalTxns: number;
    okTxns: number;
    abortedTxns: number;
    indeterminateTxns: number;
    effectiveIndeterminateTxns: number;
    keysObserved: number;
    wwEdges: number;
    wrEdges: number;
    rwEdges: number;
}
export interface ElleReport {
    ok: boolean;
    isolation: ElleIsolationLevel;
    violations: ElleViolation[];
    anomalies: ElleViolation[];
    byKind: Record<ElleViolationKind, ElleViolation[]>;
    edges: ElleEdge[];
    stats: ElleStats;
}
/**
 * Generic, zero-dependency Elle `list-append` transactional isolation history recorder & verifier.
 *
 * Implements Adya (1999) / Elle (Alvaro & Kingsbury, VLDB 2020) anomaly detection:
 * - G0: Dirty Write (`ww` cycle, divergent list prefixes, duplicate elements, intra-txn reordering)
 * - G1a: Aborted Read (definitely-aborted write observed; indeterminate writes never false-positive)
 * - G1b: Intermediate Read (non-final write of a multi-append txn observed by another txn)
 * - P2: Non-Repeatable Read (two reads of the same key in one txn differ with no intervening own write)
 * - P4: Lost Update (concurrent read-before-append on the same key / overwritten stale read)
 * - G1c: Circular Information Flow (cycle in `ww ∪ wr` containing `wr`)
 * - G-single: Snapshot Isolation anomaly (cycle with 1 `rw` edge and >= 1 `ww`/`wr` edges)
 * - G2-item: Write Skew (cycle with >= 2 `rw` edges)
 * - Durability: every append of an `"ok"` txn is present in `finalState` (when supplied)
 */
export declare class ElleListAppendHistory {
    private nextValueCounter;
    private nextTxnIdCounter;
    private readonly txnsById;
    private readonly txnOrder;
    /**
     * Allocates a globally unique positive monotonic integer for use in `append` operations.
     */
    nextValue(_key?: string): number;
    /**
     * Allocates a unique positive monotonic transaction ID.
     */
    nextTxnId(): number;
    /**
     * Number of recorded transactions.
     */
    get size(): number;
    /**
     * Read-only view of all recorded transactions in insertion order.
     */
    getTransactions(): readonly ElleTxn[];
    /**
     * Clears all recorded transactions and resets ID/value counters.
     */
    clear(): void;
    /**
     * Records a transaction with explicit status and operations.
     */
    record(input: ElleTxnInput): ElleTxn;
    /**
     * Convenience wrapper to record a committed (`"ok"`) transaction.
     */
    recordOk(ops: readonly ElleOp[], meta?: ElleTxnMeta): ElleTxn;
    /**
     * Convenience wrapper to record a definitely aborted (`"aborted"`) transaction.
     */
    recordAborted(ops: readonly ElleOp[], meta?: ElleTxnMeta): ElleTxn;
    /**
     * Convenience wrapper to record an indeterminate (`"indeterminate"`) transaction
     * (e.g. commit timed out or connection dropped).
     */
    recordIndeterminate(ops: readonly ElleOp[], meta?: ElleTxnMeta): ElleTxn;
    /**
     * Analyzes the recorded history (and optional `finalState` snapshot) and returns a detailed report.
     */
    check(finalState?: ElleFinalState, options?: ElleCheckOptions): ElleReport;
    /**
     * Runs `check(finalState, options)` and emits standard Savescum SDK assertions:
     * - `always("${prefix}_no_g0", ...)`
     * - `always("${prefix}_no_g1a", ...)`
     * - `always("${prefix}_no_g1b", ...)`
     * - `always("${prefix}_no_p2", ...)` (when enabled by isolation level)
     * - `always("${prefix}_no_p4_lost_update", ...)` (when enabled by isolation level)
     * - `always("${prefix}_no_g1c", ...)` (when enabled by isolation level)
     * - `always("${prefix}_no_si_cycle", ...)` (when enabled by isolation level)
     * - `always("${prefix}_no_g2_write_skew", ...)` (in serializable mode) OR
     *   `reachable("${prefix}_g2_write_skew")` (when observed under weaker isolation like SI)
     * - `always("${prefix}_durability", ...)` (when `finalState` is provided and enabled)
     */
    assertWithSdk(sdk: ElleSdkLike, finalState?: ElleFinalState, options?: ElleAssertOptions): ElleReport;
}
/**
 * Creates a new Elle `list-append` transactional history recorder and verifier.
 */
export declare function createElleListAppendHistory(): ElleListAppendHistory;
