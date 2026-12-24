import { describe, expect, test } from "bun:test";
import {
  closeDetailDialog,
  initialDetailDialogState,
  openDetailDialog,
  resolveDetailDialog,
  type DetailDialogState,
  type UrlDialog,
} from "../src/detail-dialog-state";

const URL_DIALOGS: UrlDialog[] = ["snapshots", "vault", "extensions", "logs"];

describe("resolveDetailDialog", () => {
  test("a cold-loaded dialog sub-view opens on the first render", () => {
    // The round-1/round-2 defect: this resolution used to depend
    // on effect ordering against the profile load, so the dialog
    // never appeared. It is now a pure function of the route.
    for (const view of URL_DIALOGS) {
      expect(resolveDetailDialog(initialDetailDialogState, view)).toBe(view);
    }
  });

  test("a bare detail URL and an unrouted host open nothing", () => {
    expect(resolveDetailDialog(initialDetailDialogState, null)).toBeNull();
    expect(
      resolveDetailDialog(initialDetailDialogState, undefined),
    ).toBeNull();
  });

  test("a dismissed URL dialog stays closed while the URL names it", () => {
    for (const view of URL_DIALOGS) {
      const closed = closeDetailDialog(initialDetailDialogState, view);
      expect(resolveDetailDialog(closed, view)).toBeNull();
    }
  });

  test("dismissing one view does not dismiss another", () => {
    const closed = closeDetailDialog(initialDetailDialogState, "snapshots");
    expect(resolveDetailDialog(closed, "logs")).toBe("logs");
  });

  test("a hand-opened dialog layers above the URL dialog", () => {
    const state = openDetailDialog(initialDetailDialogState, "logs");
    expect(resolveDetailDialog(state, "snapshots")).toBe("logs");
    // Closing the hand dialog reveals the URL-named one again.
    const closed = closeDetailDialog(state, "snapshots");
    expect(resolveDetailDialog(closed, "snapshots")).toBe("snapshots");
  });

  test("a hand-opened dialog works without any URL dialog", () => {
    const state = openDetailDialog(initialDetailDialogState, "clone");
    expect(resolveDetailDialog(state, null)).toBe("clone");
    expect(
      resolveDetailDialog(closeDetailDialog(state, null), null),
    ).toBeNull();
  });

  test("reopening a dismissed dialog by hand shows it, closing re-dismisses", () => {
    let state: DetailDialogState = closeDetailDialog(
      initialDetailDialogState,
      "snapshots",
    );
    expect(resolveDetailDialog(state, "snapshots")).toBeNull();
    state = openDetailDialog(state, "snapshots");
    expect(resolveDetailDialog(state, "snapshots")).toBe("snapshots");
    state = closeDetailDialog(state, "snapshots");
    expect(resolveDetailDialog(state, "snapshots")).toBeNull();
  });

  test("closing with nothing open and no URL dialog is a no-op", () => {
    expect(closeDetailDialog(initialDetailDialogState, null)).toBe(
      initialDetailDialogState,
    );
    expect(closeDetailDialog(initialDetailDialogState, undefined)).toBe(
      initialDetailDialogState,
    );
  });
});
