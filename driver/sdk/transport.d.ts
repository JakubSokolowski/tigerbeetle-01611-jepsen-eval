import type { SdkOptions } from "./types.js";
export interface FeatureOverrides {
    disabled: Set<string>;
    enabled: Set<string>;
}
export interface BuggifyOverrides {
    disabled: Set<string>;
    enabled: Set<string>;
    suppressAll: boolean;
}
export declare function readFeatureOverrides(cfg: Record<string, string>): FeatureOverrides;
export declare function readBuggifyOverrides(cfg: Record<string, string>): BuggifyOverrides;
export interface SdkTransport {
    isActive(): boolean;
    emitLine(line: string, preferBridge?: boolean): void;
    flush(): Promise<void>;
    close(): void;
    randomU32(): number;
    faultRandomU32(): number;
    readHostConfig(): Record<string, string>;
    readBuggifyOverrides(): BuggifyOverrides;
    queryBridgeJson(path: string): Promise<unknown | null>;
    postBridge(path: string, body?: string): Promise<boolean>;
}
export declare function createTransport(options: SdkOptions): SdkTransport;
