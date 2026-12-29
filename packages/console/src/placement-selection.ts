/**
 * Placement-region choice logic for the create dialog, kept pure
 * so it is unit-testable without a DOM (same pattern as
 * engine-selection.ts): what the picker holds, and what must be
 * sent as the explicit `placementRegion` create field.
 *
 * The picker holds {@link PLACEMENT_AUTO} or one of the
 * contract's PLACEMENT_REGIONS ids. Auto is the presentation of
 * absence: the create sends no placementRegion field at all and
 * the server stores null (automatic placement). An explicit
 * region is sent verbatim and stored verbatim — what the picker
 * shows is what the profile carries, in the create response, the
 * stored row, and the profile_place audit alike.
 */
import type { PlacementRegion } from "@veltab/contract";

/** The picker value for automatic placement (sends nothing). */
export const PLACEMENT_AUTO = "auto";

/**
 * The placementRegion to send explicitly, or undefined to send
 * nothing (automatic placement). Only a cloud placement with the
 * placementRegions capability on and a non-auto pick sends a
 * value; a node placement never does — a node IS the location,
 * and the server rejects the combination.
 */
export function placementRegionToSend(args: {
  capability: boolean;
  selectedPlacement: string;
  placementRegion: string;
}): PlacementRegion | undefined {
  if (!args.capability) return undefined;
  if (args.selectedPlacement !== "cloud") return undefined;
  if (args.placementRegion === PLACEMENT_AUTO) return undefined;
  return args.placementRegion as PlacementRegion;
}
