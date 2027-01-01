const API_BASE = import.meta.env.VITE_API_URL;
const TOKEN_KEY = "bj.token";
const REQUEST_TIMEOUT_MS = 10000;
// Sign-in, sign-up and the session restore wait out a cold API start (~30 s) instead of failing at 10 s (#75).
export const COLD_START_TIMEOUT_MS = 90000;

// The bearer token lives in sessionStorage so a page refresh keeps you signed in (ADR-0002).
// Storage can be unavailable (private mode, blocked site data) or full; then the token is kept here, until the page goes (#238).
let unstored = null;
export function getToken() {
  if (unstored) return unstored;
  try { return sessionStorage.getItem(TOKEN_KEY); } catch { return null; }
}

export function setToken(token) {
  unstored = null;
  try { sessionStorage.setItem(TOKEN_KEY, token); } catch { unstored = token; }
}

// Sign-outs so far: a request must not be re-sent once one has happened, because the token may be another account's (#212).
let signOuts = 0;
export function clearToken() {
  signOuts += 1;
  unstored = null;
  try { sessionStorage.removeItem(TOKEN_KEY); } catch { /* nothing stored */ }
}

// What the player reads when no answer came: every browser words that its own way (#238). It carries no `status`, so callers know the outcome is unknown;
// a gateway's error page has the same words with its status (`request` below).
export const NO_ANSWER = "No response from server. It may be paused; try again in a minute.";
const unanswered = (cause) => { throw new Error(NO_ANSWER, { cause }); };

let onUnauthorized = () => {};
// Called when a signed-in request gets 401 (expired, revoked or missing token), after the token is cleared.
export function setUnauthorizedHandler(handler) {
  onUnauthorized = handler;
}

// A password change revokes the caller's token (#171); the swap gets a new one. While it runs, every other request
// waits here, so none goes out with the old token. Only the swap's own calls pass `ungated`.
let swap = null;
export async function swapToken(run) {
  let release;
  swap = new Promise((resolve) => { release = resolve; });
  try { return await run(); } finally { swap = null; release(); }
}

async function request(method, url, body, timeout = REQUEST_TIMEOUT_MS, ungated = false, retried = false) {
  // Waits only while a swap runs: otherwise the token is read and the request sent at once, so Log out's last settle goes out before the token is cleared (#256).
  if (!ungated && swap) await swap;
  const token = getToken();
  const session = signOuts;
  const res = await fetch(`${API_BASE}${url}`, {
    method,
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(timeout), // a request with no answer fails instead of hanging
  }).catch(unanswered);
  if (!res.ok) {
    // A request without a token (gone from the storage while the player was signed in) signs out too, or the table plays on without the server (#238);
    // a guest's refused sign-in or sign-up does not.
    // A 401 from the swap's own silent re-login (it carries the old token) is a refused login, not a revoked session: changePassword handles it.
    if (res.status === 401 && (token || !url.startsWith("/auth/")) && !(ungated && url === "/auth/login")) {
      // Sent with the old token while a swap ran (or finished): wait for it and retry once with the new token. Without a token it is never sent
      // again: the new one may be another player's.
      if (token && !ungated && !retried && (swap || getToken() !== token)) {
        await swap;
        const fresh = getToken();
        if (signOuts === session && fresh && fresh !== token) return request(method, url, body, timeout, ungated, true);
      }
      if (getToken() === token) {
        clearToken();
        onUnauthorized();
      }
    }
    const txt = await res.text().catch(unanswered);
    // err.status tells callers a definite refusal (4xx) from a network failure, which has none.
    // retryAfter (429 only): the lockout's whole seconds, as the server sent it.
    // reason, current (a 409 on a save that named the version it changes, #256): why, and what is stored now.
    const answer = parsed(txt);
    throw Object.assign(new Error(errorMessage(answer) || NO_ANSWER), {
      status: res.status,
      ...(answer?.reason && { reason: answer.reason, current: answer.current }),
      ...(res.status === 429 && { retryAfter: res.headers.get("Retry-After") }),
    });
  }
  return res.status === 204 ? null : res.json().catch(unanswered);
}

// API errors are JSON ({ message, errors }); show the specific errors when there are any. Anything else (a gateway's HTML page) is not the API
// answering, and its text is never shown.
function parsed(text) {
  try { return JSON.parse(text); } catch { return undefined; }
}

function errorMessage(body) {
  const details = Array.isArray(body?.errors) ? body.errors.flatMap((e) => (typeof e === "string" ? [e] : e?.errors ?? [])) : [];
  return details.length ? details.join(" ") : body?.message;
}

// The default 10 s suits the ledger (an unknown outcome is retried); pass a longer timeout where the API may be waking up.
export const apiGet = (url, timeout) => request("GET", url, undefined, timeout);
export const apiPost = (url, body, timeout, ungated) => request("POST", url, body, timeout, ungated);
export const apiPut = (url, body, ungated, timeout) => request("PUT", url, body, timeout, ungated);
export const apiPatch = (url, body, timeout) => request("PATCH", url, body, timeout);
export const apiDelete = (url, body, timeout) => request("DELETE", url, body, timeout);
