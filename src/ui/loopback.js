/**
 * The dashboard's pages live at one of this computer's two names, because the one-time code is traded only at 127.0.0.1 (api/sign-in.ts) and a key is kept
 * by the address it was saved at: a page opened as `localhost` goes there, with its port, path, query and the part after #. The browser's own address
 * decides, and not the daemon: a proxy on this computer can call the daemon as `localhost` for a visitor somewhere else, whose address is another.
 *
 * A plain script that every page with the box for the key loads first, so that nothing on the page left behind reads the code or asks the daemon.
 */
(() => {
  if (location.hostname !== "localhost") return;
  window.onebrowserLeaving = true;
  window.fetch = () => new Promise(() => {});
  location.replace(`${location.protocol}//127.0.0.1${location.port ? `:${location.port}` : ""}${location.pathname}${location.search}${location.hash}`);
})();
