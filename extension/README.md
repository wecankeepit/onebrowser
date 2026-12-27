# onebrowser handoff (card x1)

A Manifest V3 extension for your Chrome. When a seat turn has files, the daemon issues a one-time reference for
each; the seat driver's page code posts it to the page, this extension fetches that file from the daemon on this Mac and
sets it on the site's own file input, as the site's own upload does. No clipboard, no chooser.

- Runs only on `https://gemini.google.com`, `https://chatgpt.com` and `https://claude.ai`.
- Talks only to `http://127.0.0.1:7700` (the daemon), by a POST whose body is the reference; the daemon admits it only
  with this extension's own Origin and a reference it issued for a turn that is running.
- Asks for no api permission (no cookies, tabs, history, debugger, scripting or web request); reads no page text.
- Marks the page with `data-onebrowser="<version>"` so the runner knows it is there; answers each file in
  `data-onebrowser-attach` (`<n>:working`, then `<n>:working:<MB>` as the file moves, `<n>:set`, `<n>:refused:<reason>[:<MB>]`; reasons include `stream`, `frame_gone` and `stalled`), and counts in `data-onebrowser-cuts` (`<frames removed>,<streams broken>`).
  A file the page cuts off, by taking the frame out or by a broken stream, is asked for again from the byte held (the POST body `ref\n<from>`), up to 12 frames.
- The manifest's `key` fixes the extension id (`dcajjojoagobaejpdknhhhcfepnaacnh`), which the daemon's route checks.

Install (once): `chrome://extensions`, Developer mode on, Load unpacked, choose this `extension/` folder.
After a change to these files, reload the extension there.

`scripts/handoff-measure.mjs` runs the extension in a throwaway Chrome for Testing profile against a fixture page and the
route's own code on test ports (never the live daemon, your Chrome or a real site).
