// The URL of a stored picture or file. A Data path goes through the server's route prefix; a full URL (S3 bucket, The Forge
// asset library, an external host, data:, blob:, //host) is returned as it is: foundry.utils.getRoute() would turn
// "https://..." into the path "/https://..." on this server.
const FULL_URL = /^(?:[a-z][a-z0-9+.-]*:|\/\/)/i;

export function routeUrl(path) {
  const s = String(path ?? "");
  return FULL_URL.test(s) ? s : globalThis.foundry?.utils?.getRoute?.(s) ?? s;
}
