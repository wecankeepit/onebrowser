# onebrowser, the extension (card x1; called "onebrowser handoff" before 0.7.0)

A Manifest V3 extension for your Chrome. A press on its toolbar button opens onebrowser's page on this computer, signed in; where onebrowser doesn't answer, it says so. Beside that it has four jobs: handing a turn's files to the page, working a plain question on
Gemini, ChatGPT or claude.ai by itself, reading the figures on your AI account pages, and having a text read aloud on Google AI Studio. A fifth is done once at most: a look at how your history pages are built. A sixth is a trial of three days: reading your own prompts.

On onebrowser's own page on this computer (`here.js`) it looks for work as the page opens and when the page says that something waits, so that a question typed there doesn't wait for the next alarm.

## Files

When a seat turn has files, the daemon issues a one-time reference for
each; the seat driver's page code posts it to the page, this extension fetches that file from the daemon on this Mac and
sets it on the site's own file input, as the site's own upload does. No clipboard, no chooser.

- Runs only on `https://gemini.google.com`, `https://chatgpt.com` and `https://claude.ai`.
- Talks only to `http://127.0.0.1:7700` (the daemon), by a POST whose body is the reference; the daemon admits it only
  with this extension's own Origin and a reference it issued for a turn that is running.
- Reads no page text for this.
- Marks the page with `data-onebrowser="<version>"` so the runner knows it is there; answers each file in
  `data-onebrowser-attach` (`<n>:working`, then `<n>:working:<MB>` as the file moves, `<n>:set`, `<n>:refused:<reason>[:<MB>]`; reasons include `stream`, `frame_gone` and `stalled`), and counts in `data-onebrowser-cuts` (`<frames removed>,<streams broken>`).
  A file the page cuts off, by taking the frame out or by a broken stream, is asked for again from the byte held (the POST body `ref\n<from>`), up to 12 frames.
- The manifest's `key` fixes the extension id (`dcajjojoagobaejpdknhhhcfepnaacnh`), which the daemon's route checks.

## A plain question, with no AI model working the page

Off unless the daemon's config names the site (`seats.page_driver`; `docs/api.md`, "The page driver"). The daemon decides
each step; the extension carries it out.

- `worker.js`, the service worker, asks the daemon whether a turn waits, opens one tab in the background, passes the
  daemon's orders to it and closes it. It opens a new chat on the three sites, and the pages listed below, only, never touches a tab it did not open,
  never brings one to the front, and opens nothing where Chrome has no window.
- `page.js` and `markdown.js` run on the three AI sites and do nothing until the worker gives an order. They
  look at the page, turn the temporary chat on, paste the prompt, press Send once and read the reply; a turn that ends early presses the site's own stop control. They hear the worker alone, never the page.
- It hides nothing: no changed user agent, and its paste and clicks are marked as a script's (`isTrusted` false). What looks like a sign-in page, or a check, ends the turn here.
- A tab whose worker Chrome ended asks to be closed after two minutes.

- On claude.ai it also switches "Claude in Chrome" off in the tools menu before it types, and on again after, so that the answer can't drive your Chrome.

- With `seats.page_driver` naming Gemini and ChatGPT, a question on each can be worked at the same time, each in a tab of its own.

## Which account this Chrome is in to

On a computer that is paired (so that questions for these sites can come), about once a day for each AI site, before every plain question, and at your press on "Look again now", `page.js` looks at the account control the page shows anyway. The address or name there
stays in the page: what leaves it is a mark, 12 characters made from it with your own key, so that the daemon can tell "the same account as before" from
"another one" and can't tell whose it is. Nothing is clicked. The worker also tells the daemon a random name it made for this Chrome, kept in the extension's own
storage, and the extension's version. The dashboard shows it all under "Accounts in Chrome".

## Your AI account pages, with no AI model

Off unless the daemon's config says `payments.pages_code`. `account.js` runs on the hosts of the account pages in `src/payments/providers.ts` (OpenAI,
Claude's platform, Google, Nous, OpenCode, Fireworks, Mistral, fal, Brave, Exa, Tinker) and does nothing until the worker, which opens those pages by their
whole address and no other, gives an order. It first looks for anything shaped like a key; if there is one it says only how many, and no text leaves the page.
Otherwise the page's text goes to the daemon on this computer, which takes the balance, usage, plan and renewal date and lets the text go. It never clicks,
types, scrolls or changes a setting.

## A text read aloud, with no AI model

Off unless the daemon's config has `seats.speech`. `studio.js` runs on `https://aistudio.google.com/generate-speech` alone and does nothing until the worker, which opens that
page in a muted tab, gives an order: open a dialog, put the text in, press Run once, hand the audio to the daemon on this computer. It presses Run only while the page says
"No API key selected", since with a key the same button costs money. `tap.js` is the one file that runs in a page's own world: the page gives its audio
to the browser's player piece by piece, where no content script can read it, so it notes those pieces. In a tab you opened yourself it notes nothing.

## One look at the history pages

`look.js` runs on `https://chatgpt.com`, `https://claude.ai` and `https://myactivity.google.com/product/`, and does nothing until the daemon is
asked on this computer (`POST /api/prompt-look`; `docs/api.md`). It says which elements and attributes a page has, how many, and the form of
their values ("uuid", "9:99 AM"), never a prompt, a reply or a title; the daemon drops whatever isn't such a form. It opens the newest chat by one
click, scrolls a Google page once, and has no way to send, type or delete.

## Your own prompts, for three trial days

`prompts.js` runs on `https://chatgpt.com` and `https://myactivity.google.com/product/`, and does nothing until you start the trial on this computer
(`POST /api/prompt-reads`; `docs/api.md`). It gives your own prompts to the daemon on this computer, which keeps them in a folder only your account can
open. It leaves out replies and chat titles. Its one click opens a chat that is new or changed since the last read; it can't scroll, send, type or delete.

## Its permissions

`alarms` and `storage`; Chrome shows a warning for neither. `storage` keeps the random name of this Chrome (above). Chrome ends a service worker after half a minute with nothing to do, and an
alarm is the least that wakes it again: twice a minute while the driver is on, every five minutes while it's off. So a turn
waits up to half a minute to begin. What was weighed instead:

- native messaging: wakes it at once, but needs a program registered with Chrome and a permission Chrome warns about;
- a socket or a long request held open: keeps the worker awake all day, and still needs the alarm for when it falls;
- the daemon opening the tab itself (`open`, AppleScript): brings Chrome to the front or starts it, or asks for the
  right to control it, and puts the turn's reference where the page can read it;
- a push message: goes through Google's servers;
- `tabs` or `scripting`: not needed. Opening and closing one's own tab needs no permission, and the page code is in the manifest.

`externally_connectable` is there to be empty: no site and no other extension can speak to this one.

## Install

A person who installed onebrowser from a download is walked through it by a page of its own (`docs/chrome-guide.md`): onebrowser puts these files, without the two trials, into a folder
in their home folder, and keeps them up to date. The answer to a look names the version there, and the extension loads itself again, once for each version. From the source:

Once: `chrome://extensions`, Developer mode on, Load unpacked, choose this `extension/` folder. In the Chrome profile signed in to
the account whose plan the turns should use. A second one signed in to another account takes no question: the daemon tells them apart by the marks.
After a change to these files the extension loads itself again, once onebrowser runs from the changed folder (from 0.7.1 on); before that, or if the version is the same, reload it there.

`scripts/handoff-measure.mjs` runs the extension in a throwaway Chrome for Testing profile against a fixture page and the
route's own code on test ports (never the live daemon, your Chrome or a real site). `scripts/page-driver-trial.mjs` does
the same for the Gemini turn.
