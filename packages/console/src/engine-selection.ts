/**
 * Engine-choice logic for the create dialog, kept pure so it is
 * unit-testable without a DOM: what the picker offers, what it
 * displays, and whether the pick must be sent as an explicit
 * engine field.
 *
 * The engine catalog and the per-edition defaults live in
 * @veltab/contract (chromium self-hosted, firefox on Cloud). The
 * server applies its own default when create omits `engine`; the
 * dialog sends an explicit value only when the user's pick differs
 * from what the server would choose on its own.
 */
import { DEFAULT_ENGINE, ENGINES } from "@veltab/contract";
import type { ProfileEngineId } from "./adapter";

/** All choosable engines, in contract catalog order. */
export const ENGINE_IDS: ProfileEngineId[] = ENGINES.map((entry) => entry.id);

/** The fallback default when an adapter has no platform default. */
export function fallbackEngine(): ProfileEngineId {
  return DEFAULT_ENGINE.openSource;
}

/**
 * The engine to send explicitly, or undefined to ride the server
 * default. Editions whose server has a platform default
 * (adapter.platformDefaultEngine present) send only a pick that
 * differs from the server's own choice; editions without one
 * always send the displayed engine (an omitted field would mean
 * the server had no default to apply).
 */
export function engineToSend(args: {
  displayed: ProfileEngineId;
  defaultEngine: ProfileEngineId | null;
}): ProfileEngineId | undefined {
  if (!args.defaultEngine) return args.displayed;
  return args.displayed === args.defaultEngine ? undefined : args.displayed;
}
