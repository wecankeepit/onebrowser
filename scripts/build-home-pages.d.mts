export declare function readSettings(file?: string): any;
export declare function buildFront(settings: any, out: string): void;
export declare function buildApp(settings: any, out: string, options?: { emulators?: { auth: string; firestore: [string, number] } | null }): Promise<void>;
export declare function wrongProject(project: string | undefined, settings: { firebase: { projectId: string } }, fallback?: string | null): string | null;
