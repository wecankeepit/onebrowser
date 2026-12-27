export declare const PERSON: { email: string };
export declare const CODE: string;
export declare const NAME: string;
export declare const PROGRAM: string;
export declare const QUESTION: string;
export declare const ANSWER: { answer: string; links: { url: string; title: string }[]; by: string; complete: boolean };
export declare const EXAMPLE_SOURCE: string;
export declare const STATES: string[];
export declare function preset(state: string, system: string, now: number): { data: any; ui: any };
export declare function standIn(options?: {
  state?: string | null;
  system?: string;
  clock?: () => number;
  later?: (fn: () => void) => unknown;
  storage?: { getItem(key: string): string | null; setItem(key: string, value: string): void } | null;
}): any;
