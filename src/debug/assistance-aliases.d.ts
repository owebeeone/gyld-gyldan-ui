declare const __GYLD_ASSISTANCE__: boolean;

declare module '@gyld-assistance/client' {
  type AssistanceClient = Parameters<typeof import('@owebeeone/glial-runtime/assistance/glade').bindAssistance>[0];

  export interface GladeClient extends AssistanceClient {
    connect(url: string): Promise<void>;
    hello(principal?: string): Promise<void>;
  }

  export const GladeClient: new (schema: unknown, origin: string) => GladeClient;
}

declare module '@gyld-assistance/loader' {
  export function loadSchema(ir: unknown): unknown;
}

declare module '@gyld-assistance/schema' {
  const ir: unknown;
  export default ir;
}
