/**
 * Node picker logic for the create-browser dialog, kept pure so
 * it is unit-testable without a DOM: which nodes may be offered
 * at all, and which placement is preselected.
 *
 * Only genuinely usable nodes are offered: online (fresh
 * heartbeat), not admin-disabled, agent-compatible (the control
 * plane omits incompatible nodes; the flags here cover the rest)
 * and below capacity. When no node qualifies, the picker shows
 * the cloud only — no dead self-hosted option.
 */
import type { BrowserNode } from "./adapter";

/** A node a new browser can actually be placed on right now. */
export function isUsableNode(node: BrowserNode): boolean {
  return (
    node.healthy &&
    !node.disabled &&
    node.runningProfiles < node.capacityProfiles
  );
}

/** The subset of nodes the picker may list, order preserved. */
export function usableNodes(nodes: BrowserNode[]): BrowserNode[] {
  return nodes.filter(isUsableNode);
}

/**
 * Preselected placement once nodes load: the account's priority
 * node when one is usable (the control plane sorts it first),
 * otherwise the cloud.
 */
export function defaultPlacement(nodes: BrowserNode[]): string {
  const priority = usableNodes(nodes).find((node) => node.priority);
  return priority ? `node:${priority.id}` : "containers";
}
