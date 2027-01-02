// Card pictures (#260). The whole deck is loaded ahead once the table is up, so a card that turns over needs no request, and what was loaded says
// nothing about what was dealt. Until a picture is there the card shows its corner as text (`cornerOf`; FlyCard draws it under the picture).
import { buildDeck } from "./cards";
import { retryWait } from "./retryWait";

const AT_ONCE = 4; // a few at a time, so the API calls and a card just dealt are not queued behind the whole deck
const RETRIES = 6; // after 1, 2, 4, 8, 16 and 30 s; after that only when the browser is back online

export const cardSrc = ({ rank, suit }) => `/cards/${rank}_of_${suit}.webp`;

const LETTERS = { jack: "J", queen: "Q", king: "K", ace: "A" };
const MARKS = { hearts: "\u2665", diamonds: "\u2666", clubs: "\u2663", spades: "\u2660" };
export const cornerOf = ({ rank, suit }) => ({ rank: LETTERS[rank] ?? rank, mark: MARKS[suit], className: suit === "hearts" || suit === "diamonds" ? "cf-idx red" : "cf-idx" });

const kept = new Map(); // src -> Image, held for the life of the page
const lost = new Set(); // out of retries
const queue = []; // [src, retries so far]
let loading = 0;
let started = false;

// A card already on the table whose own picture failed gets it now. The attribute is taken off first: WebKit ignores a src set to the value it has.
function show(src) {
  document.querySelectorAll(`.cf img[data-lost][src="${src}"]`).forEach((img) => {
    delete img.dataset.lost;
    img.removeAttribute("src");
    img.setAttribute("src", src);
  });
}

function pump() {
  while (loading < AT_ONCE && queue.length) {
    const [src, retries] = queue.shift();
    const img = new Image();
    const done = () => { loading -= 1; pump(); };
    img.onload = () => { show(src); done(); };
    img.onerror = () => {
      if (retries < RETRIES) setTimeout(want, retryWait(retries), src, retries + 1);
      else lost.add(src);
      done();
    };
    loading += 1;
    img.src = src;
    kept.set(src, img);
  }
}

function want(src, retries = 0) {
  queue.push([src, retries]);
  pump();
}

// Once per page load, however often the table mounts.
export function preloadCards() {
  if (started) return;
  started = true;
  window.addEventListener("online", () => { const again = [...lost]; lost.clear(); again.forEach((src) => want(src)); });
  buildDeck().forEach((card) => want(cardSrc(card)));
}
