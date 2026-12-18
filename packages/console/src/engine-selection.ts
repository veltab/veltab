/**
 * Engine-choice logic for the create dialog (ADR-0027), kept pure
 * so it is unit-testable without a DOM: which engines a placement
 * offers, what the picker shows when a node narrows the set, and
 * whether the pick must be sent as an explicit engine field.
 *
 * The server's own rules (cloud ADR-0048): with no explicit engine
 * the server uses the platform default, re-pinned to the node's
 * engines when the default is unsupported there; an explicit
 * engine the node does not support is refused (412). The picker
 * mirrors those rules so the dialog never displays a choice the
 * create would reject or silently change.
 */
import { ENGINES } from "@veltab/contract";
import type { ProfileEngineId } from "./adapter";

/** All choosable engines, in contract catalog order. */
export const ENGINE_IDS: ProfileEngineId[] = ENGINES.map(
  (entry) => entry.id as ProfileEngineId,
);

/** The catalog's primary engine (the platform default's fallback). */
export function primaryEngine(): ProfileEngineId {
  return (ENGINES.find((entry) => entry.primary)?.id ??
    "camoucat") as ProfileEngineId;
}

/**
 * A node's supported engines narrowed to known ids, in catalog
 * order. Null when the node reports none — no narrowing then.
 */
export function nodeEngineSet(
  supported?: readonly string[] | null,
): ProfileEngineId[] | null {
  if (!supported) return null;
  const known = ENGINE_IDS.filter((id) => supported.includes(id));
  return known.length ? known : null;
}

/**
 * What the server picks when create carries no engine field: the
 * platform default, or — on a node that cannot run it — the node's
 * first supported engine (mirrors cloud pickNodeEngine).
 */
export function serverEnginePick(
  defaultEngine: ProfileEngineId,
  nodeEngines: ProfileEngineId[] | null,
): ProfileEngineId {
  if (!nodeEngines) return defaultEngine;
  return nodeEngines.includes(defaultEngine)
    ? defaultEngine
    : (nodeEngines[0] ?? defaultEngine);
}

/**
 * The engine the picker displays for the current placement: the
 * user's pick when the placement supports it, otherwise what the
 * server would pick — the displayed value is always the engine
 * the new profile will actually run.
 */
export function displayedEngine(
  selected: ProfileEngineId,
  defaultEngine: ProfileEngineId,
  nodeEngines: ProfileEngineId[] | null,
): ProfileEngineId {
  if (nodeEngines && !nodeEngines.includes(selected)) {
    return serverEnginePick(defaultEngine, nodeEngines);
  }
  return selected;
}

/**
 * The engine to send explicitly, or undefined to ride the server
 * default/re-pin. Editions whose server has a platform default
 * (adapter.platformDefaultEngine present) send only a pick that
 * differs from the server's own choice; editions without one (the
 * open-source agent stores what it is given, and an omitted field
 * would mean a legacy default the dialog never showed) always
 * send the displayed engine.
 */
export function engineToSend(args: {
  displayed: ProfileEngineId;
  defaultEngine: ProfileEngineId;
  nodeEngines: ProfileEngineId[] | null;
  serverHasDefault: boolean;
}): ProfileEngineId | undefined {
  if (!args.serverHasDefault) return args.displayed;
  return args.displayed ===
    serverEnginePick(args.defaultEngine, args.nodeEngines)
    ? undefined
    : args.displayed;
}
