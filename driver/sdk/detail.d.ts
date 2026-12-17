import type { AssertionDetail, AssertionOptionInput } from "./types.js";
export declare function toWireI64(value: number): bigint;
export declare function sanitizeToken(value: string): string;
export declare function sanitizeSignature(value: string): string | undefined;
export declare function formatSignatureSuffix(options: AssertionOptionInput | undefined): string;
export declare function formatDetailSuffix(detail: AssertionDetail | undefined): string;
