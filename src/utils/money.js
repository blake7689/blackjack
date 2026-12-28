// Play money as the table shows it: whole units plain, cents (6:5 pays 2.2x) with two places. Amounts are 1:1 in every currency, only the symbol changes (L2-2). //
const SYMBOLS = { USD: "$", GBP: "£", EUR: "€" };
const EURO_AREA = new Set(["AT", "BE", "BG", "HR", "CY", "EE", "FI", "FR", "DE", "GR", "IE", "IT", "LV", "LT", "LU", "MT", "NL", "PT", "SK", "SI", "ES", "MC", "AD", "SM", "VA", "ME"]);

const UK_ZONES = new Set(["Europe/London", "Europe/Belfast", "Europe/Jersey", "Europe/Guernsey", "Europe/Isle_of_Man", "GB", "GB-Eire"]);
const EURO_ZONES = new Set([
  "Europe/Vienna", "Europe/Brussels", "Europe/Zagreb", "Europe/Nicosia", "Asia/Nicosia", "Asia/Famagusta", "Europe/Tallinn", "Europe/Helsinki", "Europe/Mariehamn",
  "Europe/Paris", "Europe/Berlin", "Europe/Busingen", "Europe/Athens", "Europe/Dublin", "Europe/Rome", "Europe/Riga", "Europe/Vilnius", "Europe/Luxembourg",
  "Europe/Malta", "Europe/Amsterdam", "Europe/Lisbon", "Atlantic/Azores", "Atlantic/Madeira", "Europe/Bratislava", "Europe/Ljubljana", "Europe/Madrid",
  "Africa/Ceuta", "Atlantic/Canary", "Europe/Sofia", "Europe/Monaco", "Europe/Andorra", "Europe/San_Marino", "Europe/Vatican", "Europe/Podgorica",
  "America/Martinique", "America/Guadeloupe", "America/Cayenne", "America/St_Barthelemy", "America/Marigot", "America/Miquelon", "Indian/Reunion", "Indian/Mayotte",
]);
const NO_PLACE = /^(UTC$|GMT$|Etc\/|[+-])/; // a zone like these (or none) says nothing about where the device is

// The currency a `currency` setting means: "USD", "GBP" or "EUR" as saved. For "auto" the device's time zone decides (#252): a UK zone pounds, a euro
// area zone euros, any other place dollars. A zone that names no place leaves it to the language region (GB, the euro area, else dollars). //
export function currencyFor(setting, language = navigator.language, timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone) {
  if (setting !== "auto") return setting;
  if (UK_ZONES.has(timeZone)) return "GBP";
  if (EURO_ZONES.has(timeZone)) return "EUR";
  if (timeZone && !NO_PLACE.test(timeZone)) return "USD";
  let region;
  try { region = new Intl.Locale(language).maximize().region; } catch { /* an unreadable language tag: dollars */ }
  return region === "GB" ? "GBP" : EURO_AREA.has(region) ? "EUR" : "USD";
}

// The symbol in use: set once per settings change by GameProvider (like setSoundPrefs), so `money` stays a plain function of the amount.
let symbol = SYMBOLS[currencyFor("auto")];
export const setCurrency = (setting) => { symbol = SYMBOLS[currencyFor(setting)]; };
export const symbolOf = (setting) => SYMBOLS[currencyFor(setting)]; // what a setting would show, for Settings' summary

export const money = (n) => `${symbol}${Math.abs(n).toLocaleString("en-US", { minimumFractionDigits: Number.isInteger(n) ? 0 : 2, maximumFractionDigits: 2 })}`;
export const signed = (n) => (n > 0 ? "+" : n < 0 ? "-" : "") + money(n);
