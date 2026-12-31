// onebrowser: the audio Google AI Studio's speech page made, taken as the page plays it (src/seats/speech.ts in the daemon).
//
// The page holds its audio nowhere a content script can read: it hands it piece by piece to the browser's own player. So this one file runs in the page's own
// world, on that page alone, and keeps a list of the pieces. It does nothing until studio.js, in the tab the worker opened, hands it a port: in a tab the
// person opened, the page's calls go straight through. It never clicks, reads no text and calls nothing.
(() => {
  let port = null;
  let made = [];
  let played = [];
  const say = () => port.postMessage({ made: total(made), played: total(played) });
  const total = (list) => list.reduce((sum, b) => sum + b.duration, 0);

  const make = BaseAudioContext.prototype.createBuffer;
  BaseAudioContext.prototype.createBuffer = function (...args) {
    const buffer = make.apply(this, args);
    if (port) {
      made.push(buffer);
      say();
    }
    return buffer;
  };
  const start = AudioBufferSourceNode.prototype.start;
  AudioBufferSourceNode.prototype.start = function (...args) {
    // The same piece again is a replay.
    if (port && this.buffer && !played.includes(this.buffer)) {
      played.push(this.buffer);
      say();
    }
    return start.apply(this, args);
  };

  const join = (list) => {
    const parts = list.map((b) => b.getChannelData(0));
    const all = new Float32Array(parts.reduce((n, p) => n + p.length, 0));
    let at = 0;
    for (const p of parts) (all.set(p, at), (at += p.length));
    return all;
  };
  addEventListener("message", (event) => {
    if (port || event.source !== window || event.data !== "onebrowser-tap" || !event.ports[0]) return;
    port = event.ports[0];
    port.onmessage = ({ data }) => {
      const list = data === "made" ? made : data === "played" ? played : null;
      if (!list) return;
      const rates = new Set(list.map((b) => b.sampleRate));
      const pcm = rates.size === 1 ? join(list) : new Float32Array(0);
      port.postMessage({ pcm, rate: rates.size === 1 ? [...rates][0] : 0 }, [pcm.buffer]);
      made = [];
      played = [];
    };
    say();
  });
})();
