export interface Store {
  get(key: string): Promise<any>;
  set(key: string, value: unknown): Promise<void>;
  del(key: string): Promise<void>;
}
export declare function kept(store: Store): any;
export declare function browserStore(name?: string): Store;
