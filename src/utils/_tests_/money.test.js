import { describe, it, expect, afterEach, vi } from "vitest";
import { currencyFor, money, setCurrency, signed, symbolOf } from "../money";

// Play money shows in the player's currency (L2-2): the amounts are 1:1, only the symbol changes; "auto" follows the device's time zone, then its
// language (#252). The unit tests run with TZ=UTC (vite.config.js), a zone that names no place.
afterEach(() => { setCurrency("USD"); vi.unstubAllGlobals(); });

describe("currencyFor", () => {
  it("a chosen currency is used as it is, whatever the language", () => {
    expect(currencyFor("USD", "en-GB")).toBe("USD");
    expect(currencyFor("GBP", "de-DE")).toBe("GBP");
    expect(currencyFor("EUR", "en-US")).toBe("EUR");
  });

  it("auto: Great Britain is pounds, the euro area is euros, anything else is dollars", () => {
    expect(currencyFor("auto", "en-GB")).toBe("GBP");
    expect(currencyFor("auto", "en-US")).toBe("USD");
    expect(currencyFor("auto", "de-DE")).toBe("EUR");
    expect(currencyFor("auto", "en-IE")).toBe("EUR");
    expect(currencyFor("auto", "pt-PT")).toBe("EUR");
    expect(currencyFor("auto", "ja-JP")).toBe("USD");
    expect(currencyFor("auto", "en-AU")).toBe("USD");
  });

  it("auto: a language with no region is read for its likeliest one, and one that cannot be read is dollars", () => {
    expect(currencyFor("auto", "fr")).toBe("EUR");
    expect(currencyFor("auto", "en")).toBe("USD");
    expect(currencyFor("auto", "")).toBe("USD");
    expect(currencyFor("auto", "not a language")).toBe("USD");
  });

  it("auto reads the device's own language when none is given", () => {
    vi.stubGlobal("navigator", { language: "en-GB" });
    expect(currencyFor("auto")).toBe("GBP");
  });
});

describe("currencyFor: the time zone decides first (#252)", () => {
  const zone = (timeZone, language = "en-US") => currencyFor("auto", language, timeZone);

  it.each(["Europe/London", "Europe/Belfast", "Europe/Jersey", "Europe/Guernsey", "Europe/Isle_of_Man", "GB", "GB-Eire"])("%s is pounds, whatever the language", (tz) => {
    expect([zone(tz, "en-US"), zone(tz, "de-DE")]).toEqual(["GBP", "GBP"]);
  });

  it.each([
    "Europe/Vienna", "Europe/Brussels", "Europe/Zagreb", "Europe/Nicosia", "Asia/Nicosia", "Asia/Famagusta", "Europe/Tallinn", "Europe/Helsinki", "Europe/Mariehamn",
    "Europe/Paris", "Europe/Berlin", "Europe/Busingen", "Europe/Athens", "Europe/Dublin", "Europe/Rome", "Europe/Riga", "Europe/Vilnius", "Europe/Luxembourg",
    "Europe/Malta", "Europe/Amsterdam", "Europe/Lisbon", "Atlantic/Azores", "Atlantic/Madeira", "Europe/Bratislava", "Europe/Ljubljana", "Europe/Madrid",
    "Africa/Ceuta", "Atlantic/Canary", "Europe/Sofia", "Europe/Monaco", "Europe/Andorra", "Europe/San_Marino", "Europe/Vatican", "Europe/Podgorica",
    "America/Martinique", "America/Guadeloupe", "America/Cayenne", "America/St_Barthelemy", "America/Marigot", "America/Miquelon", "Indian/Reunion", "Indian/Mayotte",
  ])("%s is euros, whatever the language", (tz) => {
    expect([zone(tz, "en-US"), zone(tz, "en-GB")]).toEqual(["EUR", "EUR"]);
  });

  it.each(["America/New_York", "Europe/Zurich", "Europe/Stockholm", "Asia/Tokyo", "Australia/Sydney", "Europe/Belgrade"])("%s, any other place, is dollars even in a British or German language", (tz) => {
    expect([zone(tz, "en-GB"), zone(tz, "de-DE")]).toEqual(["USD", "USD"]);
  });

  it.each(["", "UTC", "GMT", "Etc/UTC", "Etc/GMT+1", "Etc/Unknown", "+01:00", "-05:00"])("a zone that names no place (%j) leaves it to the language", (tz) => {
    expect([zone(tz, "en-GB"), zone(tz, "de-DE"), zone(tz, "en-US")]).toEqual(["GBP", "EUR", "USD"]);
  });

  it.each(["bg-BG", "fr-MC", "ca-AD", "it-SM", "it-VA", "sr-ME"])("the language %s is euros when the zone says nothing", (language) => {
    expect(currencyFor("auto", language, "UTC")).toBe("EUR");
  });

  it("a currency picked by hand wins over the zone", () => {
    expect(currencyFor("USD", "en-GB", "Europe/London")).toBe("USD");
    expect(currencyFor("GBP", "en-US", "Europe/Paris")).toBe("GBP");
    expect(currencyFor("EUR", "en-US", "Europe/London")).toBe("EUR");
  });

  it("reads the device's own time zone when none is given", () => {
    const resolved = vi.spyOn(Intl.DateTimeFormat.prototype, "resolvedOptions").mockReturnValue({ timeZone: "Europe/London" });
    expect(currencyFor("auto", "en-US")).toBe("GBP");
    setCurrency("auto");
    expect(money(5)).toBe("£5");
    resolved.mockReturnValue({ timeZone: "Europe/Paris" });
    expect(symbolOf("auto")).toBe("€");
    resolved.mockRestore();
  });

  it("falls to the language when the device reports no zone", () => {
    const resolved = vi.spyOn(Intl.DateTimeFormat.prototype, "resolvedOptions").mockReturnValue({});
    expect(currencyFor("auto", "en-GB")).toBe("GBP");
    resolved.mockRestore();
  });
});

describe("money and signed", () => {
  it("show the symbol of the current currency and nothing else changes", () => {
    expect(money(10)).toBe("$10");
    expect(money(1234.5)).toBe("$1,234.50");
    setCurrency("GBP");
    expect([money(10), money(2.2), money(-25), money(0)]).toEqual(["£10", "£2.20", "£25", "£0"]);
    expect([signed(10), signed(-2.2), signed(0)]).toEqual(["+£10", "-£2.20", "£0"]);
    setCurrency("EUR");
    expect(money(1234.5)).toBe("€1,234.50");
  });

  it("auto follows the language at the time it is set", () => {
    vi.stubGlobal("navigator", { language: "de-DE" });
    setCurrency("auto");
    expect(money(5)).toBe("€5");
    vi.stubGlobal("navigator", { language: "en-US" });
    setCurrency("auto");
    expect(money(5)).toBe("$5");
  });

  it("symbolOf says what a setting would show, without changing the current one", () => {
    expect([symbolOf("USD"), symbolOf("GBP"), symbolOf("EUR")]).toEqual(["$", "£", "€"]);
    expect(symbolOf("auto")).toBe("$"); // jsdom's language is en-US
    expect(money(1)).toBe("$1");
  });
});
