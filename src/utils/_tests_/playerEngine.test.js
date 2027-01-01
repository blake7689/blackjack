import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import {
  normalizePlayer, getMe, loginPlayer, registerPlayer, updateProfile, changePassword,
  deleteMe, logoutPlayer, placeBet, settleRound, topUp, getSettings, saveSettings, getSessionStart,
  patchSettings, patchSimRun, toPlan,
} from "../playerEngine";
import { getToken, setToken, clearToken, apiGet, setUnauthorizedHandler } from "../api";

const profile = { userName: "tester", email: "t@example.com", firstName: "T", lastName: null, credits: 1000 };

let fetchMock;
const call = (i = -1) => {
  const [url, init] = fetchMock.mock.calls.at(i);
  return { url, method: init.method, body: init.body && JSON.parse(init.body), auth: init.headers.Authorization };
};
const respond = (body, status = 200) => ({ ok: status < 400, status, json: async () => body, text: async () => JSON.stringify(body) });

beforeEach(() => {
  sessionStorage.clear();
  // Token endpoints answer with a bearer token; everything else with the profile.
  fetchMock = vi.fn(async (url) => respond(url.includes("/auth/") ? { tokenType: "Bearer", accessToken: "tok-1" } : profile));
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => vi.unstubAllGlobals());

describe("profile", () => {
  it("normalizePlayer turns missing names into empty strings and credits into a number", () => {
    expect(normalizePlayer({ userName: "u", email: "e", firstName: null, credits: "12.5" }))
      .toEqual({ userName: "u", email: "e", firstName: "", lastName: "", credits: 12.5 });
  });

  it("getMe reads the signed-in player's profile with the token", async () => {
    setToken("tok-9");
    expect(await getMe()).toEqual({ ...profile, lastName: "" });
    expect(call()).toMatchObject({ method: "GET", auth: "Bearer tok-9" });
    expect(call().url).toMatch(/\/player\/me$/);
  });
});

describe("signing in", () => {
  it("loginPlayer stores the token, then loads the profile with it", async () => {
    const p = await loginPlayer({ usernameOrEmail: "tester", password: "secret1" });

    expect(call(0)).toMatchObject({ method: "POST", body: { usernameOrEmail: "tester", password: "secret1" } });
    expect(call(0).url).toMatch(/\/auth\/login$/);
    expect(getToken()).toBe("tok-1");
    expect(call(1).auth).toBe("Bearer tok-1");
    expect(p).not.toHaveProperty("password");
    expect(p.credits).toBe(1000);
  });

  it("registerPlayer never sends a balance and sends blank names as null", async () => {
    await registerPlayer({ userName: "n", email: "n@example.com", password: "secret1", firstName: "", lastName: "L", credits: 1e9 });

    expect(call(0).url).toMatch(/\/auth\/register$/);
    expect(call(0).body).toEqual({ userName: "n", email: "n@example.com", password: "secret1", firstName: null, lastName: "L" });
    expect(getToken()).toBe("tok-1");
    await registerPlayer({ userName: "m", email: "m@example.com", password: "secret1", firstName: "F", lastName: "" });
    expect(call(-2).body).toMatchObject({ firstName: "F", lastName: null });
  });

  it.each([
    ["loginPlayer", () => loginPlayer({ usernameOrEmail: "tester", password: "secret1" })],
    ["registerPlayer", () => registerPlayer({ userName: "n", email: "n@example.com", password: "secret1" })],
  ].flatMap(([name, run]) => [
    [name, "a 500", async () => respond({ message: "down" }, 500), run],
    [name, "a network error", async () => { throw new TypeError("Failed to fetch"); }, run],
  ]))("%s leaves no token when the profile load gets %s (#212)", async (_, __, fail, run) => {
    fetchMock.mockResolvedValueOnce(respond({ accessToken: "tok-1" })).mockImplementationOnce(fail);
    await expect(run()).rejects.toThrow();
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(getToken()).toBeNull();
  });

  it("logoutPlayer drops the token; deleteMe leaves it for the provider (#212)", async () => {
    setToken("tok-2");
    logoutPlayer();
    expect(getToken()).toBeNull();

    setToken("tok-3");
    fetchMock.mockResolvedValueOnce(respond(null, 204));
    await deleteMe("my-password");
    expect(call()).toMatchObject({ method: "DELETE", auth: "Bearer tok-3", body: { currentPassword: "my-password" } });
    expect(getToken()).toBe("tok-3");
  });

  it("deleteMe keeps the token when the API refuses", async () => {
    setToken("tok-4");
    fetchMock.mockResolvedValueOnce(respond({ message: "Account deletion failed.", errors: ["Incorrect password."] }, 400));
    await expect(deleteMe("wrong")).rejects.toThrow("Incorrect password.");
    expect(getToken()).toBe("tok-4");
  });
});

describe("timeouts (#75)", () => {
  // Every fetch gets one AbortSignal.timeout(ms); the list is the timeout each call asked for, in order.
  const timeouts = async (run) => {
    const spy = vi.spyOn(AbortSignal, "timeout");
    await run();
    const ms = spy.mock.calls.map(([t]) => t);
    spy.mockRestore();
    return ms;
  };

  it("session restore, login and signup wait 90 s (post and follow-up getMe), for a cold API start", async () => {
    expect(await timeouts(() => getMe(90000))).toEqual([90000]);
    expect(await timeouts(() => getMe())).toEqual([10000]); // a balance reload inside the ledger queue
    expect(await timeouts(() => loginPlayer({ usernameOrEmail: "t", password: "secret1" }))).toEqual([90000, 90000]);
    expect(await timeouts(() => registerPlayer({ userName: "n", email: "n@example.com", password: "secret1", firstName: "F", lastName: "L" }))).toEqual([90000, 90000]);
  });

  it("ledger calls and the settings load keep the 10 s default", async () => {
    expect(await timeouts(() => placeBet(10, true, "id-1"))).toEqual([10000]);
    expect(await timeouts(() => settleRound(25, "id-2"))).toEqual([10000]);
    expect(await timeouts(getSettings)).toEqual([10000]);
  });

  // Given up at 10 s, the page said "failed" for a change the waking API went on to make (#238).
  it("saving settings, the profile or a password and deleting the account wait out a cold API", async () => {
    expect(await timeouts(() => saveSettings({ v: 1 }))).toEqual([90000]);
    expect(await timeouts(() => updateProfile({ userName: "r", email: "r@example.com", firstName: "R", lastName: "" }))).toEqual([90000]);
    expect(await timeouts(() => deleteMe("secret1"))).toEqual([90000]);
    expect(await timeouts(() => patchSettings({ mode: "light" }))).toEqual([90000]);
    expect(await timeouts(() => patchSimRun("r-1", { pinned: true }))).toEqual([90000]);
    expect(await timeouts(() => getSettings(90000))).toEqual([90000]); // the read again before a first whole write (#256)
  });
});

describe("account changes", () => {
  it("updateProfile sends the profile without a password or balance", async () => {
    const p = await updateProfile({ userName: "renamed", email: "r@example.com", firstName: "R", lastName: "" });

    expect(call()).toMatchObject({ method: "PUT", body: { userName: "renamed", email: "r@example.com", firstName: "R", lastName: null } });
    expect(p.userName).toBe("tester");
    await updateProfile({ userName: "renamed", email: "r@example.com", firstName: "", lastName: "L" });
    expect(call().body).toMatchObject({ firstName: null, lastName: "L" });
  });

  it("updateProfile sends currentPassword only when given one, exactly as typed (BlackJackAPI#71)", async () => {
    const fields = { userName: "renamed", email: "r@example.com", firstName: "R", lastName: "L" };
    await updateProfile({ ...fields, currentPassword: " pass word " });
    expect(call().body).toStrictEqual({ ...fields, currentPassword: " pass word " });
    for (const currentPassword of [undefined, ""]) {
      await updateProfile({ ...fields, currentPassword });
      expect(Object.keys(call().body)).toEqual(["userName", "email", "firstName", "lastName"]);
    }
  });

  it("changePassword sends the current and the new password", async () => {
    setToken("tok-old");
    fetchMock.mockResolvedValueOnce(respond(null, 204));
    await changePassword("old-pass", "new-pass1", "tester");

    expect(call(0)).toMatchObject({ method: "PUT", body: { currentPassword: "old-pass", newPassword: "new-pass1" }, auth: "Bearer tok-old" });
    expect(call(0).url).toMatch(/\/player\/me\/password$/);
  });
});

describe("changePassword signs in again (#171)", () => {
  const gate = () => {
    let open;
    const promise = new Promise((resolve) => { open = resolve; });
    return { promise, open };
  };

  it("logs in with the new password and keeps the new token; resolves false", async () => {
    setToken("tok-old");
    fetchMock
      .mockResolvedValueOnce(respond(null, 204))
      .mockResolvedValueOnce(respond({ tokenType: "Bearer", accessToken: "tok-new" }));

    expect(await changePassword("old-pass", "new-pass1", "tester")).toBe(false);

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(call(1)).toMatchObject({ method: "POST", body: { usernameOrEmail: "tester", password: "new-pass1" } });
    expect(call(1).url).toMatch(/\/auth\/login$/);
    expect(getToken()).toBe("tok-new");
  });

  it("the PUT and the login each wait as long as a cold start", async () => {
    setToken("tok-old");
    const spy = vi.spyOn(AbortSignal, "timeout");
    fetchMock.mockResolvedValueOnce(respond(null, 204)).mockResolvedValueOnce(respond({ accessToken: "tok-new" }));
    await changePassword("old-pass", "new-pass1", "tester");
    expect(spy.mock.calls.map(([t]) => t)).toEqual([90000, 90000]);
    spy.mockRestore();
  });

  it("a failed login clears the token and resolves true, so the caller signs out", async () => {
    setToken("tok-old");
    fetchMock.mockResolvedValueOnce(respond(null, 204)).mockResolvedValueOnce(respond({ message: "down" }, 500));

    expect(await changePassword("old-pass", "new-pass1", "tester")).toBe(true);
    expect(getToken()).toBeNull();
  });

  describe("when the change's own answer is lost, the new password tells whether it was made (#238)", () => {
    const lost = [["no answer", () => Promise.reject(new TypeError("Failed to fetch"))], ["a gateway's 502", async () => respond({}, 502)]];

    it.each(lost)("%s, and it was made: signed in again, as after any change", async (_, answer) => {
      setToken("tok-old");
      fetchMock.mockImplementationOnce(answer).mockResolvedValueOnce(respond({ accessToken: "tok-new" }));
      expect(await changePassword("old-pass", "new-pass1", "tester")).toBe(false);
      expect(getToken()).toBe("tok-new");
    });

    it.each(lost)("%s, and it was not: says so and stays signed in", async (_, answer) => {
      setToken("tok-old");
      fetchMock.mockImplementationOnce(answer).mockResolvedValueOnce(respond({ message: "Invalid username/email or password." }, 401));
      await expect(changePassword("old-pass", "new-pass1", "tester")).rejects.toThrow("No response from server");
      expect(getToken()).toBe("tok-old");
    });
  });

  it("a refused password change throws, keeps the old token, and releases the gate", async () => {
    setToken("tok-old");
    fetchMock.mockResolvedValueOnce(respond({ message: "Incorrect password." }, 400));

    await expect(changePassword("wrong", "new-pass1", "tester")).rejects.toThrow("Incorrect password.");
    expect(fetchMock).toHaveBeenCalledOnce(); // no login attempt
    expect(getToken()).toBe("tok-old");
    fetchMock.mockResolvedValueOnce(respond(profile));
    await apiGet("/player/me"); // not held by a stuck gate
    expect(call().auth).toBe("Bearer tok-old");
  });

  it("signing out while the change is in flight: no login, no token", async () => {
    setToken("tok-old");
    const put = gate();
    fetchMock.mockImplementationOnce(async () => { await put.promise; return respond(null, 204); });

    const changing = changePassword("old-pass", "new-pass1", "tester");
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledOnce());
    clearToken(); // logout (or a 401) meanwhile
    put.open();

    expect(await changing).toBe(false);
    expect(fetchMock).toHaveBeenCalledOnce(); // never signed in again
    expect(getToken()).toBeNull();
  });

  it.each([
    ["succeeds", respond({ accessToken: "tok-new" })],
    ["fails", respond({ message: "down" }, 500)],
  ])("signing out during the silent re-login, which then %s: no token, resolves false (#212)", async (_, answer) => {
    setToken("tok-old");
    const login = gate();
    fetchMock.mockResolvedValueOnce(respond(null, 204)).mockImplementationOnce(async () => { await login.promise; return answer; });
    const changing = changePassword("old-pass", "new-pass1", "tester");
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    clearToken(); // logout meanwhile
    login.open();
    expect({ failed: await changing, token: getToken() }).toEqual({ failed: false, token: null });
  });

  it.each([
    ["a ledger bet", () => placeBet(10, true, "id-a")],
    ["a settings save", () => saveSettings({ v: 5 })],
  ])("a late 401 on %s is not re-sent once another account has signed in (#212)", async (_, send) => {
    setToken("tok-a");
    const held = gate();
    fetchMock.mockImplementationOnce(async () => { await held.promise; return respond({ message: "Unauthorized" }, 401); });
    const outcome = send().then(() => "resolved", (err) => err.status);
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledOnce());
    clearToken(); // A logs out
    setToken("tok-b"); // B signs in
    held.open();
    const result = await outcome;
    expect({ result, sentAs: fetchMock.mock.calls.map(([, init]) => init.headers.Authorization), token: getToken() })
      .toEqual({ result: 401, sentAs: ["Bearer tok-a"], token: "tok-b" });
  });

  // Which 401s count as a revoked session (#212): all but the one answering the swap's own silent re-login.
  describe("a 401 and the sign-out handler (#212)", () => {
    const unauthorized = vi.fn();
    const refused = respond({ message: "Unauthorized" }, 401);
    beforeEach(() => { unauthorized.mockClear(); setUnauthorizedHandler(unauthorized); setToken("tok-old"); });
    afterEach(() => setUnauthorizedHandler(() => {}));

    it("on the silent re-login: resolves true with no token, and the handler is left to the caller", async () => {
      fetchMock.mockResolvedValueOnce(respond(null, 204)).mockResolvedValueOnce(refused);
      expect(await changePassword("old-pass", "new-pass1", "tester")).toBe(true);
      expect(getToken()).toBeNull();
      expect(unauthorized).not.toHaveBeenCalled();
    });

    it.each([
      ["the password PUT", () => changePassword("old-pass", "new-pass1", "tester")],
      ["a normal log-in that carries an old stored token", () => loginPlayer({ usernameOrEmail: "tester", password: "secret1" })],
    ])("on %s: signs out and clears the token", async (_, send) => {
      fetchMock.mockResolvedValueOnce(refused);
      await expect(send()).rejects.toThrow("Unauthorized");
      expect(fetchMock).toHaveBeenCalledOnce();
      expect(unauthorized).toHaveBeenCalledOnce();
      expect(getToken()).toBeNull();
    });
  });

  it("holds other requests until the new token is stored, then sends them with it", async () => {
    setToken("tok-old");
    const put = gate();
    fetchMock
      .mockImplementationOnce(async () => { await put.promise; return respond(null, 204); })
      .mockResolvedValueOnce(respond({ accessToken: "tok-new" }));
    const changing = changePassword("old-pass", "new-pass1", "tester");
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledOnce());

    fetchMock.mockResolvedValueOnce(respond({ credits: 990 }));
    const queued = placeBet(10, false, "id-1");
    await Promise.resolve();
    expect(fetchMock).toHaveBeenCalledOnce(); // the bet is waiting
    put.open();
    await changing;
    await queued;

    expect(call(2).url).toMatch(/\/ledger\/bet$/);
    expect(call(2).auth).toBe("Bearer tok-new");
  });
});

describe("ledger", () => {
  it("placeBet and settleRound post to the ledger and return the server's balance", async () => {
    fetchMock.mockResolvedValueOnce(respond({ credits: 990, openStake: 10 }));
    expect(await placeBet(10, true, "id-1")).toEqual({ credits: 990, openStake: 10 });
    expect(call()).toMatchObject({ method: "POST", body: { amount: 10, newRound: true, requestId: "id-1" } });
    expect(call().url).toMatch(/\/ledger\/bet$/);

    fetchMock.mockResolvedValueOnce(respond({ credits: 1015, openStake: 0 }));
    expect(await settleRound(25, "id-2")).toEqual({ credits: 1015, openStake: 0 });
    expect(call().url).toMatch(/\/ledger\/settle$/);
    expect(call().body).toEqual({ payout: 25, requestId: "id-2" });
  });

  it("topUp posts the code and requestId to the ledger", async () => {
    fetchMock.mockResolvedValueOnce(respond({ credits: 10050 }));
    expect(await topUp("dummy-code-123", "id-3")).toEqual({ credits: 10050 });
    expect(call()).toMatchObject({ method: "POST", body: { code: "dummy-code-123", requestId: "id-3" } });
    expect(call().url).toMatch(/\/ledger\/topup$/);
  });
});

describe("settings", () => {
  it("getSettings reads and saveSettings replaces the signed-in player's saved settings", async () => {
    setToken("tok-9");
    fetchMock.mockResolvedValueOnce(respond({ v: 1, deckCount: 4 }));
    expect(await getSettings()).toEqual({ v: 1, deckCount: 4 });
    expect(call()).toMatchObject({ method: "GET", auth: "Bearer tok-9" });
    expect(call().url).toMatch(/\/player\/me\/settings$/);

    fetchMock.mockResolvedValueOnce(respond(null, 204));
    await saveSettings({ v: 1, deckCount: 3 });
    expect(call()).toMatchObject({ method: "PUT", body: { v: 1, deckCount: 3 }, auth: "Bearer tok-9" });
    expect(call().url).toMatch(/\/player\/me\/settings$/);
  });

  it("patchSettings and patchSimRun send only what they are given (#256)", async () => {
    setToken("tok-9");
    fetchMock.mockResolvedValueOnce(respond(null, 204));
    await patchSettings({ mode: "light" });
    expect(call()).toMatchObject({ method: "PATCH", body: { mode: "light" }, auth: "Bearer tok-9" });
    expect(call().url).toMatch(/\/player\/me\/settings$/);
    await patchSimRun("r-1", { name: "Better" });
    expect(call()).toMatchObject({ method: "PATCH", body: { name: "Better" } });
    expect(call().url).toMatch(/\/player\/me\/simruns\/r-1$/);
  });

  it("toPlan keeps updatedAt as the string the server sent, and only a string", () => {
    const stored = { id: "p-1", name: "Ladder", unit: 25, maxBet: 400, steps: "1,2", onWin: "first", onLoss: "next", atEnd: "first", count: null };
    expect(toPlan({ ...stored, updatedAt: "2026-12-31T19:13:58.4476632Z" }).updatedAt).toBe("2026-12-31T19:13:58.4476632Z");
    expect(toPlan({ ...stored, updatedAt: null })).not.toHaveProperty("updatedAt");
    expect(toPlan(stored)).not.toHaveProperty("updatedAt");
  });
});

describe("logoutPlayer and the kept strategy draft (#238)", () => {
  it("forgets the draft with the token: a deliberate sign-out leaves nothing of it", () => {
    sessionStorage.setItem("bj.strategyDraft", "{}");
    setToken("tok-2");
    logoutPlayer();
    expect(sessionStorage.getItem("bj.strategyDraft")).toBeNull();
    expect(getToken()).toBeNull();
  });

  it("deleteMe keeps it (the provider clears it through logoutPlayer after its session check)", async () => {
    sessionStorage.setItem("bj.strategyDraft", "{}");
    setToken("tok-3");
    fetchMock.mockResolvedValueOnce(respond(null, 204));
    await deleteMe("pw");
    expect(sessionStorage.getItem("bj.strategyDraft")).toBe("{}");
  });
});

describe("getSessionStart (#238)", () => {
  let key; // a new sign-in for each test: a found start is kept
  let signIns = 0;
  beforeEach(() => { signIns += 1; key = `key-${signIns}`; });
  const mine = (id, createdAt) => ({ id, shoeId: `${key}:${id}`, createdAt });
  const other = (id) => ({ id, shoeId: id % 2 ? null : "elsewhere:1", createdAt: `foreign-${id}` });
  const many = (from, n) => Array.from({ length: n }, (_, i) => other(from - i));
  // Serves `pages` by the `before` the client sends (undefined for the first); anything not listed is the end of the history.
  const serve = (pages) => {
    fetchMock.mockImplementation(async (url) => {
      const before = new URL(url, "http://api.test").searchParams.get("before") ?? "first";
      return respond(pages[before] ?? { items: [], nextBefore: null });
    });
    return () => fetchMock.mock.calls.map(([url]) => new URL(url, "http://api.test").searchParams.get("before"));
  };
  const never = () => false;

  it("is null for an empty history, after one request", async () => {
    const asked = serve({});
    expect(await getSessionStart(key, never)).toBeNull();
    expect(asked()).toEqual([null]);
  });

  it("is the oldest of this sign-in's rounds on a page", async () => {
    serve({ first: { items: [mine(9, "t9"), other(8), mine(7, "t7"), other(6)], nextBefore: null } });
    expect(await getSessionStart(key, never)).toBe("t7");
  });

  it("keeps paging past pages with none of this sign-in's rounds, to the oldest of them", async () => {
    const asked = serve({
      first: { items: [mine(500, "newest"), ...many(499, 99)], nextBefore: "400" },
      400: { items: many(400, 100), nextBefore: "300" }, // 100 foreign rounds in between
      300: { items: [...many(300, 99), mine(201, "older")], nextBefore: "200" },
      200: { items: many(200, 100), nextBefore: "100" }, // and 100 more after the last of its own
      100: { items: many(100, 50), nextBefore: null },
    });
    expect(await getSessionStart(key, never)).toBe("older");
    expect(asked()).toEqual([null, "400", "300", "200", "100"]);
  });

  it("stops at the end of the history (no nextBefore), even if a page was full", async () => {
    const asked = serve({ first: { items: many(500, 100), nextBefore: null } });
    expect(await getSessionStart(key, never)).toBeNull();
    expect(asked()).toHaveLength(1);
  });

  it("stops after 10 pages and answers with the oldest of its rounds seen so far", async () => {
    const pages = { first: { items: [mine(1000, "seen")], nextBefore: "p1" } };
    for (let i = 1; i <= 12; i += 1) pages[`p${i}`] = { items: i === 11 ? [mine(5, "too old")] : many(900 - i, 3), nextBefore: `p${i + 1}` };
    const asked = serve(pages);
    expect(await getSessionStart(key, never)).toBe("seen");
    expect(asked()).toHaveLength(10);
    expect(asked().at(-1)).toBe("p9");
  });

  // History has no limit (#252), so a sitting past 1,000 rounds is followed to its start.
  it("goes on past 10 pages while the last one still held a round of its own", async () => {
    const pages = { first: { items: [mine(2000, "newest")], nextBefore: 1900 } };
    for (let i = 1; i <= 14; i += 1) {
      const top = 2000 - 100 * i;
      pages[top] = { items: i <= 12 ? [mine(top - 1, `t${i}`)] : many(top - 1, 3), nextBefore: top - 100 };
    }
    const asked = serve(pages);
    expect(await getSessionStart(key, never)).toBe("t12");
    expect(asked()).toHaveLength(14); // pages 11 to 13 held its rounds or followed one that did; the first without stops it
  });

  it.each([["stays", 900], ["goes back up", 950]])("stops past 10 pages when the cursor %s, rather than loop", async (_, stuck) => {
    const pages = { first: { items: [mine(2000, "newest")], nextBefore: 1900 } };
    for (let top = 1900; top > 900; top -= 100) pages[top] = { items: [mine(top - 1, `t${top}`)], nextBefore: top - 100 };
    pages[900] = { items: [mine(899, "last")], nextBefore: stuck };
    pages[950] = { items: [mine(949, "again")], nextBefore: 900 };
    const asked = serve(pages);
    await getSessionStart(key, never);
    expect(asked().length).toBeLessThanOrEqual(12);
  });

  it("is null when none of the 10 pages has a round of its own", async () => {
    const pages = { first: { items: many(1000, 3), nextBefore: "p1" } };
    for (let i = 1; i <= 12; i += 1) pages[`p${i}`] = { items: many(900 - i, 3), nextBefore: `p${i + 1}` };
    const asked = serve(pages);
    expect(await getSessionStart(key, never)).toBeNull();
    expect(asked()).toHaveLength(10);
  });

  it("stops paging once nobody wants the answer, keeping what it has", async () => {
    let stale = false;
    const asked = serve({
      first: { items: [mine(9, "t9")], nextBefore: "5" },
      5: { items: [mine(4, "t4")], nextBefore: "1" },
    });
    fetchMock.mockImplementationOnce(async () => { stale = true; return respond({ items: [mine(9, "t9")], nextBefore: "5" }); });
    expect(await getSessionStart(key, () => stale)).toBe("t9");
    expect(asked()).toHaveLength(1);
  });

  describe("asked again", () => {
    const start = () => serve({ first: { items: [mine(9, "t9"), mine(7, "t7")], nextBefore: "5" }, 5: { items: [mine(4, "t4")], nextBefore: null } });

    it("answers a found start without searching the history again", async () => {
      const asked = start();
      expect(await getSessionStart(key, never)).toBe("t4");
      expect(await getSessionStart(key, never)).toBe("t4");
      expect(asked()).toHaveLength(2);
    });

    it("searches again for another sign-in, and while this one has no round yet", async () => {
      const asked = start();
      await getSessionStart(key, never);
      expect(await getSessionStart("someone-else", never)).toBeNull();
      expect(await getSessionStart("someone-else", never)).toBeNull();
      expect(asked()).toHaveLength(6);
    });

    it("searches again after a search nobody waited for: what it has may not be the oldest", async () => {
      start();
      expect(await getSessionStart(key, () => true)).toBe("t7");
      expect(await getSessionStart(key, never)).toBe("t4");
    });
  });
});

describe("a sign-in the server took but whose profile was not read (#256)", () => {
  const signup = () => registerPlayer({ userName: "n", email: "n@example.com", password: "secret1" });

  it("is marked accepted: a new account exists", async () => {
    fetchMock.mockImplementation(async (url) => (url.includes("/auth/") ? respond({ accessToken: "tok-1" }) : respond({ message: "down" }, 503)));
    await expect(signup()).rejects.toMatchObject({ accepted: true, status: 503 });
  });

  it("a refused sign-up is not", async () => {
    fetchMock.mockImplementation(async () => respond({ message: "Username 'n' is already taken." }, 400));
    await expect(signup()).rejects.not.toHaveProperty("accepted");
  });
});
