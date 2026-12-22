/**
 * NodeLink registration (HTTP, not a frame): POST
 * {apiBase}/v1/nodes:register with the one-shot registration token
 * and the node's Ed25519 public key.
 */

import {
  NODELINK_PROTOCOL_VERSION,
  type NodeLinkArch,
  type NodeLinkEngineInfo,
  type RegisterNodeRequest,
  type RegisterNodeResponse,
} from "@veltab/contract";
import type { NodeIdentity, RegistrationState } from "./identity";

export class RegistrationError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = "RegistrationError";
    this.status = status;
  }
}

export interface RegisterNodeOptions {
  apiBase: string;
  token: string;
  name?: string;
  key: NodeIdentity;
  agentVersion: string;
  engines: NodeLinkEngineInfo[];
  fetchImpl?: typeof fetch;
}

export function archOf(platformArch: string): NodeLinkArch {
  return platformArch === "arm64" ? "arm64" : "amd64";
}

export async function registerNode(opts: RegisterNodeOptions): Promise<RegistrationState> {
  const body: RegisterNodeRequest = {
    registrationToken: opts.token,
    publicKey: opts.key.publicKeyRaw.toString("base64url"),
    agentVersion: opts.agentVersion,
    protocolVersion: NODELINK_PROTOCOL_VERSION,
    arch: archOf(process.arch),
    os: process.platform,
    engines: opts.engines,
  };
  if (opts.name) body.name = opts.name;

  const fetchImpl = opts.fetchImpl ?? fetch;
  const base = opts.apiBase.replace(/\/+$/, "");
  const response = await fetchImpl(`${base}/v1/nodes:register`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const text = await response.text();
  if (!response.ok) {
    if (response.status === 401) {
      throw new RegistrationError(
        401,
        "NODE_REGISTRATION_TOKEN_INVALID: registration token invalid, expired, or already used",
      );
    }
    throw new RegistrationError(
      response.status,
      `node registration failed with status ${response.status}: ${text.slice(0, 300)}`,
    );
  }
  let parsed: RegisterNodeResponse;
  try {
    parsed = JSON.parse(text) as RegisterNodeResponse;
  } catch {
    throw new RegistrationError(
      response.status,
      "node registration response was not valid JSON",
    );
  }
  return {
    nodeId: parsed.nodeId,
    hostname: parsed.hostname,
    platformPublicKey: parsed.platformPublicKey,
    platformKeyId: parsed.platformKeyId,
    protocolVersion: parsed.protocolVersion,
    minProtocolVersion: parsed.minProtocolVersion,
    heartbeatIntervalSeconds: parsed.heartbeatIntervalSeconds,
  };
}
