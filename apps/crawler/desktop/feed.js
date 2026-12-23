// The one thing read from our server: how many messages wait, and how many are urgent. The address answers with the
// dashboard's data; only those two numbers leave this function, and the rest is dropped.
// Not usable yet: the console answers only to its own sign-in cookie, and how the app signs in is not decided.
import { countsFrom, ownUrl, FEED_PATH } from '../js/safety.js';

export async function readCounts(fetcher, address, token) {
  const out = { signedIn: false, count: 0, urgent: 0 };
  const url = ownUrl(address, FEED_PATH);
  if (!url || !token) return out;
  try {
    const res = await fetcher(url, { headers: { authorization: `Bearer ${token}` }, redirect: 'error', credentials: 'omit', signal: AbortSignal.timeout(10000) });
    if (res.status === 401 || res.status === 403) return out;
    const c = res.ok ? countsFrom(await res.json()) : null;
    return c ? { signedIn: true, ...c } : null;
  } catch { return null; } // offline: keep what we knew
}
