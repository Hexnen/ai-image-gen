// moinen-assets: the window's words (a vendored library cannot add keys to its modules' lang files). Polish and English;
// t(lang, key, vars) falls back to English, then to the key.
const STR = {
  pl: {
    title: "Zasoby",
    intro: "Duże pliki modeli, które ładuje tylko przeglądarka MG: raz ze źródła, potem z trwałej pamięci podręcznej tej przeglądarki (sprawdzanej sumami sha256). Gracze i tablet nic nie pobierają.",
    insecure: "Ta strona nie jest bezpieczna (http:// spoza localhost): przeglądarka nie daje tu pamięci podręcznej ani sum kontrolnych.",
    none: "Żaden aktywny moduł nie zgłosił zasobów.",
    module: "Moduł", kind: "Rodzaj", size: "Rozmiar", licence: "Licencja", source: "Źródło", browser: "Ta przeglądarka",
    "source.server": "plik już na serwerze Foundry ({path})",
    "source.remote": "internet: {host} (rewizja {revision})",
    "reach.true": "dostępne", "reach.false": "BRAK na serwerze", "reach.null": "",
    "browser.cached": "{cached} z {blobs} części w pamięci podręcznej ({mb})",
    "browser.memory": "w pamięci strony",
    persisted: "Pamięć trwała: {state}.", "persisted.true": "tak", "persisted.false": "nie (przeglądarka może ją wyczyścić przy braku miejsca)", "persisted.null": "nieznana",
    usage: "Zajęte przez ten origin: {used} z {quota}.",
    load: "Pobierz do przeglądarki",
    prune: "Usuń stare wersje z przeglądarki",
    refresh: "Odśwież",
    "confirm.title": "Pobieranie modelu",
    "confirm.body": "Pobrać {mb} z <b>{host}</b> do pamięci podręcznej tej przeglądarki? To jednorazowe na tę przeglądarkę.",
    "stage.cache": "czytam pamięć podręczną…", "stage.wait": "czekam na inną kartę, która pobiera ten zasób…", "stage.download": "pobieram…",
    "done.load": "W przeglądarce: {mb}.",
    "done.prune": "Usunięto {n} nieużywanych części.",
    failed: "Nie udało się: {why}",
    stats: "Ta strona: z pamięci {memory}, z cache {cache}, z serwera {server}, z internetu {remote}; odrzucone wpisy cache {rejected}, ponowienia {retries}"
  },
  en: {
    title: "Assets",
    intro: "Big model files only the GM's browser loads: once from their source, then from this browser's persistent cache (checked with sha256). Players and the tablet download nothing.",
    insecure: "This page is not secure (http:// other than localhost): the browser gives it no cache and no checksums.",
    none: "No active module registered assets.",
    module: "Module", kind: "Kind", size: "Size", licence: "Licence", source: "Source", browser: "This browser",
    "source.server": "a file already on the Foundry server ({path})",
    "source.remote": "internet: {host} (revision {revision})",
    "reach.true": "reachable", "reach.false": "MISSING on the server", "reach.null": "",
    "browser.cached": "{cached} of {blobs} parts cached ({mb})",
    "browser.memory": "in page memory",
    persisted: "Persistent storage: {state}.", "persisted.true": "yes", "persisted.false": "no (the browser may clear it when space runs low)", "persisted.null": "unknown",
    usage: "Used by this origin: {used} of {quota}.",
    load: "Download to this browser",
    prune: "Remove old versions from this browser",
    refresh: "Refresh",
    "confirm.title": "Model download",
    "confirm.body": "Download {mb} from <b>{host}</b> into this browser's cache? This happens once per browser.",
    "stage.cache": "reading the cache…", "stage.wait": "waiting for another tab that downloads this asset…", "stage.download": "downloading…",
    "done.load": "In this browser: {mb}.",
    "done.prune": "Removed {n} unused parts.",
    failed: "Failed: {why}",
    stats: "This page: from memory {memory}, cache {cache}, server {server}, internet {remote}; rejected cache entries {rejected}, retries {retries}"
  }
};

export function t(lang, key, vars = {}) {
  const s = STR[String(lang).slice(0, 2)]?.[key] ?? STR.en[key] ?? key;
  return s.replace(/\{(\w+)\}/g, (m, k) => (k in vars ? String(vars[k]) : m));
}
export const LANGS = Object.freeze(Object.keys(STR));
export const keysOf = (lang) => Object.keys(STR[lang] ?? {});
