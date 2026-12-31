/** The one link the settings may put at the foot of the start page (`footer_link`): plain text and an https address, opened in a new tab that isn't told where it came from. */
const esc = (text: string): string => text.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);

export function withFooterLink(html: string, link: { text: string; url: string } | null | undefined): string {
  if (!link) return html;
  return html.replace("</footer>", () => `  <a id="footer-link" href="${esc(link.url)}" target="_blank" rel="noopener noreferrer">${esc(link.text)}</a>\n    </footer>`);
}
