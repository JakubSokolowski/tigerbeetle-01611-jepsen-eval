function resolveChecks(options) {
    const isolation = options?.isolation ?? "serializable";
    const base = isolation === "read_committed"
        ? {
            g0: true,
            g1a: true,
            g1b: true,
            p2: false,
            p4: false,
            g1c: true,
            gSingle: false,
            g2Item: false,
            durability: true,
        }
        : isolation === "repeatable_read"
            ? {
                g0: true,
                g1a: true,
                g1b: true,
                p2: true,
                p4: true,
                g1c: true,
                gSingle: false,
                g2Item: false,
                durability: true,
            }
            : isolation === "snapshot_isolation"
                ? {
                    g0: true,
                    g1a: true,
                    g1b: true,
                    p2: true,
                    p4: true,
                    g1c: true,
                    gSingle: true,
                    g2Item: false,
                    durability: true,
                }
                : {
                    g0: true,
                    g1a: true,
                    g1b: true,
                    p2: true,
                    p4: true,
                    g1c: true,
                    gSingle: true,
                    g2Item: true,
                    durability: true,
                };
    const overrides = options?.checks;
    if (overrides) {
        if (overrides.g0 !== undefined)
            base.g0 = overrides.g0;
        if (overrides.g1a !== undefined)
            base.g1a = overrides.g1a;
        if (overrides.g1b !== undefined)
            base.g1b = overrides.g1b;
        if (overrides.p2 !== undefined)
            base.p2 = overrides.p2;
        if (overrides.p4 !== undefined)
            base.p4 = overrides.p4;
        if (overrides.g1c !== undefined)
            base.g1c = overrides.g1c;
        if (overrides.gSingle !== undefined)
            base.gSingle = overrides.gSingle;
        if (overrides.g2Item !== undefined)
            base.g2Item = overrides.g2Item;
        if (overrides.durability !== undefined)
            base.durability = overrides.durability;
    }
    return { isolation, checks: base };
}
function isViolationEnabled(kind, checks) {
    switch (kind) {
        case "g0":
            return checks.g0;
        case "g1a":
            return checks.g1a;
        case "g1b":
            return checks.g1b;
        case "p2":
            return checks.p2;
        case "p4":
            return checks.p4;
        case "g1c":
            return checks.g1c;
        case "g_single":
            return checks.gSingle;
        case "g2_item":
            return checks.g2Item;
        case "durability":
            return checks.durability;
    }
}
function arraysEqual(a, b) {
    if (a.length !== b.length)
        return false;
    for (let i = 0; i < a.length; i++) {
        if (a[i] !== b[i])
            return false;
    }
    return true;
}
function isPrefix(shorter, longer) {
    if (shorter.length > longer.length)
        return false;
    for (let i = 0; i < shorter.length; i++) {
        if (shorter[i] !== longer[i])
            return false;
    }
    return true;
}
function normalizeFinalState(finalState) {
    if (finalState === undefined) {
        return null;
    }
    const out = new Map();
    if (finalState instanceof Map) {
        const keys = [...finalState.keys()].sort();
        for (const key of keys) {
            const list = finalState.get(key);
            out.set(key, list ? [...list] : []);
        }
        return out;
    }
    const record = finalState;
    const keys = Object.keys(record).sort();
    for (const key of keys) {
        const list = record[key];
        out.set(key, list ? [...list] : []);
    }
    return out;
}
function cloneOp(op) {
    if (op.type === "r") {
        return {
            type: "r",
            key: op.key,
            value: op.value === null ? null : [...op.value],
        };
    }
    return {
        type: "append",
        key: op.key,
        value: op.value,
    };
}
function formatCycleMessage(label, cycleEdges) {
    if (cycleEdges.length === 0) {
        return label;
    }
    const parts = [`T${cycleEdges[0].from}`];
    for (const edge of cycleEdges) {
        const keyPart = edge.key !== undefined ? `(${edge.key})` : "";
        parts.push(`-${edge.kind}${keyPart}-> T${edge.to}`);
    }
    return `${label}: ${parts.join(" ")}`;
}
function formatViolationDetail(violations) {
    if (violations.length === 0) {
        return undefined;
    }
    const first = violations[0];
    const out = {
        kind: first.kind,
        message: first.message,
        count: violations.length,
    };
    if (first.key !== undefined)
        out.key = first.key;
    if (first.txns !== undefined)
        out.txns = first.txns;
    if (first.cycle !== undefined)
        out.cycle = first.cycle;
    if (first.detail !== undefined) {
        for (const [k, v] of Object.entries(first.detail)) {
            if (!(k in out)) {
                out[k] = v;
            }
        }
    }
    return out;
}
function isRwOnly(info) {
    return info.kinds.has("rw") && !info.kinds.has("ww") && !info.kinds.has("wr");
}
function hasWwOrWr(info) {
    return info.kinds.has("ww") || info.kinds.has("wr");
}
function computeSccs(nodes, adj, allowEdge) {
    let index = 0;
    const indices = new Map();
    const lowlink = new Map();
    const onStack = new Set();
    const tarjanStack = [];
    const sccOf = new Map();
    const sccs = [];
    for (const root of nodes) {
        if (indices.has(root))
            continue;
        // Iterative Tarjan to avoid stack overflow on large histories
        const callStack = [];
        const pushNode = (node) => {
            indices.set(node, index);
            lowlink.set(node, index);
            index += 1;
            tarjanStack.push(node);
            onStack.add(node);
            const out = adj.get(node);
            const neighbors = [];
            if (out) {
                for (const [nbr, info] of out.entries()) {
                    if (allowEdge(info)) {
                        neighbors.push(nbr);
                    }
                }
            }
            callStack.push({ node, neighbors, nextIdx: 0 });
        };
        pushNode(root);
        while (callStack.length > 0) {
            const frame = callStack[callStack.length - 1];
            if (frame.nextIdx < frame.neighbors.length) {
                const nbr = frame.neighbors[frame.nextIdx++];
                if (!indices.has(nbr)) {
                    pushNode(nbr);
                }
                else if (onStack.has(nbr)) {
                    const curLow = lowlink.get(frame.node);
                    const nbrIdx = indices.get(nbr);
                    if (nbrIdx < curLow) {
                        lowlink.set(frame.node, nbrIdx);
                    }
                }
            }
            else {
                callStack.pop();
                if (callStack.length > 0) {
                    const parent = callStack[callStack.length - 1];
                    const childLow = lowlink.get(frame.node);
                    const parentLow = lowlink.get(parent.node);
                    if (childLow < parentLow) {
                        lowlink.set(parent.node, childLow);
                    }
                }
                if (lowlink.get(frame.node) === indices.get(frame.node)) {
                    const sccId = sccs.length;
                    const comp = [];
                    while (true) {
                        const w = tarjanStack.pop();
                        onStack.delete(w);
                        sccOf.set(w, sccId);
                        comp.push(w);
                        if (w === frame.node)
                            break;
                    }
                    sccs.push(comp);
                }
            }
        }
    }
    return { sccOf, sccs };
}
function buildCycleEdges(cycle, adj, pickKind) {
    const edges = [];
    for (let i = 0; i + 1 < cycle.length; i++) {
        const from = cycle[i];
        const to = cycle[i + 1];
        const info = adj.get(from)?.get(to);
        if (!info)
            continue;
        const kind = pickKind(info, i);
        const key = info.keyByKind.get(kind);
        edges.push(key !== undefined ? { from, to, kind, key } : { from, to, kind });
    }
    return edges;
}
function findSimpleCycleDfs(nodes, adj, allowEdge) {
    const color = new Map();
    const parent = new Map();
    for (const start of nodes) {
        if ((color.get(start) ?? 0) !== 0)
            continue;
        const stack = [];
        color.set(start, 1);
        stack.push({ node: start, iter: (adj.get(start) ?? new Map()).entries() });
        while (stack.length > 0) {
            const top = stack[stack.length - 1];
            const next = top.iter.next();
            if (next.done) {
                color.set(top.node, 2);
                stack.pop();
                continue;
            }
            const [nbr, info] = next.value;
            if (!allowEdge(info))
                continue;
            const c = color.get(nbr) ?? 0;
            if (c === 1) {
                const cycle = [nbr];
                let cur = top.node;
                while (cur !== nbr) {
                    cycle.push(cur);
                    const p = parent.get(cur);
                    if (p === undefined)
                        break;
                    cur = p;
                }
                cycle.push(nbr);
                cycle.reverse();
                return cycle;
            }
            if (c === 0) {
                parent.set(nbr, top.node);
                color.set(nbr, 1);
                stack.push({ node: nbr, iter: (adj.get(nbr) ?? new Map()).entries() });
            }
        }
    }
    return null;
}
/**
 * Finds a shortest path from `start` to `target` using edges matching `allowEdge`,
 * restricted to nodes with `sccOf.get(node) === requiredScc` (if provided).
 */
function findShortestPath(start, target, adj, allowEdge, sccOf, requiredScc) {
    const prev = new Map();
    const queue = [start];
    prev.set(start, null);
    let head = 0;
    while (head < queue.length) {
        const cur = queue[head++];
        const out = adj.get(cur);
        if (!out)
            continue;
        for (const [nxt, info] of out.entries()) {
            if (!allowEdge(info))
                continue;
            if (sccOf !== undefined && requiredScc !== undefined && sccOf.get(nxt) !== requiredScc) {
                continue;
            }
            if (nxt === target) {
                const path = [target];
                let p = cur;
                while (p !== null) {
                    path.push(p);
                    p = prev.get(p) ?? null;
                }
                path.reverse();
                return path;
            }
            if (!prev.has(nxt)) {
                prev.set(nxt, cur);
                queue.push(nxt);
            }
        }
    }
    return null;
}
/**
 * Finds a cycle in `ww ∪ wr` containing at least one `wr` edge (G1c: Circular Information Flow).
 */
function findG1cCycle(nodes, adj) {
    const { sccOf, sccs } = computeSccs(nodes, adj, hasWwOrWr);
    const nonTrivial = new Set();
    for (let i = 0; i < sccs.length; i++) {
        if (sccs[i].length >= 2)
            nonTrivial.add(i);
    }
    if (nonTrivial.size === 0)
        return null;
    for (const u of nodes) {
        const uScc = sccOf.get(u);
        if (uScc === undefined || !nonTrivial.has(uScc))
            continue;
        const out = adj.get(u);
        if (!out)
            continue;
        for (const [v, info] of out.entries()) {
            if (!info.kinds.has("wr"))
                continue;
            if (sccOf.get(v) !== uScc)
                continue;
            const path = findShortestPath(v, u, adj, hasWwOrWr, sccOf, uScc);
            if (path) {
                const cycle = [u, ...path];
                const edges = buildCycleEdges(cycle, adj, (edgeInfo, hopIdx) => {
                    if (hopIdx === 0)
                        return "wr";
                    return edgeInfo.kinds.has("wr") ? "wr" : "ww";
                });
                return { cycle, edges };
            }
        }
    }
    return null;
}
/**
 * Finds a cycle containing exactly 1 `rw`-only edge and >= 1 `ww`/`wr` edges (Adya G-single / SI anomaly).
 */
function findGSingleCycle(nodes, adj, fullSccOf, nonTrivialFullSccs) {
    if (nonTrivialFullSccs.size === 0)
        return null;
    for (const u of nodes) {
        const uScc = fullSccOf.get(u);
        if (uScc === undefined || !nonTrivialFullSccs.has(uScc))
            continue;
        const out = adj.get(u);
        if (!out)
            continue;
        for (const [v, info] of out.entries()) {
            if (!isRwOnly(info))
                continue;
            if (fullSccOf.get(v) !== uScc)
                continue;
            const path = findShortestPath(v, u, adj, hasWwOrWr, fullSccOf, uScc);
            if (path) {
                const cycle = [u, ...path];
                const edges = buildCycleEdges(cycle, adj, (edgeInfo, hopIdx) => {
                    if (hopIdx === 0)
                        return "rw";
                    return edgeInfo.kinds.has("ww") ? "ww" : "wr";
                });
                return { cycle, edges };
            }
        }
    }
    return null;
}
/**
 * Finds a simple cycle containing >= 2 `rw`-only edges (Adya G2-item: Write Skew).
 */
function findG2ItemCycle(nodes, adj, fullSccOf, nonTrivialFullSccs, hasStrongerCycle) {
    if (nonTrivialFullSccs.size === 0)
        return null;
    if (!hasStrongerCycle) {
        // No 0-rw (G0/G1c) or 1-rw (G-single) cycle exists, so any cycle in the full graph
        // is guaranteed to be a simple cycle with >= 2 rw-only edges.
        const cycle = findSimpleCycleDfs(nodes, adj, () => true);
        if (!cycle)
            return null;
        const edges = buildCycleEdges(cycle, adj, (info) => info.kinds.has("ww") ? "ww" : info.kinds.has("wr") ? "wr" : "rw");
        return { cycle, edges };
    }
    // A stronger cycle exists elsewhere in the graph; search specifically for a simple cycle
    // with >= 2 rw-only edges using a 2-state BFS (state = (node, sawSecondRw)) per SCC.
    for (const u of nodes) {
        const uScc = fullSccOf.get(u);
        if (uScc === undefined || !nonTrivialFullSccs.has(uScc))
            continue;
        const out = adj.get(u);
        if (!out)
            continue;
        for (const [v, info] of out.entries()) {
            if (!isRwOnly(info))
                continue;
            if (fullSccOf.get(v) !== uScc)
                continue;
            const keyOf = (n, usedSecondRw) => `${n}:${usedSecondRw}`;
            const prev = new Map();
            const queue = [{ node: v, usedSecondRw: 0 }];
            prev.set(keyOf(v, 0), null);
            let head = 0;
            while (head < queue.length) {
                const cur = queue[head++];
                const curOut = adj.get(cur.node);
                if (!curOut)
                    continue;
                for (const [nxt, nxtInfo] of curOut.entries()) {
                    if (fullSccOf.get(nxt) !== uScc)
                        continue;
                    const nextRw = cur.usedSecondRw === 1 || isRwOnly(nxtInfo) ? 1 : 0;
                    if (nxt === u) {
                        if (nextRw === 1) {
                            // Reconstruct candidate cycle and verify it is simple (no repeated internal vertices)
                            const path = [u];
                            let trace = cur;
                            while (trace !== null) {
                                path.push(trace.node);
                                trace = prev.get(keyOf(trace.node, trace.usedSecondRw)) ?? null;
                            }
                            path.push(u);
                            path.reverse();
                            const seenInternal = new Set();
                            let simple = true;
                            for (let i = 1; i < path.length - 1; i++) {
                                const vertex = path[i];
                                if (vertex === u || seenInternal.has(vertex)) {
                                    simple = false;
                                    break;
                                }
                                seenInternal.add(vertex);
                            }
                            if (simple) {
                                const edges = buildCycleEdges(path, adj, (edgeInfo) => edgeInfo.kinds.has("ww") ? "ww" : edgeInfo.kinds.has("wr") ? "wr" : "rw");
                                return { cycle: path, edges };
                            }
                        }
                        continue;
                    }
                    const stateKey = keyOf(nxt, nextRw);
                    if (!prev.has(stateKey)) {
                        prev.set(stateKey, cur);
                        queue.push({ node: nxt, usedSecondRw: nextRw });
                    }
                }
            }
        }
    }
    return null;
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
export class ElleListAppendHistory {
    nextValueCounter = 1;
    nextTxnIdCounter = 1;
    txnsById = new Map();
    txnOrder = [];
    /**
     * Allocates a globally unique positive monotonic integer for use in `append` operations.
     */
    nextValue(_key) {
        const val = this.nextValueCounter;
        this.nextValueCounter += 1;
        return val;
    }
    /**
     * Allocates a unique positive monotonic transaction ID.
     */
    nextTxnId() {
        const id = this.nextTxnIdCounter;
        this.nextTxnIdCounter += 1;
        return id;
    }
    /**
     * Number of recorded transactions.
     */
    get size() {
        return this.txnOrder.length;
    }
    /**
     * Read-only view of all recorded transactions in insertion order.
     */
    getTransactions() {
        return this.txnOrder;
    }
    /**
     * Clears all recorded transactions and resets ID/value counters.
     */
    clear() {
        this.txnsById.clear();
        this.txnOrder.length = 0;
        this.nextValueCounter = 1;
        this.nextTxnIdCounter = 1;
    }
    /**
     * Records a transaction with explicit status and operations.
     */
    record(input) {
        let id;
        if (input.id !== undefined) {
            if (!Number.isInteger(input.id) || input.id <= 0) {
                throw new RangeError(`Elle transaction id must be a positive integer, got ${input.id}`);
            }
            if (this.txnsById.has(input.id)) {
                throw new RangeError(`Duplicate Elle transaction id: ${input.id}`);
            }
            id = input.id;
            if (id >= this.nextTxnIdCounter) {
                this.nextTxnIdCounter = id + 1;
            }
        }
        else {
            id = this.nextTxnId();
        }
        const txn = {
            id,
            status: input.status,
            ops: input.ops.map(cloneOp),
        };
        if (input.client !== undefined)
            txn.client = input.client;
        if (input.node !== undefined)
            txn.node = input.node;
        if (input.meta !== undefined)
            txn.meta = { ...input.meta };
        this.txnsById.set(id, txn);
        this.txnOrder.push(txn);
        return txn;
    }
    /**
     * Convenience wrapper to record a committed (`"ok"`) transaction.
     */
    recordOk(ops, meta) {
        return this.record({ ...meta, status: "ok", ops });
    }
    /**
     * Convenience wrapper to record a definitely aborted (`"aborted"`) transaction.
     */
    recordAborted(ops, meta) {
        return this.record({ ...meta, status: "aborted", ops });
    }
    /**
     * Convenience wrapper to record an indeterminate (`"indeterminate"`) transaction
     * (e.g. commit timed out or connection dropped).
     */
    recordIndeterminate(ops, meta) {
        return this.record({ ...meta, status: "indeterminate", ops });
    }
    /**
     * Analyzes the recorded history (and optional `finalState` snapshot) and returns a detailed report.
     */
    check(finalState, options) {
        const { isolation, checks } = resolveChecks(options);
        const normalizedFinal = normalizeFinalState(finalState);
        const byKind = {
            g0: [],
            g1a: [],
            g1b: [],
            p2: [],
            p4: [],
            g1c: [],
            g_single: [],
            g2_item: [],
            durability: [],
        };
        const anomalies = [];
        const addAnomaly = (violation) => {
            byKind[violation.kind].push(violation);
            anomalies.push(violation);
        };
        // 1. Index writers per (key, value) and per-txn append sequences per key
        const writersByKey = new Map();
        const txnKeyAppends = new Map();
        let okTxns = 0;
        let abortedTxns = 0;
        let indeterminateTxns = 0;
        for (const tx of this.txnOrder) {
            if (tx.status === "ok")
                okTxns += 1;
            else if (tx.status === "aborted")
                abortedTxns += 1;
            else
                indeterminateTxns += 1;
            const perKey = new Map();
            for (let opIdx = 0; opIdx < tx.ops.length; opIdx++) {
                const op = tx.ops[opIdx];
                if (op.type !== "append")
                    continue;
                let seq = perKey.get(op.key);
                if (!seq) {
                    seq = [];
                    perKey.set(op.key, seq);
                }
                const appendIndexOnKey = seq.length;
                seq.push(op.value);
                let keyWriters = writersByKey.get(op.key);
                if (!keyWriters) {
                    keyWriters = new Map();
                    writersByKey.set(op.key, keyWriters);
                }
                keyWriters.set(op.value, {
                    txId: tx.id,
                    key: op.key,
                    opIndex: opIdx,
                    appendIndexOnKey,
                });
            }
            if (perKey.size > 0) {
                txnKeyAppends.set(tx.id, perKey);
            }
        }
        // 2. Fixed-point determination of effective (committed + visibly-committed indeterminate) txns
        const effectiveTxnIds = new Set();
        const pendingToScan = [];
        for (const tx of this.txnOrder) {
            if (tx.status === "ok") {
                effectiveTxnIds.add(tx.id);
                pendingToScan.push(tx.id);
            }
        }
        const promoteVisibleIndeterminates = (key, list) => {
            const keyWriters = writersByKey.get(key);
            if (!keyWriters)
                return;
            for (const v of list) {
                const writer = keyWriters.get(v);
                if (!writer)
                    continue;
                const wTx = this.txnsById.get(writer.txId);
                if (wTx && wTx.status === "indeterminate" && !effectiveTxnIds.has(wTx.id)) {
                    effectiveTxnIds.add(wTx.id);
                    pendingToScan.push(wTx.id);
                }
            }
        };
        if (normalizedFinal) {
            for (const [key, list] of normalizedFinal.entries()) {
                promoteVisibleIndeterminates(key, list);
            }
        }
        let scanIdx = 0;
        while (scanIdx < pendingToScan.length) {
            const txId = pendingToScan[scanIdx++];
            const tx = this.txnsById.get(txId);
            if (!tx)
                continue;
            for (const op of tx.ops) {
                if (op.type === "r" && op.value !== null) {
                    promoteVisibleIndeterminates(op.key, op.value);
                }
            }
        }
        const effectiveTxns = [];
        let effectiveIndeterminateTxns = 0;
        for (const tx of this.txnOrder) {
            if (effectiveTxnIds.has(tx.id)) {
                effectiveTxns.push(tx);
                if (tx.status === "indeterminate") {
                    effectiveIndeterminateTxns += 1;
                }
            }
        }
        // 3. Collect all observed lists per key & check P2 (Non-Repeatable Read)
        const listsByKey = new Map();
        const pushList = (key, txId, list) => {
            let arr = listsByKey.get(key);
            if (!arr) {
                arr = [];
                listsByKey.set(key, arr);
            }
            arr.push({ txId, list });
        };
        const seenP2 = new Set();
        for (const tx of effectiveTxns) {
            const prevReadNoWrite = new Map();
            for (const op of tx.ops) {
                if (op.type === "r") {
                    const val = op.value ?? [];
                    pushList(op.key, tx.id, val);
                    const prev = prevReadNoWrite.get(op.key);
                    if (prev !== undefined && !arraysEqual(prev, val)) {
                        const p2Key = `${tx.id}:${op.key}`;
                        if (!seenP2.has(p2Key)) {
                            seenP2.add(p2Key);
                            addAnomaly({
                                kind: "p2",
                                key: op.key,
                                txns: [tx.id],
                                message: `P2 non-repeatable read in T${tx.id} on key "${op.key}"`,
                                detail: {
                                    firstRead: prev,
                                    secondRead: val,
                                },
                            });
                        }
                    }
                    prevReadNoWrite.set(op.key, val);
                }
                else {
                    // Own append invalidates non-repeatable-read comparison for this key
                    prevReadNoWrite.delete(op.key);
                }
            }
        }
        if (normalizedFinal) {
            for (const [key, list] of normalizedFinal.entries()) {
                pushList(key, null, list);
            }
        }
        // 4. Per-key checks: G0 (duplicates & divergent prefixes), G1a (aborted reads), G1b (intermediate reads)
        const versionOrderByKey = new Map();
        const seenG1a = new Set();
        const seenG1b = new Set();
        const seenG0Dup = new Set();
        const sortedKeys = [...listsByKey.keys()].sort();
        for (const key of sortedKeys) {
            const obs = listsByKey.get(key);
            const keyWriters = writersByKey.get(key);
            for (const { txId, list } of obs) {
                const seenInList = new Set();
                for (const v of list) {
                    // G0 duplicate element in observed list
                    if (seenInList.has(v)) {
                        const dupKey = `${key}:${v}:${txId ?? "final"}`;
                        if (!seenG0Dup.has(dupKey)) {
                            seenG0Dup.add(dupKey);
                            addAnomaly({
                                kind: "g0",
                                key,
                                txns: txId !== null ? [txId] : undefined,
                                message: `G0 duplicate value ${v} observed on key "${key}"`,
                                detail: {
                                    subtype: "duplicate_element",
                                    value: v,
                                    readerTxn: txId ?? "finalState",
                                },
                            });
                        }
                    }
                    seenInList.add(v);
                    const writer = keyWriters?.get(v);
                    if (!writer)
                        continue;
                    const wTx = this.txnsById.get(writer.txId);
                    if (!wTx)
                        continue;
                    // G1a: Aborted Read (ONLY definitely aborted txns, never indeterminate)
                    if (wTx.status === "aborted") {
                        const g1aKey = `${key}:${v}:${wTx.id}:${txId ?? "final"}`;
                        if (!seenG1a.has(g1aKey)) {
                            seenG1a.add(g1aKey);
                            addAnomaly({
                                kind: "g1a",
                                key,
                                txns: txId !== null ? [wTx.id, txId] : [wTx.id],
                                message: `G1a aborted read on key "${key}": value ${v} from aborted T${wTx.id}`,
                                detail: {
                                    value: v,
                                    writerTxn: wTx.id,
                                    readerTxn: txId ?? "finalState",
                                },
                            });
                        }
                        continue;
                    }
                    // G1b: Intermediate Read (value written by another non-aborted txn that later appended again to this key)
                    if (txId !== wTx.id) {
                        const wSeq = txnKeyAppends.get(wTx.id)?.get(key);
                        if (wSeq && writer.appendIndexOnKey < wSeq.length - 1) {
                            // Check if any later append by wTx to `key` is missing from `list`
                            const listSet = new Set(list);
                            let missingLater;
                            for (let j = writer.appendIndexOnKey + 1; j < wSeq.length; j++) {
                                if (!listSet.has(wSeq[j])) {
                                    missingLater = wSeq[j];
                                    break;
                                }
                            }
                            if (missingLater !== undefined) {
                                const g1bKey = `${key}:${wTx.id}:${txId ?? "final"}:${v}`;
                                if (!seenG1b.has(g1bKey)) {
                                    seenG1b.add(g1bKey);
                                    addAnomaly({
                                        kind: "g1b",
                                        key,
                                        txns: txId !== null ? [wTx.id, txId] : [wTx.id],
                                        message: `G1b intermediate read on key "${key}": observed ${v} from T${wTx.id} without later append ${missingLater}`,
                                        detail: {
                                            observedValue: v,
                                            missingLaterValue: missingLater,
                                            writerTxn: wTx.id,
                                            readerTxn: txId ?? "finalState",
                                        },
                                    });
                                }
                            }
                        }
                    }
                }
            }
            // Prefix compatibility across all observed lists for this key
            const sortedObs = [...obs].sort((a, b) => a.list.length - b.list.length);
            let longest = [];
            let prefixOk = true;
            for (const item of sortedObs) {
                if (!isPrefix(longest, item.list)) {
                    prefixOk = false;
                    addAnomaly({
                        kind: "g0",
                        key,
                        txns: item.txId !== null ? [item.txId] : undefined,
                        message: `G0 divergent list histories on key "${key}"`,
                        detail: {
                            subtype: "divergent_prefix",
                            listA: longest,
                            listB: item.list,
                            readerTxn: item.txId ?? "finalState",
                        },
                    });
                    break;
                }
                longest = item.list;
            }
            if (prefixOk) {
                versionOrderByKey.set(key, longest);
            }
        }
        // 5. Intra-txn write order consistency on version chains (catches intra-txn reordering as G0)
        for (const [key, versionOrder] of versionOrderByKey.entries()) {
            const posByVal = new Map();
            for (let i = 0; i < versionOrder.length; i++) {
                posByVal.set(versionOrder[i], i);
            }
            for (const tx of effectiveTxns) {
                const seq = txnKeyAppends.get(tx.id)?.get(key);
                if (!seq || seq.length < 2)
                    continue;
                let lastPos = -1;
                for (const v of seq) {
                    const pos = posByVal.get(v);
                    if (pos === undefined)
                        continue;
                    if (pos < lastPos) {
                        addAnomaly({
                            kind: "g0",
                            key,
                            txns: [tx.id],
                            message: `G0 intra-transaction append reordering in T${tx.id} on key "${key}"`,
                            detail: {
                                subtype: "intra_txn_reorder",
                                expectedOrder: seq,
                                observedOrder: versionOrder,
                            },
                        });
                        break;
                    }
                    lastPos = pos;
                }
            }
        }
        // 6. Durability check against finalState (for definitely committed "ok" txns only)
        if (normalizedFinal) {
            const finalValueSets = new Map();
            for (const [key, list] of normalizedFinal.entries()) {
                finalValueSets.set(key, new Set(list));
            }
            for (const tx of this.txnOrder) {
                if (tx.status !== "ok")
                    continue;
                for (const op of tx.ops) {
                    if (op.type !== "append")
                        continue;
                    const set = finalValueSets.get(op.key);
                    if (!set || !set.has(op.value)) {
                        addAnomaly({
                            kind: "durability",
                            key: op.key,
                            txns: [tx.id],
                            message: `Durability violation on key "${op.key}": committed append ${op.value} from T${tx.id} missing from finalState`,
                            detail: {
                                missingValue: op.value,
                                txn: tx.id,
                                finalList: normalizedFinal.get(op.key) ?? null,
                            },
                        });
                    }
                }
            }
        }
        // 7. Build directed dependency graph (ww, wr, rw) and check P4 Lost Update
        const adj = new Map();
        const edgeList = [];
        const seenEdges = new Set();
        let wwEdges = 0;
        let wrEdges = 0;
        let rwEdges = 0;
        const addEdge = (from, to, kind, key) => {
            if (from === to)
                return;
            const edgeKey = `${from}->${to}:${kind}`;
            if (seenEdges.has(edgeKey))
                return;
            seenEdges.add(edgeKey);
            if (kind === "ww")
                wwEdges += 1;
            else if (kind === "wr")
                wrEdges += 1;
            else
                rwEdges += 1;
            edgeList.push({ from, to, kind, key });
            let neighbors = adj.get(from);
            if (!neighbors) {
                neighbors = new Map();
                adj.set(from, neighbors);
            }
            let info = neighbors.get(to);
            if (!info) {
                info = { kinds: new Set(), keyByKind: new Map() };
                neighbors.set(to, info);
            }
            info.kinds.add(kind);
            if (!info.keyByKind.has(kind)) {
                info.keyByKind.set(kind, key);
            }
        };
        // 7a. ww edges from version order per key
        for (const [key, versionOrder] of versionOrderByKey.entries()) {
            const keyWriters = writersByKey.get(key);
            if (!keyWriters)
                continue;
            let prevWriter;
            for (const v of versionOrder) {
                const writer = keyWriters.get(v)?.txId;
                if (writer === undefined)
                    continue;
                const wTx = this.txnsById.get(writer);
                if (!wTx || wTx.status === "aborted")
                    continue;
                if (prevWriter !== undefined && prevWriter !== writer) {
                    addEdge(prevWriter, writer, "ww", key);
                }
                prevWriter = writer;
            }
        }
        // 7b. wr, rw edges and P4 Lost Update checks
        const seenP4Pairs = new Set();
        // Track read-before-append prefixes per key: key -> prefixSignature -> first txn id
        const readBeforeAppendByKey = new Map();
        for (const tx of effectiveTxns) {
            // Precompute last append op index per key in this txn so we know which reads precede an append
            const lastAppendOpIndex = new Map();
            for (let i = 0; i < tx.ops.length; i++) {
                const op = tx.ops[i];
                if (op.type === "append") {
                    lastAppendOpIndex.set(op.key, i);
                }
            }
            for (let opIdx = 0; opIdx < tx.ops.length; opIdx++) {
                const op = tx.ops[opIdx];
                if (op.type !== "r")
                    continue;
                const readList = op.value ?? [];
                const keyWriters = writersByKey.get(op.key);
                const versionOrder = versionOrderByKey.get(op.key);
                // wr edge: last element in readList written by another non-aborted txn
                if (keyWriters) {
                    for (let i = readList.length - 1; i >= 0; i--) {
                        const writer = keyWriters.get(readList[i])?.txId;
                        if (writer === undefined || writer === tx.id)
                            continue;
                        const wTx = this.txnsById.get(writer);
                        if (!wTx || wTx.status === "aborted")
                            continue;
                        addEdge(writer, tx.id, "wr", op.key);
                        break;
                    }
                }
                // rw edge: next element in versionOrder after readList written by another non-aborted txn
                let missedWriterOnThisRead;
                if (versionOrder &&
                    keyWriters &&
                    readList.length < versionOrder.length &&
                    isPrefix(readList, versionOrder)) {
                    for (let idx = readList.length; idx < versionOrder.length; idx++) {
                        const nextVal = versionOrder[idx];
                        const nextWriter = keyWriters.get(nextVal)?.txId;
                        if (nextWriter === undefined)
                            continue;
                        if (nextWriter === tx.id) {
                            // The immediate next write is this txn's own write: no direct rw anti-dependency.
                            break;
                        }
                        const nwTx = this.txnsById.get(nextWriter);
                        if (!nwTx || nwTx.status === "aborted")
                            continue;
                        addEdge(tx.id, nextWriter, "rw", op.key);
                        missedWriterOnThisRead = nextWriter;
                        break;
                    }
                }
                // P4 Lost Update checks (only for reads preceding an append by `tx` to the same key)
                const lastAppendIdx = lastAppendOpIndex.get(op.key);
                if (lastAppendIdx !== undefined && opIdx < lastAppendIdx) {
                    // Check 1: Direct overwritten/stale read-modify-append against versionOrder
                    if (missedWriterOnThisRead !== undefined && versionOrder) {
                        for (let j = opIdx + 1; j < tx.ops.length; j++) {
                            const ao = tx.ops[j];
                            if (ao.type !== "append" || ao.key !== op.key)
                                continue;
                            const myIdx = versionOrder.indexOf(ao.value);
                            if (myIdx > readList.length) {
                                const pairKey = `${op.key}:${Math.min(tx.id, missedWriterOnThisRead)}:${Math.max(tx.id, missedWriterOnThisRead)}`;
                                if (!seenP4Pairs.has(pairKey)) {
                                    seenP4Pairs.add(pairKey);
                                    addAnomaly({
                                        kind: "p4",
                                        key: op.key,
                                        txns: [missedWriterOnThisRead, tx.id],
                                        message: `P4 lost update on key "${op.key}": T${tx.id} read prefix of length ${readList.length}, missed T${missedWriterOnThisRead}, and appended ${ao.value}`,
                                        detail: {
                                            readerTxn: tx.id,
                                            missedTxn: missedWriterOnThisRead,
                                            readPrefix: readList,
                                            appendedValue: ao.value,
                                            appendedIndex: myIdx,
                                        },
                                    });
                                }
                                break;
                            }
                        }
                    }
                    // Check 2: Two distinct committed txns performing read-before-append on the exact same prefix
                    // (sound even when finalState is not provided!)
                    const prefixSig = readList.join(",");
                    let keyPrefixMap = readBeforeAppendByKey.get(op.key);
                    if (!keyPrefixMap) {
                        keyPrefixMap = new Map();
                        readBeforeAppendByKey.set(op.key, keyPrefixMap);
                    }
                    const earlier = keyPrefixMap.get(prefixSig);
                    if (earlier === undefined) {
                        keyPrefixMap.set(prefixSig, { txId: tx.id, prefix: readList });
                    }
                    else if (earlier.txId !== tx.id) {
                        const pairKey = `${op.key}:${Math.min(earlier.txId, tx.id)}:${Math.max(earlier.txId, tx.id)}`;
                        if (!seenP4Pairs.has(pairKey)) {
                            seenP4Pairs.add(pairKey);
                            addAnomaly({
                                kind: "p4",
                                key: op.key,
                                txns: [earlier.txId, tx.id],
                                message: `P4 lost update on key "${op.key}": T${earlier.txId} and T${tx.id} both read identical prefix [${readList.join(", ")}] before appending`,
                                detail: {
                                    txns: [earlier.txId, tx.id],
                                    readPrefix: readList,
                                },
                            });
                        }
                    }
                }
            }
        }
        // 8. Graph cycle detection: G0 (ww), G1c (ww ∪ wr with wr), G-single (1 rw), G2-item (>= 2 rw)
        const graphNodes = effectiveTxns.map((tx) => tx.id);
        // 8a. G0: cycle in ww only
        const g0Cycle = findSimpleCycleDfs(graphNodes, adj, (info) => info.kinds.has("ww"));
        if (g0Cycle) {
            const g0Edges = buildCycleEdges(g0Cycle, adj, () => "ww");
            addAnomaly({
                kind: "g0",
                txns: g0Cycle.slice(0, -1),
                cycle: g0Cycle,
                cycleEdges: g0Edges,
                message: formatCycleMessage("G0 dirty write (ww cycle)", g0Edges),
                detail: {
                    subtype: "ww_cycle",
                    edges: g0Edges,
                },
            });
        }
        // 8b. G1c: cycle in ww ∪ wr containing at least one wr edge
        const g1cFound = findG1cCycle(graphNodes, adj);
        if (g1cFound) {
            addAnomaly({
                kind: "g1c",
                txns: g1cFound.cycle.slice(0, -1),
                cycle: g1cFound.cycle,
                cycleEdges: g1cFound.edges,
                message: formatCycleMessage("G1c circular information flow", g1cFound.edges),
                detail: {
                    edges: g1cFound.edges,
                },
            });
        }
        // Precompute full-graph SCCs once for G-single and G2-item
        const { sccOf: fullSccOf, sccs: fullSccs } = computeSccs(graphNodes, adj, () => true);
        const nonTrivialFullSccs = new Set();
        for (let i = 0; i < fullSccs.length; i++) {
            if (fullSccs[i].length >= 2)
                nonTrivialFullSccs.add(i);
        }
        // 8c. G-single (SI violation): cycle with 1 rw-only edge + >= 1 ww/wr edges
        const gSingleFound = findGSingleCycle(graphNodes, adj, fullSccOf, nonTrivialFullSccs);
        if (gSingleFound) {
            addAnomaly({
                kind: "g_single",
                txns: gSingleFound.cycle.slice(0, -1),
                cycle: gSingleFound.cycle,
                cycleEdges: gSingleFound.edges,
                message: formatCycleMessage("G-single (SI anomaly)", gSingleFound.edges),
                detail: {
                    edges: gSingleFound.edges,
                },
            });
        }
        // 8d. G2-item (Write Skew): cycle with >= 2 rw-only edges
        const hasStrongerCycle = g0Cycle !== null || g1cFound !== null || gSingleFound !== null;
        const g2Found = findG2ItemCycle(graphNodes, adj, fullSccOf, nonTrivialFullSccs, hasStrongerCycle);
        if (g2Found) {
            addAnomaly({
                kind: "g2_item",
                txns: g2Found.cycle.slice(0, -1),
                cycle: g2Found.cycle,
                cycleEdges: g2Found.edges,
                message: formatCycleMessage("G2-item write skew", g2Found.edges),
                detail: {
                    edges: g2Found.edges,
                },
            });
        }
        // 9. Filter violations according to target isolation level & check overrides
        const violations = anomalies.filter((v) => isViolationEnabled(v.kind, checks));
        return {
            ok: violations.length === 0,
            isolation,
            violations,
            anomalies,
            byKind,
            edges: edgeList,
            stats: {
                totalTxns: this.txnOrder.length,
                okTxns,
                abortedTxns,
                indeterminateTxns,
                effectiveIndeterminateTxns,
                keysObserved: listsByKey.size,
                wwEdges,
                wrEdges,
                rwEdges,
            },
        };
    }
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
    assertWithSdk(sdk, finalState, options) {
        const prefix = options?.prefix ?? "elle";
        const { checks } = resolveChecks(options);
        const report = this.check(finalState, options);
        if (checks.g0) {
            sdk.always(`${prefix}_no_g0`, report.byKind.g0.length === 0, formatViolationDetail(report.byKind.g0));
        }
        if (checks.g1a) {
            sdk.always(`${prefix}_no_g1a`, report.byKind.g1a.length === 0, formatViolationDetail(report.byKind.g1a));
        }
        if (checks.g1b) {
            sdk.always(`${prefix}_no_g1b`, report.byKind.g1b.length === 0, formatViolationDetail(report.byKind.g1b));
        }
        if (checks.p2) {
            sdk.always(`${prefix}_no_p2`, report.byKind.p2.length === 0, formatViolationDetail(report.byKind.p2));
        }
        if (checks.p4) {
            sdk.always(`${prefix}_no_p4_lost_update`, report.byKind.p4.length === 0, formatViolationDetail(report.byKind.p4));
        }
        if (checks.g1c) {
            sdk.always(`${prefix}_no_g1c`, report.byKind.g1c.length === 0, formatViolationDetail(report.byKind.g1c));
        }
        if (checks.gSingle) {
            sdk.always(`${prefix}_no_si_cycle`, report.byKind.g_single.length === 0, formatViolationDetail(report.byKind.g_single));
        }
        if (checks.g2Item) {
            sdk.always(`${prefix}_no_g2_write_skew`, report.byKind.g2_item.length === 0, formatViolationDetail(report.byKind.g2_item));
        }
        else if (report.byKind.g2_item.length > 0) {
            sdk.reachable(`${prefix}_g2_write_skew`);
        }
        if (finalState !== undefined && checks.durability) {
            sdk.always(`${prefix}_durability`, report.byKind.durability.length === 0, formatViolationDetail(report.byKind.durability));
        }
        return report;
    }
}
/**
 * Creates a new Elle `list-append` transactional history recorder and verifier.
 */
export function createElleListAppendHistory() {
    return new ElleListAppendHistory();
}
