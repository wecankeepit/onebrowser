export interface JoinButton { does: string; label: string; id?: string }
export interface JoinScreen { lines: (string | { big: string })[]; computers: { text: string; button?: JoinButton }[]; field: boolean; link: { text: string; href: string } | null; buttons: JoinButton[] }
export interface JoinLocal { step: "" | "add" | "connect"; found: { can: string[]; elsewhere: string[] } | null; time: (ms: number) => string }
export function joinShows(body: unknown): boolean;
export function joinWords(body: unknown, local: JoinLocal): JoinScreen;
