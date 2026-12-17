import type { DrawAmountOptions, DrawArrayOptions, DrawBoundaryIntOptions, DrawFloatOptions, DrawKeyPathOptions, DrawStringOptions, SwarmFeaturesOptions } from "./types.js";
export declare const STRING_AMOUNT_EDGE_CASES: readonly string[];
export interface ChoiceGenerators {
    randomInt(maxExclusive: number): number;
    randomChoice<T>(items: readonly T[]): T;
    drawBool(trueProbability?: number): boolean;
    drawInt(min: number, max: number): number;
    drawBoundaryInt(min: number, max: number, options?: DrawBoundaryIntOptions): number;
    drawFloat(options?: DrawFloatOptions): number;
    drawAmount(options?: DrawAmountOptions & {
        allowStrings?: false;
    }): number;
    drawAmount(options: DrawAmountOptions & {
        allowStrings: true;
    }): number | string;
    drawAmount(options?: DrawAmountOptions): number | string;
    drawString(options?: DrawStringOptions): string;
    drawKeyPath(options?: DrawKeyPathOptions): string;
    drawChoice<T>(items: readonly T[]): T;
    drawWeighted<T>(entries: ReadonlyArray<readonly [weight: number, value: T]>): T;
    drawArray<T>(drawItem: () => T, options?: DrawArrayOptions): T[];
    swarmProfile(featureCount: number, minActive?: number): boolean[];
    swarmFeaturesMask(features: readonly string[], options?: SwarmFeaturesOptions): boolean[];
}
export declare function createChoiceGenerators(randomU32: () => number): ChoiceGenerators;
