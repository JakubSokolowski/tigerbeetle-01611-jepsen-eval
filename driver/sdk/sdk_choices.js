const NUMERIC_AMOUNT_EDGE_CASES = [
    0,
    -0,
    -1,
    0.01,
    0.005,
    0.001,
    0.1 + 0.2,
    1e-7,
    1e-8,
    99.999,
    1e16,
    Number.MAX_SAFE_INTEGER,
    9007199254740992,
    1e21,
    Number.NaN,
    Infinity,
    -Infinity,
];
export const STRING_AMOUNT_EDGE_CASES = [
    "0",
    "-0",
    "-1",
    "0.00",
    "0.005",
    "0.0001",
    "1e2",
    "1e-7",
    "1E+2",
    "0100",
    "+50",
    " 50 ",
    "50.00",
    "100.005",
    "1,000",
    "1_000",
    "9007199254740993",
    "NaN",
    "Infinity",
    "",
    "   ",
];
const DEFAULT_STRING_ALPHABET = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_-";
const STRING_EDGE_CASES = [
    "",
    " ",
    "\t\n",
    "0",
    "-0",
    "-1",
    "1e-7",
    "1e2",
    "0100",
    "+50",
    "NaN",
    "null",
    "undefined",
    "__proto__",
    "'\"\\",
    "\u0000",
];
function buildIntEdgeTable(min, max) {
    const simplest = min <= 0 && max >= 0 ? 0 : min > 0 ? min : max;
    const candidates = [
        simplest,
        min,
        max,
        0,
        1,
        -1,
        min + 1,
        max - 1,
        2,
        -2,
        10,
        100,
        127,
        128,
        255,
        256,
        32767,
        32768,
        65535,
        65536,
        0x7fff_ffff,
        -0x8000_0000,
        Number.MAX_SAFE_INTEGER,
        Number.MIN_SAFE_INTEGER,
    ];
    const seen = new Set();
    const out = [];
    for (const value of candidates) {
        if (value >= min && value <= max && !seen.has(value)) {
            seen.add(value);
            out.push(value);
        }
    }
    return out;
}
const DEFAULT_KEY_PATH_SEGMENTS = [
    "a",
    "b",
    "app-1",
    "app_1",
    "ns-a",
    "ns_a",
    "item%1",
    "itemx1",
    "k0",
    "k1",
];
const SIMPLE_KEY_PATH_SEGMENTS = ["a", "b", "app-1", "k0", "k1"];
function buildKeyPathSegmentPool(segments, allowMetacharacters) {
    if (!segments || segments.length === 0) {
        return [...(allowMetacharacters ? DEFAULT_KEY_PATH_SEGMENTS : SIMPLE_KEY_PATH_SEGMENTS)];
    }
    const seen = new Set();
    const out = [];
    const pushUnique = (seg) => {
        if (seg.length > 0 && !seen.has(seg)) {
            seen.add(seg);
            out.push(seg);
        }
    };
    for (const seg of segments) {
        pushUnique(seg);
    }
    if (allowMetacharacters) {
        for (const seg of segments) {
            if (seg.includes("-")) {
                pushUnique(seg.replaceAll("-", "_"));
            }
            else if (seg.includes("_")) {
                pushUnique(seg.replaceAll("_", "-"));
            }
            if (seg.length >= 2) {
                pushUnique(`${seg.slice(0, 1)}%${seg.slice(1)}`);
            }
        }
    }
    return out.length > 0 ? out : ["a"];
}
export function createChoiceGenerators(randomU32) {
    function randomInt(maxExclusive) {
        const bound = Math.trunc(maxExclusive);
        if (!(bound > 1)) {
            return 0;
        }
        return randomU32() % bound;
    }
    function randomChoice(items) {
        if (items.length === 0) {
            throw new RangeError("randomChoice requires a non-empty array");
        }
        return items[randomInt(items.length)];
    }
    function drawBool(trueProbability = 0.5) {
        const raw = randomU32();
        const p = Number.isFinite(trueProbability) ? trueProbability : 0.5;
        if (p <= 0) {
            return false;
        }
        if (p >= 1) {
            return true;
        }
        if (raw === 0) {
            return false;
        }
        const threshold = Math.floor((1 - p) * 0x1_0000_0000);
        return raw >= threshold;
    }
    function drawInt(min, max) {
        const lo = Math.trunc(min);
        const hi = Math.trunc(max);
        if (!Number.isSafeInteger(lo) || !Number.isSafeInteger(hi) || lo > hi) {
            throw new RangeError(`drawInt requires safe integer bounds with min <= max, got [${min}, ${max}]`);
        }
        if (lo === hi) {
            return lo;
        }
        const raw = randomU32();
        const edges = buildIntEdgeTable(lo, hi);
        if (raw < edges.length) {
            return edges[raw];
        }
        const span = hi - lo + 1;
        const tag = raw >>> 24;
        if (tag < 48) {
            return edges[raw % edges.length];
        }
        if (tag < 112) {
            const bitWidth = 1 + ((raw >>> 16) & 15);
            const smallBound = Math.min(span, 1 << bitWidth);
            const offset = (raw & 0xffff) % smallBound;
            const simplest = edges[0];
            if (simplest === 0 && lo < 0 && hi > 0 && ((raw >>> 20) & 1) === 1) {
                const neg = -offset;
                if (neg >= lo) {
                    return neg;
                }
            }
            const pos = simplest + offset;
            if (pos <= hi) {
                return pos;
            }
            return Math.max(lo, simplest - offset);
        }
        if (span <= 0x1_0000_0000) {
            return lo + (raw % span);
        }
        const hiWord = randomU32();
        const combined = (hiWord & 0x001f_ffff) * 0x1_0000_0000 + raw;
        return lo + (combined % span);
    }
    function drawFloat(options = {}) {
        const min = options.min ?? -1e6;
        const max = options.max ?? 1e6;
        if (!Number.isFinite(min) || !Number.isFinite(max) || min > max) {
            throw new RangeError(`drawFloat requires finite bounds with min <= max, got [${min}, ${max}]`);
        }
        const allowNan = options.allowNan ?? false;
        const allowInfinity = options.allowInfinity ?? false;
        const allowNegativeZero = options.allowNegativeZero ?? (min <= 0 && max >= 0);
        const simplest = min <= 0 && max >= 0 ? 0 : min > 0 ? min : max;
        const edges = [simplest];
        const finiteCandidates = [
            min,
            max,
            0,
            1,
            -1,
            0.5,
            -0.5,
            0.1,
            0.2,
            0.1 + 0.2,
            0.01,
            0.005,
            0.001,
            1e-7,
            1e-15,
            Number.EPSILON,
            Number.MIN_VALUE,
            99.999,
            Number.MAX_SAFE_INTEGER,
        ];
        for (const candidate of finiteCandidates) {
            if (candidate >= min && candidate <= max && !edges.includes(candidate)) {
                edges.push(candidate);
            }
        }
        if (allowNegativeZero && min <= 0 && max >= 0) {
            edges.push(-0);
        }
        if (allowInfinity) {
            edges.push(Infinity, -Infinity);
        }
        if (allowNan) {
            edges.push(Number.NaN);
        }
        const raw = randomU32();
        if (raw < edges.length) {
            return edges[raw];
        }
        const tag = raw >>> 24;
        if (tag < 64) {
            return edges[raw % edges.length];
        }
        const unit = raw / 0x1_0000_0000;
        return min + unit * (max - min);
    }
    function drawAmount(options = {}) {
        const min = options.min ?? 1;
        const max = options.max ?? 1000;
        const decimals = Math.max(0, Math.min(6, Math.trunc(options.decimals ?? 2)));
        const allowStrings = options.allowStrings ?? false;
        const allowEdgeCases = options.allowEdgeCases ?? true;
        const simplest = min > 0 ? min : Math.min(1, max);
        const edges = [simplest];
        if (allowEdgeCases) {
            edges.push(...NUMERIC_AMOUNT_EDGE_CASES);
            if (allowStrings) {
                edges.push(...STRING_AMOUNT_EDGE_CASES);
            }
        }
        const raw = randomU32();
        if (raw < edges.length) {
            return edges[raw];
        }
        const tag = raw >>> 24;
        if (allowEdgeCases && tag < 64) {
            return edges[raw % edges.length];
        }
        const scale = 10 ** decimals;
        const loUnits = Math.round(min * scale);
        const hiUnits = Math.max(loUnits, Math.round(max * scale));
        const span = hiUnits - loUnits + 1;
        const units = loUnits + (raw % span);
        const amount = decimals === 0 ? units : units / scale;
        if (allowStrings && (tag & 1) === 1) {
            return decimals === 0 ? String(amount) : amount.toFixed(decimals);
        }
        return amount;
    }
    function drawString(options = {}) {
        const minLength = Math.max(0, Math.trunc(options.minLength ?? 0));
        const maxLength = Math.max(minLength, Math.trunc(options.maxLength ?? 24));
        const alphabet = options.alphabet && options.alphabet.length > 0
            ? options.alphabet
            : DEFAULT_STRING_ALPHABET;
        const allowEdgeCases = options.allowEdgeCases ?? true;
        const simplest = alphabet[0].repeat(minLength);
        const edges = [simplest];
        if (allowEdgeCases) {
            for (const candidate of STRING_EDGE_CASES) {
                if (candidate.length >= minLength &&
                    candidate.length <= maxLength &&
                    !edges.includes(candidate)) {
                    edges.push(candidate);
                }
            }
        }
        const raw = randomU32();
        if (raw < edges.length) {
            return edges[raw];
        }
        const tag = raw >>> 24;
        if (allowEdgeCases && tag < 48) {
            return edges[raw % edges.length];
        }
        const lenSpan = maxLength - minLength + 1;
        const length = minLength + (raw % lenSpan);
        let out = "";
        for (let i = 0; i < length; i++) {
            out += alphabet[randomU32() % alphabet.length];
        }
        return out;
    }
    function drawChoice(items) {
        if (items.length === 0) {
            throw new RangeError("drawChoice requires a non-empty array");
        }
        const raw = randomU32();
        return items[raw % items.length];
    }
    function drawWeighted(entries) {
        if (entries.length === 0) {
            throw new RangeError("drawWeighted requires at least one entry");
        }
        let totalWeight = 0;
        for (const [weight] of entries) {
            if (!Number.isFinite(weight) || weight <= 0) {
                throw new RangeError(`drawWeighted requires positive weights, got ${weight}`);
            }
            totalWeight += weight;
        }
        const raw = randomU32();
        if (raw === 0) {
            return entries[0][1];
        }
        let pick = (raw / 0x1_0000_0000) * totalWeight;
        for (const [weight, value] of entries) {
            pick -= weight;
            if (pick < 0) {
                return value;
            }
        }
        return entries[entries.length - 1][1];
    }
    function drawArray(drawItem, options = {}) {
        const minLength = Math.max(0, Math.trunc(options.minLength ?? 0));
        const maxLength = Math.max(minLength, Math.trunc(options.maxLength ?? 8));
        const raw = randomU32();
        const length = minLength === maxLength ? minLength : minLength + (raw % (maxLength - minLength + 1));
        const out = [];
        for (let i = 0; i < length; i++) {
            out.push(drawItem());
        }
        return out;
    }
    function fillInactiveUniformly(mask, activeCount, required) {
        if (activeCount >= required) {
            return;
        }
        const inactive = [];
        for (let i = 0; i < mask.length; i++) {
            if (!mask[i]) {
                inactive.push(i);
            }
        }
        let active = activeCount;
        while (active < required && inactive.length > 0) {
            const pick = randomInt(inactive.length);
            const idx = inactive[pick];
            mask[idx] = true;
            inactive.splice(pick, 1);
            active += 1;
        }
    }
    function swarmProfile(featureCount, minActive = 1) {
        const count = Math.max(0, Math.trunc(featureCount));
        if (count === 0) {
            return [];
        }
        const required = Math.max(0, Math.min(count, Math.trunc(minActive)));
        const raw = randomU32();
        const mask = [];
        let active = 0;
        for (let i = 0; i < count; i++) {
            const bit = i < 32 ? ((raw >>> i) & 1) === 1 : (randomU32() & 1) === 1;
            mask.push(bit);
            if (bit) {
                active += 1;
            }
        }
        fillInactiveUniformly(mask, active, required);
        return mask;
    }
    function swarmFeaturesMask(features, options = {}) {
        const count = features.length;
        if (count === 0) {
            return [];
        }
        const required = Math.max(0, Math.min(count, Math.trunc(options.minActive ?? 1)));
        const defaultProb = Math.max(0, Math.min(1, options.defaultProbability ?? 0.5));
        const allOnProb = Math.max(0, Math.min(1, options.allOnProbability ?? 0.1));
        const probabilities = options.probabilities ?? {};
        if (allOnProb > 0 && drawBool(allOnProb)) {
            return new Array(count).fill(true);
        }
        const mask = [];
        let active = 0;
        for (let i = 0; i < count; i++) {
            const name = features[i];
            const rawProb = probabilities[name];
            const prob = rawProb !== undefined && Number.isFinite(rawProb)
                ? Math.max(0, Math.min(1, rawProb))
                : defaultProb;
            const enabled = prob >= 1 ? true : prob <= 0 ? false : drawBool(prob);
            mask.push(enabled);
            if (enabled) {
                active += 1;
            }
        }
        fillInactiveUniformly(mask, active, required);
        return mask;
    }
    function drawBoundaryInt(min, max, options = {}) {
        const lo = Math.trunc(min);
        const hi = Math.trunc(max);
        if (!Number.isSafeInteger(lo) || !Number.isSafeInteger(hi) || lo > hi) {
            throw new RangeError(`drawBoundaryInt requires safe integer bounds with min <= max, got [${min}, ${max}]`);
        }
        const prob = Math.max(0, Math.min(1, options.outOfRangeProbability ?? 0.15));
        const defaults = [-1, 0, lo - 1, hi + 1].filter((v) => Number.isSafeInteger(v));
        const rawProbes = options.outOfRangeValues ?? defaults;
        const probes = [];
        const seen = new Set();
        for (const v of rawProbes) {
            const iv = Math.trunc(v);
            if (Number.isSafeInteger(iv) && !seen.has(iv)) {
                seen.add(iv);
                probes.push(iv);
            }
        }
        if (prob > 0 && probes.length > 0 && drawBool(prob)) {
            return drawChoice(probes);
        }
        return drawInt(lo, hi);
    }
    function drawKeyPath(options = {}) {
        const rawPrefix = options.prefix ?? "/";
        const normalizedPrefix = rawPrefix.endsWith("/") ? rawPrefix : `${rawPrefix}/`;
        const minDepth = Math.max(1, Math.trunc(options.minDepth ?? 1));
        const maxDepth = Math.max(minDepth, Math.trunc(options.maxDepth ?? 2));
        const allowMetacharacters = options.allowMetacharacters ?? true;
        const pool = buildKeyPathSegmentPool(options.segments, allowMetacharacters);
        const depth = drawInt(minDepth, maxDepth);
        const parts = [];
        for (let i = 0; i < depth; i++) {
            parts.push(drawChoice(pool));
        }
        let out = `${normalizedPrefix}${parts.join("/")}`;
        if (options.allowTrailingSlash && drawBool(0.15)) {
            out += "/";
        }
        if (options.allowTrailingNull && drawBool(0.12)) {
            out += "\u0000";
        }
        return out;
    }
    return {
        randomInt,
        randomChoice,
        drawBool,
        drawInt,
        drawBoundaryInt,
        drawFloat,
        drawAmount,
        drawString,
        drawKeyPath,
        drawChoice,
        drawWeighted,
        drawArray,
        swarmProfile,
        swarmFeaturesMask,
    };
}
