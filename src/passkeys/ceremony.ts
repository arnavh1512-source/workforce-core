import { generateKeyPairSync } from "node:crypto";
import { generateAuthenticationOptions, generateRegistrationOptions, verifyAuthenticationResponse, verifyRegistrationResponse, type AuthenticationResponseJSON, type RegistrationResponseJSON } from "@simplewebauthn/server";

/**
 * The only use of @simplewebauthn/server. No attestation is asked for, the person
 * must be verified (fingerprint, face or PIN), and the challenge, origin and RP ID
 * must be exactly ours. Challenges and handles are 32 random bytes in base64url.
 * Nothing here logs: a browser's answer never reaches a log or a page.
 */
export type Where = { origin: string; rpId: string };
const NAME = "Workforce";
/** Ed25519, ES256, RS256. */
const ALGORITHMS = [-8, -7, -257];
const bytes = (s: string) => new Uint8Array(Buffer.from(s, "base64url"));

export const creationOptions = (at: Where, o: { challenge: string; handle: string; userName: string; displayName: string; exclude: string[] }) =>
  generateRegistrationOptions({
    rpName: NAME, rpID: at.rpId, challenge: bytes(o.challenge), userID: bytes(o.handle), userName: o.userName, userDisplayName: o.displayName,
    attestationType: "none", excludeCredentials: o.exclude.map((id) => ({ id })), supportedAlgorithmIDs: ALGORITHMS,
    // Discoverable, so that signing in needs no email. No attachment: this device or another one (the browser's own QR).
    authenticatorSelection: { residentKey: "required", userVerification: "required" },
  });

export const requestOptions = (at: Where, challenge: string, allow?: string[]) =>
  generateAuthenticationOptions({ rpID: at.rpId, challenge: bytes(challenge), userVerification: "required", ...(allow ? { allowCredentials: allow.map((id) => ({ id })) } : {}) });

export type Answer = { id: string; challenge: string; json: unknown };

/** The shape of what our script sends back, and the challenge it answers. null: not one. */
export function readAnswer(text: string | undefined): Answer | null {
  if (!text || text.length > 12_000) return null;
  try {
    const json = JSON.parse(text) as { id?: unknown; response?: { clientDataJSON?: unknown } };
    if (typeof json.id !== "string" || !/^[A-Za-z0-9_-]{16,1400}$/.test(json.id) || typeof json.response?.clientDataJSON !== "string") return null;
    const challenge = (JSON.parse(Buffer.from(json.response.clientDataJSON, "base64url").toString("utf8")) as { challenge?: unknown }).challenge;
    return typeof challenge === "string" && /^[A-Za-z0-9_-]{43}$/.test(challenge) ? { id: json.id, challenge, json } : null;
  } catch {
    return null;
  }
}

export type NewKey = { id: string; publicKey: Buffer; counter: number; transports: string[] };
export async function checkCreation(at: Where, a: Answer): Promise<NewKey | null> {
  try {
    const r = await verifyRegistrationResponse({
      response: a.json as RegistrationResponseJSON, expectedChallenge: a.challenge, expectedOrigin: at.origin, expectedRPID: at.rpId,
      requireUserPresence: true, requireUserVerification: true, supportedAlgorithmIDs: ALGORITHMS,
    });
    if (!r.verified) return null;
    const k = r.registrationInfo.credential;
    const transports = (Array.isArray(k.transports) ? k.transports : []).filter((t) => typeof t === "string" && /^[a-z-]{2,20}$/.test(t)).slice(0, 8);
    return { id: k.id, publicKey: Buffer.from(k.publicKey), counter: k.counter, transports };
  } catch {
    return null;
  }
}

/** A key nobody holds: an unknown passkey is checked against it, so it takes as long as a known one. */
let nobody: Uint8Array<ArrayBuffer> | null = null;
function nobodysKey(): Uint8Array<ArrayBuffer> {
  if (!nobody) {
    const jwk = generateKeyPairSync("ec", { namedCurve: "P-256" }).publicKey.export({ format: "jwk" });
    // COSE_Key: {1: 2 (EC2), 3: -7 (ES256), -1: 1 (P-256), -2: x, -3: y}
    nobody = new Uint8Array(Buffer.concat([Buffer.from("a5010203262001215820", "hex"), Buffer.from(jwk.x!, "base64url"), Buffer.from("225820", "hex"), Buffer.from(jwk.y!, "base64url")]));
  }
  return nobody;
}

export type StoredKey = { publicKey: string; handle: string };
/**
 * The signature counter, or null if the answer is not accepted. `needHandle`: signing in without
 * typing an email, where the device must also name the right user. The counter is judged by the
 * database, under a lock, not here (so it is given to the library as 0).
 */
export async function checkAssertion(at: Where, a: Answer, key: StoredKey | null, needHandle: boolean): Promise<number | null> {
  try {
    const r = await verifyAuthenticationResponse({
      response: a.json as AuthenticationResponseJSON, expectedChallenge: a.challenge, expectedOrigin: at.origin, expectedRPID: at.rpId, requireUserVerification: true,
      credential: { id: a.id, publicKey: key ? new Uint8Array(Buffer.from(key.publicKey, "base64")) : nobodysKey(), counter: 0 },
    });
    const handle = (a.json as AuthenticationResponseJSON).response.userHandle;
    if (!r.verified || !key) return null;
    if (handle ? handle !== key.handle : needHandle) return null;
    return r.authenticationInfo.newCounter;
  } catch {
    return null;
  }
}
