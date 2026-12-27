export interface ProgramRow { program: string; mine: number; part: number; figure: number; others: number; why: string; waitsFor: string | null }
export interface ComputersBody { self: string; on: true; list: string[]; place: boolean; read: boolean; fits: boolean; there: string[]; removed: number; programs: ProgramRow[] }
export function shows(body: unknown): body is ComputersBody;
export function nameWords(name: string, body: ComputersBody): string;
export function programWords(row: ProgramRow): string;
export function stateWords(body: ComputersBody): string[];
