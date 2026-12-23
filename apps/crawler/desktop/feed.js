// The one thing fetched from our server: how many things wait. Nothing else is read from the answer.
import { countFrom, ownUrl } from '../js/safety.js';

export async function readCount(fetcher, address, token) {
  const url = ownUrl(address, '/api/crawler/count');
  if (!url || !token) return { signedIn: false, count: 0 };
  try {
    const res = await fetcher(url, { headers: { authorization: `Bearer ${token}` }, redirect: 'error', credentials: 'omit', signal: AbortSignal.timeout(10000) });
    if (res.status === 401 || res.status === 403) return { signedIn: false, count: 0 };
    return res.ok ? { signedIn: true, count: countFrom(await res.json()) } : null;
  } catch { return null; } // offline: keep what we knew
}
