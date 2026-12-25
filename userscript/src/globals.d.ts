declare function GM_xmlhttpRequest(details: Record<string, unknown>): unknown;
declare const GM: { xmlHttpRequest?: (details: Record<string, unknown>) => unknown } | undefined;
declare function GM_getValue<T>(key: string, fallback: T): T;
declare function GM_setValue(key: string, value: unknown): void;
declare function GM_registerMenuCommand(name: string, callback: () => void): void;
