# onebrowser

**browser=server**

onebrowser is a program for your own Mac or Linux computer: you type a question on a page it serves there, and an AI program you're already signed in to answers it, searching the web where it needs to. It can also keep a Chrome of its own, where you sign in to the places you subscribe to, and read their pages for you there. And it can run routines, such as a page made each day from sources you choose; the AI program you're signed in to sorts its stories once you've said yes on that page. With a Google Gemini key of your own in the settings, Google sorts them and no program is asked, also when the key fails.

Asking works as soon as it starts. On its page, under Places, you can add a site and sign in to it there; that needs Google Chrome. Having its pages read, and the routines, take setting up in the settings file, and the question box doesn't read those sites.

## Starting

You need a Mac or a Linux computer, and one AI program you're signed in to: Claude Code, or OpenCode once you've switched on its web search. Codex isn't asked yet. If you have none, onebrowser's page has a button that runs Claude Code's own installer and one that opens its sign-in page; Claude Code needs a paid Claude plan or a Console account with credit. onebrowser never sees that sign-in. Windows is in the works.

**The easy way, step by step with pictures:** [wecankeepit.org/onebrowser/start](https://wecankeepit.org/onebrowser/start). It comes down to pasting one line into Terminal:

```bash
curl -fsSL https://wecankeepit.org/onebrowser/install.sh | bash
```

It finds the download for your computer among this project's releases, checks it against the checksum it carries, and only then unpacks it and sets it up. It asks for no administrator password, starts when you log in, and opens its page already signed in. To open the page again later, open onebrowser among your applications, or run `~/.local/bin/onebrowser open`. To update, paste the line again; a version whose files you've changed is moved to a `set-aside` folder, not deleted.

**From the source.** You need git and Node 24 or newer (from nodejs.org). In Terminal:

```bash
git clone https://github.com/wecankeepit/onebrowser && cd onebrowser && npx --yes pnpm@10.32.1 install --prod --frozen-lockfile && node src/main.ts
```

It prints a line to run in a second Terminal window, which opens its page already signed in. It runs while the first window is open. To open the page again, run `node scripts/open-page.mjs` in the `onebrowser` folder.

## On your computer

**Use a computer only you have an account on.** Another account on the same computer could reach the signed-in Chrome onebrowser runs, and what you type on its page. The ready download's setup looks for other accounts and asks first; starting from the source doesn't.

Its page answers on this computer only, until you turn on a way from your phone. Your settings and its key are in `~/.config/onebrowser`. The key in your settings folder is as good as sitting at the computer, so give it to no program you wouldn't let act as you. Its database, saved pages and its Chrome's sign-ins are in `~/Library/Application Support/onebrowser` on a Mac and `~/.local/share/onebrowser` on Linux.

**Removing it.** For a download, on a Mac:

```bash
bash "$HOME/Library/Application Support/onebrowser/app/current/setup.sh" uninstall
```

and on Linux:

```bash
bash "$HOME/.local/share/onebrowser/app/current/setup.sh" uninstall
```

Your data stays, and so does a version whose files you had changed. Add `--remove-data` to be asked about deleting your data too. If you run it from the source, close the window and delete the folder you cloned. That leaves your settings and data: if you want everything gone, delete the two places above too, along with Chrome's cache and any logs, in `~/Library/Caches/onebrowser` and `~/Library/Logs/onebrowser` (on Linux `~/.cache/onebrowser` and `~/.local/state/onebrowser`). That can't be undone.

## From your phone

Under "Ask from your phone too" on the computer's page, with Tailscale: your phone reaches your computer directly over your own Tailscale network; you install Tailscale on both, and the page walks you through it. Tailscale is a company with its own account and sees which devices you have.

## On websites that offer "Continue with onebrowser"

Some websites let you ask with the AI you already pay for. Your computer reaches them through [bloomwinnow](https://bloomwinnow.com), another project of ours. It's off until you turn it on, and everything else here works without it.

1. On onebrowser's own page, under "Continue with onebrowser", press **Connect to bloomwinnow**. It shows a code.
2. Sign in to bloomwinnow with a Google account, in the window the website opened or at bloomwinnow.com, and type the code there.
3. Back on onebrowser's page, press **It was me: allow**.

Your computer has to be on, with onebrowser running, to answer.

**What connecting allows.** Anyone signed in to that Google account's bloomwinnow can send this computer questions, and each uses your plan; so can whoever runs bloomwinnow or breaks into it. Questions and answers pass through its servers and could be read there. The program that answers can search the web and open public pages, and nothing else: it gets none of your files, runs no command and uses no site you're signed in to here. A setting, `programs.cloud_may_use_tools: true`, lends the programs' own tools as well, so that a question can read files and run commands on this computer. Leave it out unless that's what you want.

**Disconnecting.** Press **Disconnect** in the same place. Your computer takes nothing more from that moment, and its account at bloomwinnow is deleted. If bloomwinnow still lists the computer, unpair it there too.

Nothing calls bloomwinnow before you press Connect. If you run your own copy of it, put its address in the settings as `seats.service_page` before you press.

## What stays private

- **Nothing is sent to us.** onebrowser has no usage reporting.
- **Your sign-ins to AI programs are theirs.** onebrowser starts the program you installed and doesn't read or pass on its sign-in.
- **Your sign-ins to places stay on your computer.** You sign in yourself, in onebrowser's Chrome. For a few places it can also sign in again on its own, if you choose to put that name and password in a file on your computer.
- **What does leave your computer** is what the work needs: your question goes to the company whose program answers it, the text of the pages a routine sorts, also of pages you're signed in to, goes to the company of the program that sorts them (with OpenCode to two, OpenCode and Anthropic) or, with a Gemini key, to Google, and pages are fetched from their own sites. A service you set up later, such as bloomwinnow, phone notifications or a model with your own key, is sent what it needs.

## Changing it

It's yours, under CC0: copy it, change it, run your own. An idea for everybody comes back as a pull request to the public copy, or as an issue there. It's read; if it's good, it's made in our own source and appears with the next release. Contributions are CC0 too. Code from a pull request is never run on a computer that holds somebody's sign-ins.
