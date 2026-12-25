/**
 * Where passkeys work (ADR-0054). A passkey belongs to one host name (the "RP ID")
 * and is used from one exact web address (the origin). Both come from
 * configuration, never from a request's Host header.
 */
export type Passkeys = { on: true; origin: string; rpId: string } | { on: false; why: string };

const LOCAL = (host: string) => host === "localhost" || host.endsWith(".localhost");
const IP = (host: string) => host.startsWith("[") || /^\d{1,3}(\.\d{1,3}){3}$/.test(host);

/**
 * `address`: the address people type. `rpId`: only if set in configuration. Throws if
 * the two do not fit; answers `on: false` where a browser would not allow passkeys at all.
 */
export function passkeys(address: string, rpId?: string): Passkeys {
  let url: URL;
  try {
    url = new URL(address);
  } catch {
    throw new Error(`passkeys: ${address} is not a web address`);
  }
  const host = url.hostname.toLowerCase();
  const id = rpId?.trim().toLowerCase();
  if (id !== undefined && id !== "") {
    const fits = id === host || (host.endsWith(`.${id}`) && id.includes("."));
    if (!fits || IP(id)) {
      throw new Error(`passkeys: the RP ID "${id}" does not fit the address ${url.origin}. It must be the host name "${host}" or a domain it belongs to. Changing it later makes every passkey useless.`);
    }
  }
  if (IP(host)) return { on: false, why: `${url.origin} is an IP address. Passkeys need a host name: http://localhost on this computer, or your own domain with HTTPS.` };
  if (url.protocol !== "https:" && !(url.protocol === "http:" && LOCAL(host))) {
    return { on: false, why: `${url.origin} is not HTTPS. Browsers allow passkeys only over HTTPS, or on http://localhost.` };
  }
  return { on: true, origin: url.origin, rpId: id || host };
}
