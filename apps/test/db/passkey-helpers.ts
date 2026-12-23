import { createHash, generateKeyPairSync, randomBytes, sign, type KeyObject } from "node:crypto";

/**
 * A passkey device made in code, so that a test can lie in every way a real one
 * cannot: another origin or RP, no user verification, an old counter, another
 * user's handle. It answers the server's options as the browser would. Real
 * ceremonies in a real browser are in passkeys-browser.test.ts.
 */
export type Lie = { origin?: string; rpId?: string; uv?: boolean; up?: boolean; counter?: number; handle?: string | null; wrongKey?: boolean; id?: string };
type Options = { challenge: string; rpId?: string; rp?: { id?: string }; user?: { id: string } };

const b64 = (b: Buffer) => b.toString("base64url");
const sha = (b: Buffer | string) => createHash("sha256").update(b).digest();
const u32 = (n: number) => {
  const b = Buffer.alloc(4);
  b.writeUInt32BE(n);
  return b;
};

export class Device {
  readonly id = b64(randomBytes(24));
  handle = "";
  counter = 1;
  private readonly private_: KeyObject;
  private readonly cose: Buffer;
  private readonly origin: string;
  constructor(origin: string) {
    this.origin = origin;
    const pair = generateKeyPairSync("ec", { namedCurve: "P-256" });
    this.private_ = pair.privateKey;
    const jwk = pair.publicKey.export({ format: "jwk" });
    this.cose = Buffer.concat([Buffer.from("a5010203262001215820", "hex"), Buffer.from(jwk.x!, "base64url"), Buffer.from("225820", "hex"), Buffer.from(jwk.y!, "base64url")]);
  }

  private clientData(type: string, challenge: string, lie: Lie): Buffer {
    return Buffer.from(JSON.stringify({ type, challenge, origin: lie.origin ?? this.origin, crossOrigin: false }));
  }
  private flags(lie: Lie, attested: boolean): Buffer {
    return Buffer.from([(lie.up === false ? 0 : 1) | (lie.uv === false ? 0 : 4) | (attested ? 0x40 : 0)]);
  }

  create(o: Options, lie: Lie = {}): string {
    this.handle = o.user!.id;
    const id = Buffer.from(lie.id ?? this.id, "base64url");
    const len = Buffer.alloc(2);
    len.writeUInt16BE(id.length);
    const authData = Buffer.concat([sha(lie.rpId ?? o.rp!.id!), this.flags(lie, true), u32(lie.counter ?? this.counter), Buffer.alloc(16), len, id, this.cose]);
    const size = Buffer.alloc(2);
    size.writeUInt16BE(authData.length);
    const attestation = Buffer.concat([Buffer.from("a363666d74646e6f6e656761747453746d74a068617574684461746159", "hex"), size, authData]);
    return JSON.stringify({
      id: b64(id), rawId: b64(id), type: "public-key", clientExtensionResults: {},
      response: { clientDataJSON: b64(this.clientData("webauthn.create", o.challenge, lie)), attestationObject: b64(attestation), transports: ["internal"] },
    });
  }

  get(o: Options, lie: Lie = {}): string {
    if (lie.counter === undefined) this.counter++;
    const client = this.clientData("webauthn.get", o.challenge, lie);
    const authData = Buffer.concat([sha(lie.rpId ?? o.rpId!), this.flags(lie, false), u32(lie.counter ?? this.counter)]);
    const key = lie.wrongKey ? generateKeyPairSync("ec", { namedCurve: "P-256" }).privateKey : this.private_;
    const signature = sign("sha256", Buffer.concat([authData, sha(client)]), key);
    const handle = lie.handle === undefined ? this.handle : lie.handle;
    const id = lie.id ?? this.id;
    return JSON.stringify({
      id, rawId: id, type: "public-key", clientExtensionResults: {},
      response: { clientDataJSON: b64(client), authenticatorData: b64(authData), signature: b64(signature), ...(handle === null ? {} : { userHandle: handle }) },
    });
  }
}
