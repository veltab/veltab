import { describe, expect, test } from "bun:test";
import {
  canonicalJson,
  isNodeLinkCommandType,
  isNodeLinkEventType,
  isNodeLinkStreamType,
  NODELINK_COMMAND_TYPES,
  NODELINK_EVENT_TYPES,
  NODELINK_LIMITS,
  NODELINK_STREAM_TYPES,
  type NodeLinkStreamPayloads,
  type RegisterNodeResponse,
  nodeLinkPayloadHash,
  nodeLinkSigningInput,
  sha256Hex,
} from "../src/node-link";

describe("canonicalJson", () => {
  test("sorts keys recursively and keeps array order", () => {
    expect(canonicalJson({ b: 1, a: { d: [1, 2], c: "x" } })).toBe(
      '{"a":{"c":"x","d":[1,2]},"b":1}',
    );
  });

  test("handles null, empty objects, and undefined", () => {
    expect(canonicalJson(null)).toBe("null");
    expect(canonicalJson({})).toBe("{}");
    expect(canonicalJson(undefined)).toBe("null");
  });

  test("omits undefined object properties and nulls undefined array items", () => {
    expect(canonicalJson({ a: undefined, b: 1 })).toBe('{"b":1}');
    expect(canonicalJson([undefined, 1])).toBe("[null,1]");
  });

  test("accepts safe integers and strings/booleans", () => {
    expect(canonicalJson(42)).toBe("42");
    expect(canonicalJson(-7)).toBe("-7");
    expect(canonicalJson("x")).toBe('"x"');
    expect(canonicalJson(true)).toBe("true");
  });

  test("throws TypeError on non-integer, non-finite, unsafe, and non-JSON numbers", () => {
    expect(() => canonicalJson(1.5)).toThrow(TypeError);
    expect(() => canonicalJson(Number.NaN)).toThrow(TypeError);
    expect(() => canonicalJson(Number.POSITIVE_INFINITY)).toThrow(TypeError);
    expect(() => canonicalJson(2 ** 53)).toThrow(TypeError);
    expect(() => canonicalJson(1n)).toThrow(TypeError);
  });
});

describe("sha256Hex", () => {
  test("FIPS 180-4 empty input", () => {
    expect(sha256Hex("")).toBe("e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
  });

  test("FIPS 180-4 abc", () => {
    expect(sha256Hex("abc")).toBe(
      "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
    );
  });

  test("FIPS 180-4 multi-block input", () => {
    expect(sha256Hex("abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq")).toBe(
      "248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1",
    );
  });

  test("UTF-8 vector for {}", () => {
    expect(sha256Hex("{}")).toBe(
      "44136fa355b3678a1146ad16f7e8649e94fb4fc21fe77e8310c060f61caaff8a",
    );
  });
});

describe("nodeLinkPayloadHash", () => {
  test("hashes canonical {}", () => {
    expect(nodeLinkPayloadHash({})).toBe(
      "44136fa355b3678a1146ad16f7e8649e94fb4fc21fe77e8310c060f61caaff8a",
    );
  });
});

describe("nodeLinkSigningInput", () => {
  const vector = {
    type: "heartbeat",
    ts: 1766332800000,
    nonce: "AAECAwQFBgcICQoLDA0ODw",
    payload: {},
  };
  const expected =
    "veltab-nodelink-v1\nheartbeat\n1766332800000\nAAECAwQFBgcICQoLDA0ODw\n44136fa355b3678a1146ad16f7e8649e94fb4fc21fe77e8310c060f61caaff8a";

  test("matches the known vector with no trailing newline", () => {
    const input = nodeLinkSigningInput(vector);
    expect(input).toBe(expected);
    expect(input.endsWith("\n")).toBe(false);
  });

  test("is deterministic", () => {
    expect(nodeLinkSigningInput(vector)).toBe(nodeLinkSigningInput(vector));
  });

  test("ignores payload key order", () => {
    expect(
      nodeLinkSigningInput({
        ...vector,
        payload: { b: 2, a: 1 },
      }),
    ).toBe(
      nodeLinkSigningInput({
        ...vector,
        payload: { a: 1, b: 2 },
      }),
    );
  });
});

describe("guards", () => {
  test("isNodeLinkCommandType", () => {
    expect(isNodeLinkCommandType("instance.start")).toBe(true);
    expect(isNodeLinkCommandType("data.fetch")).toBe(true);
    expect(isNodeLinkCommandType("data.wsOpen")).toBe(true);
    expect(isNodeLinkCommandType("instance.fly")).toBe(false);
  });

  test("isNodeLinkEventType", () => {
    expect(isNodeLinkEventType("audit")).toBe(true);
    expect(isNodeLinkEventType("data.wsData")).toBe(true);
    expect(isNodeLinkEventType("data.wsClose")).toBe(true);
    expect(isNodeLinkEventType("data.fetchChunk")).toBe(true);
    expect(isNodeLinkEventType("hello")).toBe(false);
  });

  test("isNodeLinkStreamType", () => {
    expect(isNodeLinkStreamType("data.wsData")).toBe(true);
    expect(isNodeLinkStreamType("data.wsClose")).toBe(true);
    expect(isNodeLinkStreamType("data.fetchChunk")).toBe(true);
    expect(isNodeLinkStreamType("audit")).toBe(false);
    expect(isNodeLinkStreamType("hello")).toBe(false);
    for (const type of NODELINK_STREAM_TYPES) {
      expect(isNodeLinkEventType(type)).toBe(true);
    }
  });

  test("stream payload shapes omit seq and match the event payload shapes", () => {
    const wsData: NodeLinkStreamPayloads["data.wsData"] = {
      streamId: "s1",
      dataText: "hi",
    };
    const wsClose: NodeLinkStreamPayloads["data.wsClose"] = {
      streamId: "s1",
      code: 1000,
      reason: "bye",
    };
    const fetchChunk: NodeLinkStreamPayloads["data.fetchChunk"] = {
      refId: "f1",
      index: 1,
      dataBase64: "AA==",
    };
    expect(canonicalJson({ wsData, wsClose, fetchChunk })).toBe(
      '{"fetchChunk":{"dataBase64":"AA==","index":1,"refId":"f1"},"wsClose":{"code":1000,"reason":"bye","streamId":"s1"},"wsData":{"dataText":"hi","streamId":"s1"}}',
    );
  });
});

describe("data relay contract", () => {
  test("command and event payloads expose the data relay fields", () => {
    const fetchPayload = {
      profileId: "p1",
      port: 9222,
      method: "POST",
      path: "/json?x=1",
      headers: [["accept", "application/json"]] as [string, string][],
      bodyBase64: "aGk=",
      bodyChunks: 1,
    };
    const fetchResult = {
      status: 200,
      headers: [["content-type", "text/plain"]] as [string, string][],
      bodyBase64: "b2s=",
    };
    const wsOpen = {
      streamId: "s1",
      profileId: "p1",
      port: 9222,
      path: "/devtools/page/1",
      headers: [["x-veltab-stream-token", "tok"]] as [string, string][],
    };
    expect(fetchPayload.bodyChunks).toBe(1);
    expect(fetchResult.headers[0]?.[1]).toBe("text/plain");
    expect(wsOpen.headers[0]?.[0]).toBe("x-veltab-stream-token");
  });
});

describe("RegisterNodeResponse", () => {
  test("carries a display-only hostname and no tunnel token", () => {
    const response: RegisterNodeResponse = {
      nodeId: "node-1",
      hostname: "n-node-1.veltab.app",
      platformPublicKey: "platform-key",
      platformKeyId: "plat-1",
      protocolVersion: 1,
      minProtocolVersion: 1,
      heartbeatIntervalSeconds: 30,
    };
    expect(response.hostname).toBe("n-node-1.veltab.app");
    expect("tunnelToken" in response).toBe(false);
  });
});

describe("contract constants", () => {
  test("command, event, and stream type counts", () => {
    expect(NODELINK_COMMAND_TYPES.length).toBe(29);
    expect(NODELINK_EVENT_TYPES.length).toBe(11);
    expect(NODELINK_STREAM_TYPES.length).toBe(3);
  });

  test("limits are pinned", () => {
    expect(NODELINK_LIMITS).toEqual({
      maxFrameBytes: 1_048_576,
      maxDataPayloadBytes: 262_144,
      heartbeatIntervalSeconds: 30,
      clockSkewMs: 300_000,
      requestTimeoutMs: 30_000,
      snapshotRequestTimeoutMs: 120_000,
      maxEventResendBuffer: 1_000,
      maxFramesPerMinute: 600,
      dataChunkBase64Chars: 393_216,
    });
  });
});
