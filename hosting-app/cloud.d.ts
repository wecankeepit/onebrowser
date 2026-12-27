export declare const NOTICES: Record<"failed" | "codeSoon" | "tenFull" | "noPackage" | "notDeleted" | "halfDeleted", string>;
export declare function cloud(options: { fb: any; kept: any; session?: any; open?: (address: string) => void; data?: Record<string, unknown>; clock?: () => number; later?: (fn: () => void, after: number) => void }): {
  data: any;
  ui: any;
  now(): number;
  keep(): void;
  events: string[];
  ready: Promise<void>;
  subscribe(fn: () => void): () => void;
  do(action: string, detail?: unknown): Promise<void>;
  happen(name: string): void;
  tick(): void;
  stop(): void;
};
