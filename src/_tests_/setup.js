import { afterEach } from "vitest";
import { cleanup } from "@testing-library/react";
import { resetCardStage } from "../utils/cardAnimation";

// jsdom 31.3 added matchMedia, answering for a 1024x768 window (the landscape layout): every test starts without it and stubs its own.
delete globalThis.matchMedia;

// Vitest globals are off, so Testing Library cannot register its own cleanup.
afterEach(() => {
  cleanup();
  if (typeof localStorage !== "undefined") localStorage.clear(); // the saved look (bj.look) must not leak between tests
  if (typeof sessionStorage !== "undefined") sessionStorage.clear(); // nor the kept ledger calls (bj.owed, #260) or the token
  resetCardStage();
  animations.length = 0;
  vibrations.length = 0;
  scrolls.length = 0;
});

// jsdom has no Web Animations API: a stub that records each animation and lets a test finish it (`anim.onfinish()`).
export const animations = [];
export const scrolls = [];
if (typeof Element !== "undefined") { // node-environment tests (scripts/*.test.js) have no DOM
Element.prototype.animate = function animate(frames, options) {
  const anim = { el: this, frames, options, onfinish: null, cancel() { this.cancelled = true; }, finish() {} };
  animations.push(anim);
  return anim;
};
Element.prototype.getAnimations = () => [];
Element.prototype.scrollIntoView = function scrollIntoView(options) { scrolls.push({ el: this, options }); }; // jsdom has none (Settings scrolls an opened section into view)
}

// jsdom has no Web Audio or vibration (#86): a stub context whose nodes accept every call and whose decodeAudioData answers a 1 s buffer, a fetch that
// answers the /sounds/ files (any other URL goes to the real fetch), and a recording navigator.vibrate.
export const vibrations = [];
globalThis.AudioContext = class {
  constructor() { this.currentTime = 0; this.state = "running"; this.destination = {}; }
  resume() { this.state = "running"; }
  decodeAudioData() { return Promise.resolve({ duration: 1 }); }
  createGain() { return { gain: { setValueAtTime() {}, linearRampToValueAtTime() {} }, connect() {} }; }
  createBufferSource() { return { connect() {}, start() {} }; }
};
const realFetch = globalThis.fetch;
globalThis.fetch = (url, ...rest) => (String(url).startsWith("/sounds/") ? Promise.resolve({ ok: true, arrayBuffer: () => Promise.resolve(new ArrayBuffer(8)) }) : realFetch(url, ...rest));
if (typeof navigator !== "undefined") navigator.vibrate = (pattern) => { vibrations.push(pattern); return true; };
