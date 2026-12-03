import { createPrivateKey, createPublicKey, generateKeyPairSync, randomBytes, sign, verify, type KeyObject } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { sha256 } from "./crypto.ts";

export interface PublicKeyInfo {
  /** Stable key ID derived from the public key. */
  kid: string;
  alg: "Ed25519" | "ML-DSA-65";
  /** SPKI DER public key, base64. */
  public_key: string;
  /** Same key as PEM, for openssl. */
  public_key_pem: string;
  created_at: string;
}

/**
 * Installation keys, stored in DATA_DIR/keys. Back these up with the database.
 * - signing-key.pem: Ed25519 key that signs package manifests.
 * - signing-key-mldsa.pem: ML-DSA-65 key (FIPS 204, post-quantum) that also signs them, since 1.3.
 *   Created on the first start of 1.3, so older installations get one too.
 * - server-secret: random secret for signed download URLs and CSRF tokens.
 */
export class Keys {
  readonly privateKey: KeyObject;
  readonly publicKey: KeyObject;
  readonly info: PublicKeyInfo;
  /** The post-quantum key. Both keys sign every manifest. */
  readonly pqPrivateKey: KeyObject;
  readonly pqPublicKey: KeyObject;
  readonly pqInfo: PublicKeyInfo;
  readonly serverSecret: Buffer;

  constructor(dataDir: string) {
    const dir = join(dataDir, "keys");
    mkdirSync(dir, { recursive: true, mode: 0o700 });

    const ed = loadKey(dir, "signing-key", "ed25519", "Ed25519");
    this.privateKey = ed.privateKey;
    this.publicKey = ed.publicKey;
    this.info = ed.info;
    const pq = loadKey(dir, "signing-key-mldsa", "ml-dsa-65", "ML-DSA-65");
    this.pqPrivateKey = pq.privateKey;
    this.pqPublicKey = pq.publicKey;
    this.pqInfo = pq.info;

    const secretPath = join(dir, "server-secret");
    if (!existsSync(secretPath)) writeFileSync(secretPath, randomBytes(32).toString("hex"), { mode: 0o600 });
    this.serverSecret = Buffer.from(readFileSync(secretPath, "utf8").trim(), "hex");
  }

  sign(data: string | Uint8Array): string {
    return sign(null, Buffer.from(data), this.privateKey).toString("base64");
  }

  /** ML-DSA-65 signature, base64. */
  signPq(data: string | Uint8Array): string {
    return sign(null, Buffer.from(data), this.pqPrivateKey).toString("base64");
  }

  verify(data: string | Uint8Array, signature: string): boolean {
    return verify(null, Buffer.from(data), this.publicKey, Buffer.from(signature, "base64"));
  }
}

function loadKey(dir: string, name: string, type: "ed25519" | "ml-dsa-65", alg: PublicKeyInfo["alg"]) {
  const keyPath = join(dir, `${name}.pem`);
  const metaPath = join(dir, `${name}.json`);
  if (!existsSync(keyPath)) {
    let privateKey: KeyObject;
    try {
      ({ privateKey } = generateKeyPairSync(type as "ed25519"));
    } catch {
      throw new Error(`This Node.js (${process.version}) can't create ${alg} keys. Signed.md needs Node.js 24.7 or later.`);
    }
    writeFileSync(keyPath, privateKey.export({ type: "pkcs8", format: "pem" }), { mode: 0o600 });
    writeFileSync(metaPath, JSON.stringify({ created_at: new Date().toISOString() }));
  }
  const privateKey = createPrivateKey(readFileSync(keyPath));
  const publicKey = createPublicKey(privateKey);
  const der = publicKey.export({ type: "spki", format: "der" });
  const meta = existsSync(metaPath) ? (JSON.parse(readFileSync(metaPath, "utf8")) as { created_at: string }) : { created_at: "" };
  const info: PublicKeyInfo = {
    kid: `smdk_${sha256(der).slice(0, 16)}`,
    alg,
    public_key: der.toString("base64"),
    public_key_pem: publicKey.export({ type: "spki", format: "pem" }).toString(),
    created_at: meta.created_at,
  };
  return { privateKey, publicKey, info };
}
