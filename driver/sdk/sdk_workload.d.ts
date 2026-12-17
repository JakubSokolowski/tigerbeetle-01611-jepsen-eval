import type { AssertionDetail, DrawAmountOptions, DrawStringOptions, HegelGeneratorsLike, HegelModuleLike, PreparedWorkload, PrepareWorkloadOptions, RunWorkloadOptions, SwarmFeaturesOptions, WorkloadEngine } from "./types.js";
export interface WorkloadSdk {
    always(id: string, ok: boolean, detail?: AssertionDetail): void;
    explore(id: string, key: string): void;
    op(name: string, detail?: AssertionDetail): void;
    hostConfig(): Record<string, string>;
    drawBool(trueProbability?: number): boolean;
    drawInt(min: number, max: number): number;
    drawChoice<T>(items: readonly T[]): T;
    drawWeighted<T>(entries: ReadonlyArray<readonly [weight: number, value: T]>): T;
    drawString(options?: DrawStringOptions): string;
    drawAmount(options?: DrawAmountOptions): number | string;
    swarmFeatures<T extends string>(features: readonly T[], options?: SwarmFeaturesOptions): Record<T, boolean>;
    reportSwarmFeatures(enabled: readonly string[], omitted: readonly string[], telemetryId?: string): void;
    flush?: () => Promise<void>;
    pauseFaults?: () => Promise<boolean>;
    unpauseFaults?: () => Promise<boolean>;
}
export declare function resolveWorkloadEngine(defaultEngine?: WorkloadEngine, envValue?: string | null): WorkloadEngine;
export declare function warmupHegelEngine(hegel: HegelModuleLike, generators: HegelGeneratorsLike): Promise<string | null>;
export declare function prepareWorkloadForSdk(sdk: WorkloadSdk, options?: PrepareWorkloadOptions): Promise<PreparedWorkload>;
export declare function runWorkloadForSdk<S>(sdk: WorkloadSdk, options: RunWorkloadOptions<S>): Promise<void>;
