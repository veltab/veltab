import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { BrowserProfile } from "../src/adapter";
import {
  profileMatchesFilter,
  profilePill,
  sortProfiles,
  type Filter,
} from "../src/browser-list";
import { nextCloneName } from "../src/clone-browser-dialog";
import { LOCALES, messages } from "../src/i18n/index";
import {
  UpgradeGateContext,
  useUpgradeGate,
  type UpgradeReason,
} from "../src/upgrade-gate";

const src = (name: string) =>
  readFileSync(join(import.meta.dir, "..", "src", name), "utf8");

function makeProfile(overrides: Partial<BrowserProfile>): BrowserProfile {
  return {
    id: "p",
    displayName: "Browser",
    state: "stopped",
    controller: "idle",
    timezone: "UTC",
    language: "en-US",
    tags: [],
    ...overrides,
  };
}

describe("sortProfiles with pinning", () => {
  test("sorts pinned profiles first and keeps creation order within each group", () => {
    const profiles = [
      makeProfile({
        id: "u2",
        createdAt: "2026-01-03T00:00:00Z",
        pinned: false,
      }),
      makeProfile({
        id: "p2",
        createdAt: "2026-01-04T00:00:00Z",
        pinned: true,
      }),
      makeProfile({
        id: "u1",
        createdAt: "2026-01-01T00:00:00Z",
      }),
      makeProfile({
        id: "p1",
        createdAt: "2026-01-02T00:00:00Z",
        pinned: true,
      }),
    ];
    expect(sortProfiles(profiles).map((p) => p.id)).toEqual([
      "p1",
      "p2",
      "u1",
      "u2",
    ]);
  });

  test("preserves stability on equal or missing timestamps inside pinned/unpinned groups", () => {
    const profiles = [
      makeProfile({ id: "u-null", createdAt: null }),
      makeProfile({ id: "u-a", createdAt: "2026-01-01T00:00:00Z" }),
      makeProfile({ id: "u-b", createdAt: "2026-01-01T00:00:00Z" }),
      makeProfile({ id: "p-null", createdAt: null, pinned: true }),
      makeProfile({
        id: "p-a",
        createdAt: "2026-01-05T00:00:00Z",
        pinned: true,
      }),
    ];
    expect(sortProfiles(profiles).map((p) => p.id)).toEqual([
      "p-a",
      "p-null",
      "u-a",
      "u-b",
      "u-null",
    ]);
  });
});

describe("profileMatchesFilter", () => {
  const cases: Array<[BrowserProfile, Filter[], Filter[]]> = [
    [
      makeProfile({ state: "running", controller: "idle" }),
      ["all", "running"],
      ["ai", "human", "failed", "stopped"],
    ],
    [
      makeProfile({ state: "running", controller: "automation" }),
      ["all", "running", "ai"],
      ["human", "failed", "stopped"],
    ],
    [
      makeProfile({ state: "running", controller: "human" }),
      ["all", "running", "human"],
      ["ai", "failed", "stopped"],
    ],
    [
      makeProfile({ state: "failed", controller: "idle" }),
      ["all", "failed"],
      ["running", "ai", "human", "stopped"],
    ],
    [
      makeProfile({ state: "unknown", controller: "unknown" }),
      ["all", "failed"],
      ["running", "ai", "human", "stopped"],
    ],
    [
      makeProfile({ state: "stopped", controller: "idle" }),
      ["all", "stopped"],
      ["running", "ai", "human", "failed"],
    ],
  ];

  test("matches each profile state/controller against all 6 filters", () => {
    for (const [profile, matching, nonMatching] of cases) {
      for (const f of matching) {
        expect(profileMatchesFilter(profile, f)).toBe(true);
      }
      for (const f of nonMatching) {
        expect(profileMatchesFilter(profile, f)).toBe(false);
      }
    }
  });
});

describe("nextCloneName", () => {
  test("defaults to '<source> 2' and increments on collisions", () => {
    expect(nextCloneName("Shop US", new Set(["Shop US"]))).toBe("Shop US 2");
    expect(nextCloneName("Shop US", new Set(["Shop US", "Shop US 2"]))).toBe(
      "Shop US 3",
    );
    expect(
      nextCloneName(
        "Shop US",
        new Set(["Shop US", "Shop US 2", "Shop US 3"]),
      ),
    ).toBe("Shop US 4");
  });
});

describe("profilePill (TDZ regression, pkg-v0.37.0 list crash)", () => {
  test("returns the same object when the controller already matches", () => {
    const p = makeProfile({ controller: "automation" });
    expect(profilePill(p, "automation")).toBe(p);
  });

  test("returns a copy with the effective controller otherwise", () => {
    const p = makeProfile({ controller: "unknown" });
    const filled = profilePill(p, "human");
    expect(filled).not.toBe(p);
    expect(filled.controller).toBe("human");
    expect(filled.id).toBe(p.id);
  });

  test("is module-level, not a component-body const declared after use", () => {
    const list = src("browser-list.tsx");
    expect(list).toContain("export function profilePill(");
    expect(list).not.toContain("const profilePill = (");
  });
});

describe("UpgradeGateContext", () => {
  function Probe() {
    const gate = useUpgradeGate();
    if (gate) gate("quality");
    return createElement("span", null, gate ? "has-gate" : "no-gate");
  }

  test("returns null when no provider is mounted", () => {
    expect(renderToStaticMarkup(createElement(Probe))).toBe(
      "<span>no-gate</span>",
    );
  });

  test("delivers host upgrade callback when provided", () => {
    const seen: UpgradeReason[] = [];
    const html = renderToStaticMarkup(
      createElement(
        UpgradeGateContext.Provider,
        { value: (reason) => seen.push(reason) },
        createElement(Probe),
      ),
    );
    expect(html).toBe("<span>has-gate</span>");
    expect(seen).toEqual(["quality"]);
  });
});

describe("layout batch wiring & i18n", () => {
  test("remote-player removes heldByOther and wires clear quality upgrade gate", () => {
    const player = src("remote-player.tsx");
    expect(player).not.toContain("heldByOther");
    expect(player).toContain("useUpgradeGate");
    expect(player).toContain('openUpgrade?.("quality")');
    expect(player).toContain("disabled={!entitled && !openUpgrade}");
  });

  test("browser-detail integrates single-row bars, rail, upgrade gate, and clone dialog", () => {
    const detail = src("browser-detail.tsx");
    expect(detail).not.toContain("heldByOther");
    expect(detail).toContain("veltab.detailRail.open");
    expect(detail).toContain("BrowserRail");
    expect(detail).toContain("CloneBrowserDialog");
    expect(detail).toContain("PanelLeft");
    // The top bar no longer carries a pin toggle: pinning lives on
    // the cards' picture corner (browser-list / browser-rail).
    expect(detail).not.toContain("pinToTop");
    // The header pop-out (open this detail in a new tab) is gone:
    // the detail page already is the full view. New-tab actions
    // live on the list, the rail and the inspector entries, all
    // built from detailUrlFor.
    expect(detail).not.toContain("liveUrl");
    expect(detail).toContain("detailUrlFor");
  });

  test("pin and resident live in the list overflow menu and rail card corners", () => {
    const list = src("browser-list.tsx");
    const rail = src("browser-rail.tsx");
    // Stitch cards show pin/resident state in the header and expose
    // the toggles through the overflow menu.
    expect(list).toContain("t.pinToTop");
    expect(list).toContain("House");
    expect(list).not.toContain("DropdownMenuCheckboxItem");
    expect(list).not.toContain("ArrowUpToLine");
    expect(list).not.toContain("ArrowDownToLine");
    expect(rail).toContain("renderCardCorner");
    expect(rail).toContain("House");
    expect(rail).toContain("toggleResident");
    expect(rail).not.toContain("ArrowUpToLine");
  });

  test("instance-type tabs are capability-gated (edition differences are capabilities)", () => {
    const list = src("browser-list.tsx");
    const adapter = src("adapter.ts");
    // The tabs, the teaser and the hard-coded type cell only exist
    // when the adapter declares instanceTypes; browser-only editions
    // fall back to the plain t.browsers heading.
    expect(adapter).toContain("instanceTypes?: boolean");
    expect(list).toContain("caps.instanceTypes === true");
    expect(list).toContain("{typeTabs && (");
    expect(list).toContain("aria-label={t.instanceTypeLabel}");
    expect(list).toContain("t.cloudBrowser : t.browsers");
    expect(list).not.toContain("engineFilter");
    expect(list).not.toContain("engineLabel");
  });

  test("browser-rail persists view and reuses sortProfiles + profileMatchesFilter", () => {
    const rail = src("browser-rail.tsx");
    expect(rail).toContain("veltab.detailRail.view");
    expect(rail).toContain("sortProfiles");
    expect(rail).toContain("profileMatchesFilter");
    expect(rail).toContain("useAccountEvents");
    expect(rail).toContain("FALLBACK_POLL_INTERVAL_MS");
  });

  test("new i18n keys are localized across all 8 locales without English placeholders", () => {
    const newKeys = [
      "pinToTop",
      "unpin",
      "railExpand",
      "railCollapse",
      "railEmpty",
      "cloneScopeNote",
      "cloneNameRequired",
      "cloneNameExists",
    ] as const;
    const en = messages("en");
    for (const locale of LOCALES) {
      const m = messages(locale);
      for (const key of newKeys) {
        expect(m[key].trim().length).toBeGreaterThan(0);
        if (locale !== "en") {
          expect(m[key]).not.toBe(en[key]);
        }
      }
    }
  });
});
