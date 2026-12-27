/** Card TS1: what the card says for one look at Tailscale. One next step, in words; the page only draws it. */
const PAGES = {
  download: "https://tailscale.com/download",
  machines: "https://login.tailscale.com/admin/machines",
  dns: "https://console.tailscale.com/admin/dns",
  rename: "https://tailscale.com/docs/concepts/machine-names#renaming-a-machine",
};

const STEPS = {
  install: ["Install Tailscale on this computer and on your phone, and sign in on both with the same account.", PAGES.download],
  start: ["Tailscale is installed but isn't answering. Open it on this computer."],
  "sign-in": ["Open Tailscale on this computer and log in."],
  approve: ["This computer is waiting to be approved in your tailnet.", PAGES.machines],
  connect: ["Tailscale is switched off. Open it on this computer and connect."],
  wait: ["Tailscale is starting."],
  tagged: ["This computer is tagged in your tailnet, so it has no owner to let in. Use a computer that is signed in as you.", PAGES.machines],
};

/**
 * `look` is GET /api/tailscale; `confirmed` the name the person has said may be published. A stop is offered only for what this page set up (`made`).
 * Answers { text, link?, press?: { words, action }, address?, stop? }.
 */
export function view(look, confirmed) {
  if (Object.hasOwn(STEPS, look.step)) {
    const [text, link] = STEPS[look.step];
    return { text, ...(link ? { link } : {}) };
  }
  const stop = look.made ? { stop: true } : {};
  if (look.step === "taken") return { text: `Something else is already served here (${look.detail}), and it stays as it is. To use this for your phone instead, end that in Tailscale first.` };
  if (look.step === "public") {
    const where = look.detail ? `Funnel opens this onebrowser to the public internet on port ${look.detail}` : "Public access from the internet (Funnel) is on for this computer's address";
    return { text: `${where}. Nothing is set up while it is on; switch it off in Tailscale.`, ...stop };
  }
  if (look.step === "account") {
    return { text: `The settings already let in another Tailscale account (${look.detail}), and this computer is signed in as ${look.account}. Nothing is changed. The line is daemon.ui_identity.tailscale_user in the settings file.`, ...stop };
  }
  if (look.step === "on") {
    return look.made
      ? { text: `On for ${look.account}. With Tailscale connected on your phone, open:`, address: look.address, ...stop }
      : { text: "Already on, set up outside onebrowser. With Tailscale connected on your phone, open:", address: look.address };
  }
  // Served already, so the name is published already; only letting the account in is left.
  if (look.step === "ready" && look.ours && !look.made) {
    return {
      text: `Already on, set up outside onebrowser. It asks for the key there. To let ${look.account} in without it, press below; that is written into the settings file and nothing else changes.`,
      address: look.address,
      press: { words: "Let my account in", action: "on" },
    };
  }
  if (look.host && confirmed !== look.host) {
    return {
      text: `This computer is called ${look.host}. HTTPS writes that name into public certificate lists, for good: anyone can read it there. If it names you or anything private, rename it first.`,
      link: PAGES.rename,
      press: { words: "This name may be public", action: "confirm" },
    };
  }
  if (look.step === "https") {
    return { text: "In Tailscale's admin console, on the DNS page: turn on MagicDNS, then under HTTPS Certificates choose Enable HTTPS.", link: PAGES.dns, ...stop };
  }
  return {
    text: `This computer is signed in to Tailscale as ${look.account}. Switching on lets that account, and nobody else without the key, use this page from your tailnet at https://${look.host}/ui/. It is written into the settings file. Nothing is opened to the public internet.`,
    press: { words: "Switch it on", action: "on" },
    ...stop,
  };
}

/** What to say when a press was refused. */
export function refusalView(body) {
  if (body?.error === "not_allowed_yet") return { text: "Tailscale asks you to allow this for your tailnet first. Then press again.", link: body.page };
  if (body?.error === "needs_operator") return { text: `Tailscale needs your permission once. Run this in a terminal, then press again: ${body.command}` };
  if (body?.error === "changed") return { text: "Something changed since this was shown. Look again, then press." };
  if (body?.error === "busy") return { text: "Still working on the last press." };
  if (body?.error === "not_made_here") return { text: "This was set up outside onebrowser, so it stays as it is." };
  return { text: "Tailscale didn't do it. Press again; if it keeps failing, `tailscale serve status` in a terminal shows what it holds." };
}
