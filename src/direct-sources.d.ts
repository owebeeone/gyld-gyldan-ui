declare module '@gyld-direct/schema' {
  const schema: unknown;
  export default schema;
}

declare module '@gyld-direct/schema-loader' {
  export function loadSchema(schema: unknown): unknown;
}

declare module '@gyld-direct/client' {
  export class GladeClient {
    constructor(schema: unknown, origin: string);
    connect(url: string): Promise<void>;
    hello(): Promise<void>;
    close(): void;
    onSessionEnd(listener: () => void): () => void;
  }
}

declare module '@gyld-direct/glial' {
  export class TransientChannelSession {
    constructor(carrier: import('@gyld-direct/client').GladeClient);
    open(route: { share: string; gladeId: string }, signal: AbortSignal): {
      send(data: Uint8Array): void;
      receive(): Promise<Uint8Array>;
      close(): void;
    };
    close(): void;
  }
}
