import { describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToString } from "react-dom/server";
import type { AuditEntry, BrowserAdapter } from "../src/adapter";
import { AuditPage, formatAuditDetail } from "../src/audit-page";

/**
 * Regression: the audit contract types `detail` as `string | null`,
 * but the cloud API returns some rows with a JSON OBJECT detail
 * (platform actions with structured payloads). The page rendered
 * the value directly as a React child, so React threw "Objects are
 * not valid as a React child" and the page crashed — for the
 * platform admin account, whose audit rows are exactly the ones
 * carrying object details.
 */
describe("formatAuditDetail", () => {
  test("passes a string detail through as-is", () => {
    expect(formatAuditDetail("profiles/p_123")).toBe("profiles/p_123");
  });

  test("renders an em dash for missing or empty details", () => {
    expect(formatAuditDetail(null)).toBe("—");
    expect(formatAuditDetail(undefined)).toBe("—");
    expect(formatAuditDetail("")).toBe("—");
  });

  test("stringifies an object detail instead of crashing", () => {
    const detail = { nodeId: "nod_1", reason: "capacity" };
    expect(formatAuditDetail(detail)).toBe(
      '{"nodeId":"nod_1","reason":"capacity"}',
    );
  });

  test("stringifies array and primitive details", () => {
    expect(formatAuditDetail(["a", "b"])).toBe('["a","b"]');
    expect(formatAuditDetail(42)).toBe("42");
    expect(formatAuditDetail(true)).toBe("true");
  });
});

describe("AuditPage with object details", () => {
  const objectEntry = {
    id: "a1",
    at: "2026-12-24T00:00:00.000Z",
    actor: "admin@veltab.app",
    action: "node.register",
    detail: { nodeId: "nod_1", reason: "capacity" },
  } as unknown as AuditEntry;
  const adapter = {
    listAudit: async () => ({ entries: [objectEntry] }),
  } as unknown as BrowserAdapter;

  test("formats the row's object detail as text", () => {
    // The row path renders formatAuditDetail(entry.detail); an
    // object reaching React as a child is what used to throw.
    expect(formatAuditDetail(objectEntry.detail)).toContain('"nodeId":"nod_1"');
  });

  test("page renders without throwing", () => {
    const html = renderToString(
      createElement(AuditPage, { adapter, locale: "en" }),
    );
    expect(html).toContain("Audit log");
  });
});
