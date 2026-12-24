/**
 * The selfcheck `data` item's failure wording: an op-level
 * sidecar error must surface with its message, and only a
 * transport failure may be labeled "unreachable" — the old
 * catch-all reported a healthy sidecar's 401 as unreachable.
 */
import { describe, expect, test } from "bun:test";
import { SidecarError } from "@veltab/host";
import { dataFailureDetail } from "../src/selfcheck-data";

describe("dataFailureDetail", () => {
  test("reports a sidecar op error with its message", () => {
    const detail = dataFailureDetail(
      new SidecarError(401, "sidecar GET /disk: 401: unauthorized"),
    );
    expect(detail).toContain("sidecar GET /disk: 401");
    expect(detail).not.toContain("unreachable");
  });

  test("labels a transport failure unreachable, with its message", () => {
    const detail = dataFailureDetail(new Error("connect ECONNREFUSED"));
    expect(detail).toContain("sidecar unreachable");
    expect(detail).toContain("ECONNREFUSED");
  });

  test("labels a non-Error throw unreachable, stringified", () => {
    expect(dataFailureDetail("boom")).toBe("sidecar unreachable: boom");
  });
});
