export interface MasumenStartCapture {
  enabled: boolean;
  recordStart(): void;
  dispose(): void;
}
export declare function createMasumenStartCapture(options?: { host?: typeof globalThis; enabled?: boolean }): MasumenStartCapture;
