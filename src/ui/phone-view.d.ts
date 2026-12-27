export interface PhoneView {
  text: string;
  link?: string;
  press?: { words: string; action: "confirm" | "on" };
  address?: string;
  stop?: boolean;
}
export function view(look: { step: string; ours?: boolean; made?: boolean; host?: string; account?: string; address?: string; detail?: string }, confirmed: string): PhoneView;
export function refusalView(body: { error?: string; page?: string; command?: string } | null | undefined): PhoneView;
