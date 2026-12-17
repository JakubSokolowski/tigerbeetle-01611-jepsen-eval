import { sanitizeToken } from "./detail.js";
import { STRING_AMOUNT_EDGE_CASES } from "./sdk_choices.js";
import { readFeatureOverrides } from "./transport.js";
const HEGEL_DYNAMIC_MODULE = "@hegeldev/hegel";
const HEGEL_DYNAMIC_GENERATORS = "@hegeldev/hegel/generators";
class AssumeRejectedError extends Error {
    constructor() {
        super("workload rule assumption rejected");
    }
}
export function resolveWorkloadEngine(defaultEngine = "swarm", envValue) {
    const raw = (envValue ?? process.env.SAVESCUM_WORKLOAD_ENGINE ?? "").trim().toLowerCase();
    if (raw === "swarm") {
        return "swarm";
    }
    if (raw === "hegel" || raw === "libhegel") {
        return "libhegel";
    }
    return defaultEngine;
}
async function loadHegelModules(options) {
    if (options?.hegel && options?.generators) {
        return { hegel: options.hegel, generators: options.generators };
    }
    const hegelMod = options?.hegel ?? (await import(HEGEL_DYNAMIC_MODULE));
    const genMod = options?.generators ?? (await import(HEGEL_DYNAMIC_GENERATORS));
    return { hegel: hegelMod, generators: genMod };
}
export async function warmupHegelEngine(hegel, generators) {
    try {
        await hegel.testAsync(async (tc) => {
            await hegel.stateful.runAsync(tc, {
                rules: {
                    warmup: async (t, s) => {
                        s.n += t.draw(generators.integers({ minValue: 1, maxValue: 2 }));
                        const flag = t.draw(generators.booleans());
                        const pick = t.draw(generators.sampledFrom(["a", "b"]));
                        if (!flag && pick === "z") {
                            t.assume(false);
                        }
                    },
                    rejected: async (t, s) => {
                        t.assume(s.n > 100);
                    },
                },
            }, { n: 0 }, { stepCount: 2 });
        }, {
            profile: "workload",
            seed: 1,
            testCases: 1,
            unboundedChoices: true,
            database: hegel.Database.disabled,
            phases: [hegel.Phase.Generate],
            verbosity: hegel.Verbosity.Quiet,
        });
        return typeof hegel.engineVersion === "function" ? hegel.engineVersion() : null;
    }
    catch {
        return null;
    }
}
export async function prepareWorkloadForSdk(sdk, options = {}) {
    const engine = resolveWorkloadEngine(options.defaultEngine ?? "swarm", options.engine);
    if (engine !== "libhegel") {
        return { engine, hegelVersion: null };
    }
    const { hegel, generators } = await loadHegelModules(options);
    const hegelVersion = await warmupHegelEngine(hegel, generators);
    if (hegelVersion) {
        sdk.explore("hegel_engine", hegelVersion);
    }
    return { engine, hegelVersion, hegel, generators };
}
function createSdkRuleContext(sdk) {
    return {
        assume(condition) {
            if (!condition) {
                throw new AssumeRejectedError();
            }
        },
        op(name, detail) {
            sdk.op(name, detail);
        },
        drawBool(trueProbability) {
            return sdk.drawBool(trueProbability);
        },
        drawInt(min, max) {
            return sdk.drawInt(min, max);
        },
        drawChoice(items) {
            return sdk.drawChoice(items);
        },
        drawString(options) {
            return sdk.drawString(options);
        },
        drawAmount(options) {
            return sdk.drawAmount(options);
        },
    };
}
function createHegelRuleContext(sdk, tc, gs) {
    return {
        tc,
        assume(condition) {
            tc.assume(condition);
        },
        op(name, detail) {
            sdk.op(name, detail);
        },
        drawBool(trueProbability) {
            if (trueProbability === undefined || trueProbability === 0.5) {
                return tc.draw(gs.booleans());
            }
            const p = Math.max(0, Math.min(1, trueProbability));
            if (p <= 0)
                return false;
            if (p >= 1)
                return true;
            return tc.draw(gs.integers({ minValue: 0, maxValue: 9999 })) < Math.round(p * 10000);
        },
        drawInt(min, max) {
            const lo = Math.trunc(min);
            const hi = Math.trunc(max);
            if (lo >= hi) {
                return lo;
            }
            return tc.draw(gs.integers({ minValue: lo, maxValue: hi }));
        },
        drawChoice(items) {
            if (items.length === 0) {
                throw new RangeError("drawChoice requires a non-empty array");
            }
            return tc.draw(gs.sampledFrom(items));
        },
        drawString(options) {
            if (typeof gs.text === "function") {
                return tc.draw(gs.text({
                    minSize: options?.minLength ?? 0,
                    maxSize: options?.maxLength ?? 16,
                }));
            }
            return sdk.drawString(options);
        },
        drawAmount(options) {
            if (options?.allowStrings) {
                const mode = tc.draw(gs.integers({ minValue: 0, maxValue: 3 }));
                if (mode === 0) {
                    return tc.draw(gs.sampledFrom(STRING_AMOUNT_EDGE_CASES));
                }
            }
            const min = Math.trunc(options?.min ?? 1);
            const max = Math.trunc(options?.max ?? 200);
            return tc.draw(gs.integers({ minValue: min, maxValue: max }));
        },
    };
}
function normalizeRule(rule) {
    return typeof rule === "function" ? { apply: rule } : rule;
}
function normalizeInvariant(inv) {
    return typeof inv === "function" ? { check: inv } : inv;
}
function filterRulesByHostConfig(sdk, entries) {
    const { disabled, enabled } = readFeatureOverrides(sdk.hostConfig());
    if (disabled.size === 0 && enabled.size === 0) {
        return entries;
    }
    const filtered = entries.filter(([name]) => {
        const clean = sanitizeToken(name);
        if (enabled.size > 0 && !enabled.has(name) && !enabled.has(clean)) {
            return false;
        }
        if (disabled.has(name) || disabled.has(clean)) {
            return false;
        }
        return true;
    });
    return filtered.length > 0 ? filtered : entries;
}
async function runInvariantCheck(sdk, invName, inv, ctx, state, rethrowInvariantErrors) {
    const shouldPause = Boolean(inv.pauseFaults && sdk.pauseFaults && sdk.unpauseFaults);
    if (shouldPause) {
        try {
            await sdk.pauseFaults();
        }
        catch {
            // Best-effort fault pause before running the invariant check.
        }
    }
    try {
        await inv.check(ctx, state);
    }
    catch (err) {
        sdk.always(invName, false, err instanceof Error ? err.message : String(err));
        if (rethrowInvariantErrors) {
            throw err;
        }
    }
    finally {
        if (shouldPause) {
            try {
                await sdk.flush?.();
            }
            catch {
                // Best-effort flush before unpausing faults.
            }
            try {
                await sdk.unpauseFaults();
            }
            catch {
                // Best-effort unpause so invariant errors are never masked.
            }
        }
    }
}
export async function runWorkloadForSdk(sdk, options) {
    const engine = options.prepared?.engine ??
        resolveWorkloadEngine(options.defaultEngine ?? "swarm", options.engine);
    sdk.explore("workload_engine", engine);
    const allRuleEntries = Object.entries(options.rules).map(([name, raw]) => [name, normalizeRule(raw)]);
    if (allRuleEntries.length === 0) {
        throw new RangeError("runWorkload requires at least one rule");
    }
    const ruleEntries = filterRulesByHostConfig(sdk, allRuleEntries);
    const invariantEntries = Object.entries(options.invariants ?? {}).map(([name, raw]) => [name, normalizeInvariant(raw)]);
    if (engine === "libhegel") {
        const loaded = options.prepared?.hegel && options.prepared?.generators
            ? { hegel: options.prepared.hegel, generators: options.prepared.generators }
            : await loadHegelModules(options);
        const { hegel, generators } = loaded;
        const stepCount = Math.max(1, Math.trunc(options.stepCount ?? 2000));
        const maxEpisodes = options.maxEpisodes ?? Number.POSITIVE_INFINITY;
        const allRuleNames = allRuleEntries.map(([name]) => name);
        let episode = 0;
        while (episode < maxEpisodes) {
            episode += 1;
            const seenRules = new Set();
            let stepsInEpisode = 0;
            let reportedMidEpisode = false;
            const reportObservedFeatures = () => {
                const enabled = allRuleNames.filter((n) => seenRules.has(n));
                const omitted = allRuleNames.filter((n) => !seenRules.has(n));
                sdk.reportSwarmFeatures(enabled, omitted);
            };
            const hegelRules = {};
            for (const [name, rule] of ruleEntries) {
                hegelRules[name] = {
                    weight: rule.weight,
                    apply: async (tc, state) => {
                        if (rule.when && !rule.when(state)) {
                            tc.assume(false);
                            return;
                        }
                        const ctx = createHegelRuleContext(sdk, tc, generators);
                        sdk.op(name);
                        await rule.apply(ctx, state);
                        seenRules.add(name);
                        stepsInEpisode += 1;
                        if (!reportedMidEpisode && stepsInEpisode >= 24) {
                            reportedMidEpisode = true;
                            reportObservedFeatures();
                        }
                    },
                };
            }
            const hegelInvariants = {};
            for (const [name, inv] of invariantEntries) {
                hegelInvariants[name] = {
                    alwaysCheck: inv.alwaysCheck,
                    pauseFaults: inv.pauseFaults,
                    check: async (tc, state) => {
                        const ctx = createHegelRuleContext(sdk, tc, generators);
                        await runInvariantCheck(sdk, name, inv, ctx, state, options.rethrowInvariantErrors);
                    },
                };
            }
            await hegel.testAsync(async (tc) => {
                const state = options.initialState();
                await hegel.stateful.runAsync(tc, { rules: hegelRules, invariants: hegelInvariants }, state, { stepCount });
                reportObservedFeatures();
            }, {
                profile: "workload",
                testCases: 1,
                unboundedChoices: true,
                phases: [hegel.Phase.Generate],
                verbosity: hegel.Verbosity.Quiet,
            });
        }
        return;
    }
    // "swarm" (per-run feature omission via sdk.swarmFeatures)
    const probabilities = {};
    for (const [name, rule] of allRuleEntries) {
        if (rule.probability !== undefined) {
            probabilities[name] = rule.probability;
        }
    }
    const mask = sdk.swarmFeatures(allRuleEntries.map(([name]) => name), { minActive: 1, allOnProbability: 0.1, probabilities });
    const picked = allRuleEntries.filter(([name]) => mask[name]);
    const activeRuleEntries = picked.length > 0 ? picked : ruleEntries;
    const ctx = createSdkRuleContext(sdk);
    const state = options.initialState();
    const maxSteps = options.maxEpisodes !== undefined
        ? Math.max(1, Math.trunc(options.maxEpisodes * (options.stepCount ?? 200)))
        : Number.POSITIVE_INFINITY;
    const applicablePool = (entries) => {
        const out = [];
        for (const entry of entries) {
            const rule = entry[1];
            if (!rule.when || rule.when(state)) {
                out.push([rule.weight ?? 1, entry]);
            }
        }
        return out;
    };
    const activeRuleNames = new Set(activeRuleEntries.map(([name]) => name));
    let step = 0;
    let consecutiveRejects = 0;
    const maxConsecutiveRejects = Math.max(64, activeRuleEntries.length * 16);
    while (step < maxSteps) {
        let pool = consecutiveRejects >= maxConsecutiveRejects
            ? applicablePool(ruleEntries)
            : applicablePool(activeRuleEntries);
        if (pool.length === 0) {
            pool = applicablePool(ruleEntries);
        }
        if (pool.length === 0) {
            break;
        }
        const [ruleName, rule] = sdk.drawWeighted(pool);
        try {
            if (!activeRuleNames.has(ruleName)) {
                activeRuleNames.add(ruleName);
                sdk.explore("swarm_feature_on", ruleName);
            }
            sdk.op(ruleName);
            await rule.apply(ctx, state);
            consecutiveRejects = 0;
        }
        catch (err) {
            if (err instanceof AssumeRejectedError) {
                consecutiveRejects += 1;
                if (consecutiveRejects > maxConsecutiveRejects * 2) {
                    break;
                }
                continue;
            }
            throw err;
        }
        step += 1;
        for (const [invName, inv] of invariantEntries) {
            if (inv.alwaysCheck || step % 5 === 0) {
                await runInvariantCheck(sdk, invName, inv, ctx, state, options.rethrowInvariantErrors);
            }
        }
    }
}
