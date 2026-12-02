export interface RedeliverDeps {
    env: NodeJS.ProcessEnv;
    read: (file: string) => Buffer;
    fetch: typeof globalThis.fetch;
    out: (text: string) => void;
    err: (text: string) => void;
}
export declare function redeliverCommand(args: string[], deps?: Partial<RedeliverDeps>): Promise<number>;
