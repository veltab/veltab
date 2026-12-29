import { describe, expect, test } from "bun:test";
import { PLACEMENT_REGIONS } from "@veltab/contract";
import {
  PLACEMENT_AUTO,
  placementRegionToSend,
} from "../src/placement-selection";

/**
 * Placement-region submit mapping for the create dialog. The
 * persisted chain (create response, stored row, profile_place
 * audit) is covered server-side; this pins the layer that
 * decides what leaves the dialog: what the picker shows is what
 * gets stored — an explicit region goes out verbatim, Auto sends
 * nothing at all (the server stores null).
 */
describe("placementRegionToSend", () => {
  test("auto sends nothing, with or without the capability", () => {
    expect(
      placementRegionToSend({
        capability: true,
        selectedPlacement: "cloud",
        placementRegion: PLACEMENT_AUTO,
      }),
    ).toBeUndefined();
    expect(
      placementRegionToSend({
        capability: false,
        selectedPlacement: "cloud",
        placementRegion: PLACEMENT_AUTO,
      }),
    ).toBeUndefined();
  });

  test("every explicit region is sent verbatim", () => {
    for (const region of PLACEMENT_REGIONS) {
      expect(
        placementRegionToSend({
          capability: true,
          selectedPlacement: "cloud",
          placementRegion: region,
        }),
      ).toBe(region);
    }
  });

  test("an explicit region is suppressed without the capability", () => {
    expect(
      placementRegionToSend({
        capability: false,
        selectedPlacement: "cloud",
        placementRegion: "wnam",
      }),
    ).toBeUndefined();
  });

  test("a node placement never sends a region", () => {
    expect(
      placementRegionToSend({
        capability: true,
        selectedPlacement: "node:nod_1",
        placementRegion: "wnam",
      }),
    ).toBeUndefined();
  });
});
