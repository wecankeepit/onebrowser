export interface NodeLine {
  node: string;
  alive: boolean | null;
  since: string | null;
  url: string | null;
}
export interface Words {
  text: string;
  link: string | null;
  href: string | null;
}
export function sinceWords(iso: string, now?: Date): string;
export function samePageThere(url: unknown, here: { pathname: string; search: string }): string | null;
export function nodeWords(node: NodeLine, here: { pathname: string; search: string }, now?: Date): Words;
export function lineWords(body: unknown, here: { pathname: string; search: string }, now?: Date): Words[] | null;
