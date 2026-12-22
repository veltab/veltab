/**
 * Node identity and registration state for NodeLink cloud mode. The
 * Ed25519 private key never leaves DATA_DIR and both files are
 * written atomically with mode 0600.
 */

import {
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  type KeyObject,
} from "node:crypto";
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  writeSync,
} from "node:fs";
import { join } from "node:path";

const KEY_FILE = "cloud-node-key";
const REGISTRATION_FILE = "cloud-node.json";

export interface NodeIdentity {
  privateKey: KeyObject;
  publicKeyRaw: Buffer;
}

export interface RegistrationState {
  nodeId: string;
  hostname: string;
  platformPublicKey: string;
  platformKeyId: string;
  /**
   * The platform key rotated out most recently. It stays trusted
   * alongside the current key so frames and stream tokens signed
   * just before a rotation keep verifying while the cloud switches
   * its signing key; the cloud retires it explicitly once drained.
   */
  previousPlatformPublicKey?: string;
  previousPlatformKeyId?: string;
  protocolVersion: number;
  minProtocolVersion: number;
  heartbeatIntervalSeconds: number;
}

/** Trusted platform keys, current first, previous (if any) second. */
export function trustedPlatformKeys(
  state: RegistrationState,
): Array<{ publicKey: string; keyId: string }> {
  const keys = [
    { publicKey: state.platformPublicKey, keyId: state.platformKeyId },
  ];
  if (state.previousPlatformPublicKey && state.previousPlatformKeyId) {
    keys.push({
      publicKey: state.previousPlatformPublicKey,
      keyId: state.previousPlatformKeyId,
    });
  }
  return keys;
}

/** Load the persisted node key or generate and store a new one. */
export function loadOrCreateNodeKey(dataDir: string): NodeIdentity {
  mkdirSync(dataDir, { recursive: true });
  const keyPath = join(dataDir, KEY_FILE);
  if (existsSync(keyPath)) {
    const encoded = readFileSync(keyPath, "utf8").trim();
    try {
      const privateKey = createPrivateKey({
        key: Buffer.from(encoded, "base64url"),
        format: "der",
        type: "pkcs8",
      });
      return { privateKey, publicKeyRaw: rawPublicKey(privateKey) };
    } catch {
      // A corrupt key cannot be recovered; fall through and replace it.
    }
  }
  const pair = generateKeyPairSync("ed25519");
  const pkcs8 = pair.privateKey.export({ format: "der", type: "pkcs8" }) as Buffer;
  writeFileAtomic(keyPath, pkcs8.toString("base64url"));
  return { privateKey: pair.privateKey, publicKeyRaw: rawPublicKey(pair.privateKey) };
}

function rawPublicKey(privateKey: KeyObject): Buffer {
  const publicKey = createPublicKey(privateKey);
  const spki = publicKey.export({ format: "der", type: "spki" }) as Buffer;
  return Buffer.from(spki.subarray(spki.length - 32));
}

/** Load cloud-node.json; null when absent or unreadable. */
export function loadRegistration(dataDir: string): RegistrationState | null {
  const path = join(dataDir, REGISTRATION_FILE);
  if (!existsSync(path)) return null;
  try {
    const parsed = JSON.parse(readFileSync(path, "utf8")) as Partial<RegistrationState>;
    if (
      typeof parsed.nodeId !== "string" ||
      typeof parsed.hostname !== "string" ||
      typeof parsed.platformPublicKey !== "string" ||
      typeof parsed.platformKeyId !== "string" ||
      typeof parsed.protocolVersion !== "number" ||
      typeof parsed.minProtocolVersion !== "number" ||
      typeof parsed.heartbeatIntervalSeconds !== "number"
    ) {
      return null;
    }
    // Legacy registration files may still carry a `tunnelToken`
    // field from the removed Cloudflare Tunnel mode. It is ignored
    // here and dropped the next time the state is saved, because
    // saveRegistration serializes this explicit shape only.
    return {
      nodeId: parsed.nodeId,
      hostname: parsed.hostname,
      platformPublicKey: parsed.platformPublicKey,
      platformKeyId: parsed.platformKeyId,
      ...(typeof parsed.previousPlatformPublicKey === "string" &&
      typeof parsed.previousPlatformKeyId === "string"
        ? {
            previousPlatformPublicKey: parsed.previousPlatformPublicKey,
            previousPlatformKeyId: parsed.previousPlatformKeyId,
          }
        : {}),
      protocolVersion: parsed.protocolVersion,
      minProtocolVersion: parsed.minProtocolVersion,
      heartbeatIntervalSeconds: parsed.heartbeatIntervalSeconds,
    };
  } catch {
    return null;
  }
}

/** Persist cloud-node.json atomically with mode 0600. */
export function saveRegistration(dataDir: string, state: RegistrationState): void {
  mkdirSync(dataDir, { recursive: true });
  writeFileAtomic(join(dataDir, REGISTRATION_FILE), JSON.stringify(state, null, 2));
}

/**
 * Save a rotated platform signing key and return the updated state.
 * Rotating to a different keyId demotes the current key to the
 * previous slot (replacing any older previous key) so material
 * signed with it keeps verifying during the overlap window.
 * Re-announcing the current keyId only refreshes its material.
 */
export function updatePlatformKey(
  dataDir: string,
  state: RegistrationState,
  publicKey: string,
  keyId: string,
): RegistrationState {
  if (keyId !== state.platformKeyId) {
    state.previousPlatformPublicKey = state.platformPublicKey;
    state.previousPlatformKeyId = state.platformKeyId;
  }
  state.platformPublicKey = publicKey;
  state.platformKeyId = keyId;
  saveRegistration(dataDir, state);
  return state;
}

/**
 * Drop a retired platform key from the trusted set. Only the
 * previous slot can be retired; naming the current key (or an
 * unknown one) is a no-op so a stale retire can never untrust the
 * key the cloud is actively signing with.
 */
export function retirePlatformKey(
  dataDir: string,
  state: RegistrationState,
  keyId: string,
): RegistrationState {
  if (state.previousPlatformKeyId === keyId) {
    delete state.previousPlatformPublicKey;
    delete state.previousPlatformKeyId;
    saveRegistration(dataDir, state);
  }
  return state;
}

function writeFileAtomic(path: string, content: string): void {
  const tmp = `${path}.tmp`;
  const fd = openSync(tmp, "w", 0o600);
  try {
    writeSync(fd, Buffer.from(content, "utf8"));
  } finally {
    closeSync(fd);
  }
  renameSync(tmp, path);
}
