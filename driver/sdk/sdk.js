import * as childProcess from "node:child_process";
import { formatDetailSuffix, formatSignatureSuffix, sanitizeToken, toWireI64 } from "./detail.js";
import { createChoiceGenerators } from "./sdk_choices.js";
import { prepareWorkloadForSdk, resolveWorkloadEngine, runWorkloadForSdk, } from "./sdk_workload.js";
import { createTransport, readFeatureOverrides } from "./transport.js";
export function createSdk(options = {}) {
    const transport = createTransport(options);
    const { swarmProfile: rawSwarmProfile, swarmFeaturesMask, ...publicChoices } = createChoiceGenerators(transport.randomU32);
    const seenReachable = new Set();
    const seenExplore = new Set();
    const seenCov = new Set();
    const seenAlwaysOk = new Set();
    const seenSometimes = new Set();
    const seenAlwaysSomeBits = new Set();
    const seenSometimesAllBits = new Set();
    const localMaxima = new Map();
    const localMinima = new Map();
    const localLteMargin = new Map();
    const localGteMargin = new Map();
    const localSometimesGteMargin = new Map();
    const localSometimesLteMargin = new Map();
    const buggifySwarmEnabled = new Map();
    function setupComplete() {
        const covClear = globalThis.__savescumCovClear;
        if (typeof covClear === "function") {
            covClear();
        }
        if (!transport.isActive()) {
            return;
        }
        transport.emitLine("sdk setup_complete", true);
    }
    function always(id, ok, detail, options) {
        if (!transport.isActive()) {
            return;
        }
        const cleanId = sanitizeToken(id);
        if (!ok) {
            transport.emitLine(`sdk always id=${cleanId} ok=false${formatSignatureSuffix(options)}${formatDetailSuffix(detail)}`, true);
            return;
        }
        if (!seenAlwaysOk.has(cleanId)) {
            seenAlwaysOk.add(cleanId);
            transport.emitLine(`sdk always id=${cleanId} ok=true`);
        }
    }
    function emitBoundAssertion(kind, id, left, right, margins, detail, options) {
        if (!transport.isActive()) {
            return;
        }
        const cleanId = sanitizeToken(id);
        const sigSuffix = formatSignatureSuffix(options);
        if (!Number.isFinite(left) || !Number.isFinite(right)) {
            const nonFiniteDetail = detail === undefined ? `non_finite_left_${left}_right_${right}` : detail;
            transport.emitLine(`sdk always id=${cleanId} ok=false${sigSuffix}${formatDetailSuffix(nonFiniteDetail)}`, true);
            return;
        }
        const rawLhs = Math.trunc(left);
        const rawRhs = Math.trunc(right);
        const violated = kind === "always_lte" ? rawLhs > rawRhs : rawLhs < rawRhs;
        const lhs = toWireI64(rawLhs);
        const rhs = toWireI64(rawRhs);
        if (violated) {
            const wireViolated = kind === "always_lte" ? lhs > rhs : lhs < rhs;
            if (wireViolated) {
                transport.emitLine(`sdk ${kind} id=${cleanId} left=${lhs} right=${rhs}${sigSuffix}${formatDetailSuffix(detail)}`, true);
            }
            else {
                const overflowDetail = detail === undefined ? `i64_overflow_left_${rawLhs}_right_${rawRhs}` : detail;
                transport.emitLine(`sdk always id=${cleanId} ok=false${sigSuffix}${formatDetailSuffix(overflowDetail)}`, true);
            }
            return;
        }
        const margin = kind === "always_lte" ? lhs - rhs : rhs - lhs;
        const prev = margins.get(cleanId);
        if (prev === undefined || margin > prev) {
            margins.set(cleanId, margin);
            transport.emitLine(`sdk ${kind} id=${cleanId} left=${lhs} right=${rhs}`);
        }
    }
    function alwaysLte(id, left, right, detail, options) {
        emitBoundAssertion("always_lte", id, left, right, localLteMargin, detail, options);
    }
    function alwaysGte(id, left, right, detail, options) {
        emitBoundAssertion("always_gte", id, left, right, localGteMargin, detail, options);
    }
    const MAX_CONDITION_BITS = 256;
    function encodeConditionBits(conditions, overflowMode) {
        const keys = Object.keys(conditions).sort();
        let bits = "";
        let trueCount = 0;
        const directLimit = keys.length > MAX_CONDITION_BITS ? MAX_CONDITION_BITS - 1 : keys.length;
        for (let i = 0; i < directLimit; i += 1) {
            if (conditions[keys[i]]) {
                bits += "1";
                trueCount += 1;
            }
            else {
                bits += "0";
            }
        }
        if (keys.length > MAX_CONDITION_BITS) {
            let overflowTrue = 0;
            const overflowCount = keys.length - directLimit;
            for (let i = directLimit; i < keys.length; i += 1) {
                if (conditions[keys[i]]) {
                    overflowTrue += 1;
                }
            }
            trueCount += overflowTrue;
            const foldedBit = overflowMode === "some" ? overflowTrue > 0 : overflowTrue === overflowCount;
            bits += foldedBit ? "1" : "0";
        }
        return { bits, trueCount, total: keys.length };
    }
    function alwaysSome(id, conditions, detail, options) {
        if (!transport.isActive()) {
            return;
        }
        const cleanId = sanitizeToken(id);
        const { bits, trueCount } = encodeConditionBits(conditions, "some");
        const ok = trueCount > 0;
        if (!ok) {
            const failureDetail = detail !== undefined ? detail : { ...conditions };
            transport.emitLine(`sdk always_some id=${cleanId} ok=false bits=${bits}${formatSignatureSuffix(options)}${formatDetailSuffix(failureDetail)}`, true);
            return;
        }
        const frontierKey = `${cleanId}:${bits}`;
        if (!seenAlwaysSomeBits.has(frontierKey)) {
            seenAlwaysSomeBits.add(frontierKey);
            transport.emitLine(`sdk always_some id=${cleanId} ok=true bits=${bits}`);
        }
    }
    function sometimes(id, ok) {
        if (!transport.isActive()) {
            return;
        }
        const cleanId = sanitizeToken(id);
        const key = `${cleanId}:${ok ? "1" : "0"}`;
        if (!seenSometimes.has(key)) {
            seenSometimes.add(key);
            transport.emitLine(`sdk sometimes id=${cleanId} ok=${ok ? "true" : "false"}`);
        }
    }
    function sometimesAll(id, conditions) {
        if (!transport.isActive()) {
            return;
        }
        const cleanId = sanitizeToken(id);
        const { bits, trueCount, total } = encodeConditionBits(conditions, "all");
        const ok = total > 0 && trueCount === total;
        const frontierKey = `${cleanId}:${bits}`;
        if (!seenSometimesAllBits.has(frontierKey)) {
            seenSometimesAllBits.add(frontierKey);
            transport.emitLine(`sdk sometimes_all id=${cleanId} ok=${ok ? "true" : "false"} bits=${bits}`);
        }
    }
    function emitSometimesBound(kind, id, left, right, margins) {
        if (!transport.isActive() || !Number.isFinite(left) || !Number.isFinite(right)) {
            return;
        }
        const cleanId = sanitizeToken(id);
        const rawLhs = Math.trunc(left);
        const rawRhs = Math.trunc(right);
        const rawSatisfied = kind === "sometimes_gte" ? rawLhs >= rawRhs : rawLhs <= rawRhs;
        const lhs = toWireI64(rawLhs);
        const rhs = toWireI64(rawRhs);
        const wireSatisfied = kind === "sometimes_gte" ? lhs >= rhs : lhs <= rhs;
        if (rawSatisfied !== wireSatisfied) {
            sometimes(id, rawSatisfied);
            return;
        }
        const margin = kind === "sometimes_gte" ? lhs - rhs : rhs - lhs;
        const prev = margins.get(cleanId);
        if (prev === undefined || margin > prev) {
            margins.set(cleanId, margin);
            transport.emitLine(`sdk ${kind} id=${cleanId} left=${lhs} right=${rhs}`);
        }
    }
    function sometimesGte(id, left, right) {
        emitSometimesBound("sometimes_gte", id, left, right, localSometimesGteMargin);
    }
    function sometimesLte(id, left, right) {
        emitSometimesBound("sometimes_lte", id, left, right, localSometimesLteMargin);
    }
    function reachable(id) {
        if (!transport.isActive()) {
            return;
        }
        const cleanId = sanitizeToken(id);
        if (!seenReachable.has(cleanId)) {
            seenReachable.add(cleanId);
            transport.emitLine(`sdk reachable id=${cleanId}`);
        }
    }
    function explore(id, key) {
        if (!transport.isActive()) {
            return;
        }
        const cleanId = sanitizeToken(id);
        const cleanKey = sanitizeToken(key);
        const composite = `${cleanId}=${cleanKey}`;
        if (!seenExplore.has(composite)) {
            seenExplore.add(composite);
            transport.emitLine(`sdk explore id=${cleanId} key=${cleanKey}`);
        }
    }
    function maximize(id, value) {
        if (!transport.isActive() || !Number.isFinite(value)) {
            return;
        }
        const cleanId = sanitizeToken(id);
        const intVal = toWireI64(value);
        const prev = localMaxima.get(cleanId);
        if (prev === undefined || intVal > prev) {
            localMaxima.set(cleanId, intVal);
            transport.emitLine(`sdk maximize id=${cleanId} value=${intVal}`);
        }
    }
    function minimize(id, value) {
        if (!transport.isActive() || !Number.isFinite(value)) {
            return;
        }
        const cleanId = sanitizeToken(id);
        const intVal = toWireI64(value);
        const prev = localMinima.get(cleanId);
        if (prev === undefined || intVal < prev) {
            localMinima.set(cleanId, intVal);
            transport.emitLine(`sdk minimize id=${cleanId} value=${intVal}`);
        }
    }
    function cov(edge) {
        if (!transport.isActive()) {
            return;
        }
        const cleanEdge = sanitizeToken(edge);
        if (!seenCov.has(cleanEdge)) {
            seenCov.add(cleanEdge);
            transport.emitLine(`sdk cov edge=${cleanEdge}`);
        }
    }
    function op(name, detail) {
        if (!transport.isActive()) {
            return;
        }
        const cleanName = sanitizeToken(name);
        transport.emitLine(`sdk op name=${cleanName}${formatDetailSuffix(detail)}`);
    }
    function kvInvoke(client, id, opKind, key, value, expected) {
        const payload = { client, id, op: opKind, key };
        if (value !== undefined) {
            payload.value = value;
        }
        if (expected !== undefined) {
            payload.expected = expected;
        }
        op("kv_invoke", payload);
    }
    function kvComplete(client, id, outcome, result) {
        if (outcome === "fail") {
            op("kv_fail", { client, id });
            return;
        }
        if (outcome === "timeout" || outcome === "info") {
            op("kv_info", { client, id });
            return;
        }
        const payload = { client, id };
        if (outcome === "not_found") {
            payload.found = false;
            payload.existed = false;
        }
        else if (outcome === "deleted") {
            payload.existed = true;
        }
        else if (outcome === "false") {
            payload.swapped = false;
        }
        if (result) {
            if (result.value !== undefined)
                payload.value = result.value;
            if (result.found !== undefined)
                payload.found = result.found;
            if (result.existed !== undefined)
                payload.existed = result.existed;
            if (result.swapped !== undefined)
                payload.swapped = result.swapped;
        }
        op("kv_ok", payload);
    }
    function kvOp(record) {
        const payload = {
            op: record.op,
            key: record.key,
        };
        if (record.client !== undefined)
            payload.client = record.client;
        if (record.id !== undefined)
            payload.id = record.id;
        if (record.value !== undefined)
            payload.value = record.value;
        if (record.expected !== undefined)
            payload.expected = record.expected;
        if (record.outcome !== undefined)
            payload.outcome = record.outcome;
        if (record.swapped !== undefined)
            payload.swapped = record.swapped;
        if (record.existed !== undefined)
            payload.existed = record.existed;
        if (record.invoke !== undefined)
            payload.invoke = record.invoke;
        if (record.complete !== undefined)
            payload.complete = record.complete;
        op("kv_op", payload);
    }
    function txRecord(txId, status, ops, timestamps) {
        const payload = {
            tx: txId,
            status,
            ops,
        };
        if (timestamps?.invoke !== undefined)
            payload.invoke = timestamps.invoke;
        if (timestamps?.complete !== undefined)
            payload.complete = timestamps.complete;
        op("tx", payload);
    }
    function hostConfig() {
        return transport.readHostConfig();
    }
    function parseStringList(raw) {
        if (!Array.isArray(raw)) {
            return [];
        }
        return raw.filter((item) => typeof item === "string");
    }
    function parseServiceFaultMap(raw) {
        if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
            return {};
        }
        const out = {};
        for (const [k, v] of Object.entries(raw)) {
            out[k] = parseStringList(v);
        }
        return out;
    }
    function buildFaultState(available, active, everInjectedMap, globalActive, globalEverInjected) {
        function hasKind(list, kind) {
            if (!list || list.length === 0) {
                return false;
            }
            return kind === undefined ? true : list.includes(kind);
        }
        return {
            available,
            active,
            everInjectedMap,
            globalActive,
            globalEverInjected,
            isActive(service, kind) {
                return hasKind(active[service], kind) || hasKind(globalActive, kind);
            },
            everInjected(service, kind) {
                return hasKind(everInjectedMap[service], kind) || hasKind(globalEverInjected, kind);
            },
            anyEverInjected(kind) {
                if (globalEverInjected.includes(kind)) {
                    return true;
                }
                return Object.values(everInjectedMap).some((list) => list.includes(kind));
            },
        };
    }
    async function faultState() {
        const raw = await transport.queryBridgeJson("/sdk/faults");
        if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
            return buildFaultState(false, {}, {}, [], []);
        }
        const obj = raw;
        return buildFaultState(true, parseServiceFaultMap(obj.active), parseServiceFaultMap(obj.ever_injected), parseStringList(obj.global_active), parseStringList(obj.global_ever_injected));
    }
    function buggify(id, probability = 0.25) {
        if (!transport.isActive()) {
            return false;
        }
        const p = Number.isFinite(probability) ? Math.min(1, Math.max(0, probability)) : 0.25;
        const safeId = sanitizeToken(id);
        let enabledBySwarm = buggifySwarmEnabled.get(safeId);
        if (enabledBySwarm === undefined) {
            const swarmDraw = transport.faultRandomU32();
            enabledBySwarm = swarmDraw % 100 < 50;
            buggifySwarmEnabled.set(safeId, enabledBySwarm);
            explore(enabledBySwarm ? "swarm_buggify_on" : "swarm_buggify_off", safeId);
        }
        // Consume FAULT_RANDOM unconditionally before override checks so snapshot minimization stays in phase.
        const roll = transport.faultRandomU32();
        const { disabled, enabled, suppressAll } = transport.readBuggifyOverrides();
        let siteOn;
        if (enabled.has(id) || enabled.has(safeId) || enabled.has("*")) {
            siteOn = true;
        }
        else if (disabled.has(id) || disabled.has(safeId) || disabled.has("*")) {
            return false;
        }
        else if (suppressAll) {
            return false;
        }
        else {
            siteOn = enabledBySwarm;
        }
        if (!siteOn) {
            return false;
        }
        const fired = p >= 1 || (p > 0 && roll / 0x1_0000_0000 < p);
        if (fired) {
            reachable(`buggify_${safeId}`);
            explore("buggify_fired", safeId);
        }
        return fired;
    }
    function reportSwarmFeatures(enabled, omitted, telemetryId = "workload_swarm") {
        const cleanEnabled = [...new Set(enabled.map(sanitizeToken))].sort();
        const cleanOmitted = [...new Set(omitted.map(sanitizeToken))].sort();
        const summaryKey = cleanEnabled.length > 0 ? cleanEnabled.join("+") : "none";
        explore(telemetryId, summaryKey);
        for (const feature of cleanEnabled) {
            explore("swarm_feature_on", feature);
        }
        for (const feature of cleanOmitted) {
            explore("swarm_feature_off", feature);
        }
    }
    function swarmProfile(featureCount, minActive = 1) {
        const mask = rawSwarmProfile(featureCount, minActive);
        if (mask.length > 0) {
            const enabled = [];
            const omitted = [];
            for (let i = 0; i < mask.length; i++) {
                const label = `f${i}`;
                if (mask[i]) {
                    enabled.push(label);
                }
                else {
                    omitted.push(label);
                }
            }
            reportSwarmFeatures(enabled, omitted);
        }
        return mask;
    }
    function swarmFeatures(features, options = {}) {
        const mask = swarmFeaturesMask(features, options);
        const { disabled, enabled: enabledOverride } = readFeatureOverrides(transport.readHostConfig());
        const result = {};
        const enabled = [];
        const omitted = [];
        for (let i = 0; i < features.length; i++) {
            const name = features[i];
            const cleanName = sanitizeToken(name);
            let active = mask[i] ?? false;
            if (enabledOverride.size > 0) {
                active = enabledOverride.has(name) || enabledOverride.has(cleanName);
            }
            if (disabled.has(name) || disabled.has(cleanName)) {
                active = false;
            }
            result[name] = active;
            if (active) {
                enabled.push(name);
            }
            else {
                omitted.push(name);
            }
        }
        if (features.length > 0) {
            reportSwarmFeatures(enabled, omitted, options.telemetryId ?? "workload_swarm");
        }
        return result;
    }
    function isScopedTransientError(err, options) {
        const obj = typeof err === "object" && err !== null ? err : null;
        const code = obj?.code;
        const rawMsg = (typeof obj?.details === "string" && obj.details) ||
            (typeof obj?.message === "string" && obj.message) ||
            String(err ?? "");
        const lowerMsg = rawMsg.toLowerCase();
        if (code !== undefined && options.baseCodes && options.baseCodes.includes(code)) {
            return true;
        }
        if (options.basePatterns && options.basePatterns.some((p) => lowerMsg.includes(p.toLowerCase()))) {
            return true;
        }
        if (options.scoped) {
            for (const rule of options.scoped) {
                if (!rule.when) {
                    continue;
                }
                if (code !== undefined && rule.codes && rule.codes.includes(code)) {
                    return true;
                }
                if (rule.patterns.some((p) => lowerMsg.includes(p.toLowerCase()))) {
                    return true;
                }
            }
        }
        return false;
    }
    function mergeFailureDetail(detail, extra) {
        if (typeof detail === "object" && detail !== null) {
            return { ...detail, ...extra };
        }
        if (typeof detail === "string" && detail.length > 0) {
            return { message: detail, ...extra };
        }
        return extra;
    }
    async function eventuallyWithin(id, timeoutMs, probe, options = {}) {
        const budgetMs = Math.max(0, Math.trunc(timeoutMs));
        const pollMs = Math.max(1, Math.trunc(options.pollIntervalMs ?? 25));
        const startedAt = performance.now();
        let attempts = 0;
        while (true) {
            attempts += 1;
            if (await probe()) {
                always(id, true);
                return true;
            }
            const elapsedMs = Math.max(0, Math.round(performance.now() - startedAt));
            if (elapsedMs >= budgetMs) {
                always(id, false, mergeFailureDetail(options.detail, { timeoutMs: budgetMs, elapsedMs, attempts }), options.signature !== undefined ? { signature: options.signature } : undefined);
                return false;
            }
            const remaining = budgetMs - elapsedMs;
            await new Promise((resolve) => setTimeout(resolve, Math.min(pollMs, remaining)));
        }
    }
    async function runFaultControl(flag, faultControlPath) {
        const resolvedPath = faultControlPath === undefined
            ? process.env.ANTITHESIS_FAULT_CONTROL?.trim() || null
            : faultControlPath;
        if (resolvedPath) {
            const ok = await new Promise((resolve) => {
                try {
                    childProcess.execFile(resolvedPath, [flag], { timeout: 5000 }, (err) => {
                        resolve(err === null);
                    });
                }
                catch {
                    resolve(false);
                }
            });
            if (ok) {
                return true;
            }
        }
        const bridgePath = flag === "--pause"
            ? "/faults/pause"
            : flag === "--unpause"
                ? "/faults/unpause"
                : "/faults/heal";
        return transport.postBridge(bridgePath);
    }
    async function wipeRestart(service, options = {}) {
        const trimmed = service.trim();
        if (trimmed.length === 0 ||
            trimmed.includes("/") ||
            trimmed.includes("..") ||
            /\s/.test(trimmed)) {
            return false;
        }
        const resolvedPath = options.faultControlPath === undefined
            ? process.env.ANTITHESIS_FAULT_CONTROL?.trim() || null
            : options.faultControlPath;
        if (resolvedPath) {
            const ok = await new Promise((resolve) => {
                try {
                    childProcess.execFile(resolvedPath, ["--wipe-restart", trimmed], { timeout: 10_000 }, (err) => {
                        resolve(err === null);
                    });
                }
                catch {
                    resolve(false);
                }
            });
            if (ok) {
                return true;
            }
        }
        return transport.postBridge(`/faults/wipe_restart/${encodeURIComponent(trimmed)}`);
    }
    async function afterHealInvariant(id, checkFn, options = {}) {
        const shouldHeal = options.heal ?? true;
        const settleMs = Math.max(0, Math.trunc(options.settleMs ?? 0));
        const timeoutMs = options.timeoutMs !== undefined ? Math.max(0, Math.trunc(options.timeoutMs)) : 0;
        await runFaultControl("--pause", options.faultControlPath);
        try {
            if (shouldHeal) {
                await runFaultControl("--heal", options.faultControlPath);
            }
            if (settleMs > 0) {
                await new Promise((resolve) => setTimeout(resolve, settleMs));
            }
            if (timeoutMs > 0) {
                const pollOptions = {
                    pollIntervalMs: options.pollIntervalMs,
                    detail: options.detail,
                    signature: options.signature,
                };
                return await eventuallyWithin(id, timeoutMs, async () => {
                    try {
                        const res = await checkFn();
                        pollOptions.detail = options.detail;
                        return res !== false;
                    }
                    catch (err) {
                        const errMsg = err instanceof Error ? err.message : String(err);
                        pollOptions.detail = mergeFailureDetail(options.detail, { error: errMsg });
                        return false;
                    }
                }, pollOptions);
            }
            try {
                const res = await checkFn();
                if (res !== false) {
                    always(id, true);
                    return true;
                }
                always(id, false, options.detail, options.signature !== undefined ? { signature: options.signature } : undefined);
                return false;
            }
            catch (err) {
                const errMsg = err instanceof Error ? err.message : String(err);
                always(id, false, mergeFailureDetail(options.detail, { error: errMsg }), options.signature !== undefined ? { signature: options.signature } : undefined);
                return false;
            }
        }
        finally {
            await transport.flush();
            await runFaultControl("--unpause", options.faultControlPath);
        }
    }
    const sdkBase = {
        isActive: transport.isActive,
        flush: transport.flush,
        close: transport.close,
        randomU32: transport.randomU32,
        ...publicChoices,
        eventuallyWithin,
        afterHealInvariant,
        isScopedTransientError,
        swarmProfile,
        swarmFeatures,
        reportSwarmFeatures,
        workloadEngine: (defaultEngine) => resolveWorkloadEngine(defaultEngine),
        buggify,
        setupComplete,
        always,
        alwaysLte,
        alwaysGte,
        alwaysSome,
        sometimes,
        sometimesAll,
        sometimesGte,
        sometimesLte,
        reachable,
        explore,
        maximize,
        minimize,
        cov,
        op,
        kvInvoke,
        kvComplete,
        kvOp,
        txRecord,
        hostConfig,
        faultState,
        wipeRestart,
    };
    const workloadSdk = {
        ...sdkBase,
        pauseFaults: () => runFaultControl("--pause"),
        unpauseFaults: () => runFaultControl("--unpause"),
    };
    const runWorkload = (opts) => runWorkloadForSdk(workloadSdk, opts);
    return {
        ...sdkBase,
        prepareWorkload: (opts) => prepareWorkloadForSdk(workloadSdk, opts),
        runWorkload,
    };
}
let cachedDefaultSdk = null;
let defaultSdkClosed = false;
function getDefaultSdk() {
    if (cachedDefaultSdk === null) {
        cachedDefaultSdk = createSdk();
        if (defaultSdkClosed) {
            cachedDefaultSdk.close();
        }
    }
    return cachedDefaultSdk;
}
export const isActive = () => defaultSdkClosed ? false : getDefaultSdk().isActive();
export const flush = () => cachedDefaultSdk === null ? Promise.resolve() : cachedDefaultSdk.flush();
export const close = () => {
    defaultSdkClosed = true;
    if (cachedDefaultSdk !== null) {
        cachedDefaultSdk.close();
    }
};
export const randomU32 = () => getDefaultSdk().randomU32();
export const randomInt = (maxExclusive) => getDefaultSdk().randomInt(maxExclusive);
export const randomChoice = (items) => getDefaultSdk().randomChoice(items);
export const drawBool = (trueProbability) => getDefaultSdk().drawBool(trueProbability);
export const drawInt = (min, max) => getDefaultSdk().drawInt(min, max);
export const drawBoundaryInt = (min, max, extra) => getDefaultSdk().drawBoundaryInt(min, max, extra);
export const drawFloat = (options) => getDefaultSdk().drawFloat(options);
export const drawAmount = ((options) => getDefaultSdk().drawAmount(options));
export const drawString = (options) => getDefaultSdk().drawString(options);
export const drawKeyPath = (options) => getDefaultSdk().drawKeyPath(options);
export const drawChoice = (items) => getDefaultSdk().drawChoice(items);
export const drawWeighted = (entries) => getDefaultSdk().drawWeighted(entries);
export const drawArray = (drawItem, options) => getDefaultSdk().drawArray(drawItem, options);
export const eventuallyWithin = (id, timeoutMs, probe, options) => getDefaultSdk().eventuallyWithin(id, timeoutMs, probe, options);
export const afterHealInvariant = (id, checkFn, options) => getDefaultSdk().afterHealInvariant(id, checkFn, options);
export const isScopedTransientError = (err, options) => getDefaultSdk().isScopedTransientError(err, options);
export const swarmProfile = (featureCount, minActive) => getDefaultSdk().swarmProfile(featureCount, minActive);
export const swarmFeatures = (features, options) => getDefaultSdk().swarmFeatures(features, options);
export const reportSwarmFeatures = (enabled, omitted, telemetryId) => getDefaultSdk().reportSwarmFeatures(enabled, omitted, telemetryId);
export const workloadEngine = (defaultEngine) => resolveWorkloadEngine(defaultEngine);
export const prepareWorkload = (opts) => getDefaultSdk().prepareWorkload(opts);
export const runWorkload = (opts) => getDefaultSdk().runWorkload(opts);
export const buggify = (id, probability) => getDefaultSdk().buggify(id, probability);
export const setupComplete = () => getDefaultSdk().setupComplete();
export const always = (id, ok, detail, options) => getDefaultSdk().always(id, ok, detail, options);
export const alwaysLte = (id, left, right, detail, options) => getDefaultSdk().alwaysLte(id, left, right, detail, options);
export const alwaysGte = (id, left, right, detail, options) => getDefaultSdk().alwaysGte(id, left, right, detail, options);
export const alwaysSome = (id, conditions, detail, options) => getDefaultSdk().alwaysSome(id, conditions, detail, options);
export const sometimes = (id, ok) => getDefaultSdk().sometimes(id, ok);
export const sometimesAll = (id, conditions) => getDefaultSdk().sometimesAll(id, conditions);
export const sometimesGte = (id, left, right) => getDefaultSdk().sometimesGte(id, left, right);
export const sometimesLte = (id, left, right) => getDefaultSdk().sometimesLte(id, left, right);
export const reachable = (id) => getDefaultSdk().reachable(id);
export const explore = (id, key) => getDefaultSdk().explore(id, key);
export const maximize = (id, value) => getDefaultSdk().maximize(id, value);
export const minimize = (id, value) => getDefaultSdk().minimize(id, value);
export const cov = (edge) => getDefaultSdk().cov(edge);
export const op = (name, detail) => getDefaultSdk().op(name, detail);
export const kvInvoke = (client, id, opKind, key, value, expected) => getDefaultSdk().kvInvoke(client, id, opKind, key, value, expected);
export const kvComplete = (client, id, outcome, result) => getDefaultSdk().kvComplete(client, id, outcome, result);
export const kvOp = (record) => getDefaultSdk().kvOp(record);
export const txRecord = (txId, status, ops, timestamps) => getDefaultSdk().txRecord(txId, status, ops, timestamps);
export const hostConfig = () => getDefaultSdk().hostConfig();
export const faultState = () => getDefaultSdk().faultState();
export const wipeRestart = (service, options) => getDefaultSdk().wipeRestart(service, options);
