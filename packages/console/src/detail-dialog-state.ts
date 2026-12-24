/**
 * Dialog state for the browser detail page, resolved as a pure
 * derivation instead of effect synchronization.
 *
 * The URL is the source of truth for the dialog it names
 * (/browsers/<id>/snapshots and friends, ADR-0045). Two pieces of
 * local state sit on top of it:
 *
 * - `hand`: a dialog the user opened with an in-page action. It
 *   layers above the URL-named dialog; closing it falls back to
 *   whatever the URL still names.
 * - `dismissed`: the URL-named dialog the user has closed. The
 *   URL still names it, but it stays closed until the route or
 *   the profile changes.
 *
 * Nothing else writes dialog state — in particular the profile
 * data lifecycle (loads, polls, event merges) never touches it,
 * so a cold-loaded deep link opens its dialog on the first render
 * regardless of when the profile data arrives, and no background
 * refresh can reopen a dialog the user closed. Route and profile
 * changes reset both pieces (see BrowserDetail): a dismissal
 * belongs to the URL that named the dialog, and a hand-opened
 * dialog belongs to the profile it was opened on.
 */

/** Dialogs the detail page can show. */
export type DetailDialog =
  | "selfcheck"
  | "vault"
  | "extensions"
  | "logs"
  | "snapshots"
  | "clone";

/** Dialogs a detail URL can name (ADR-0045). */
export type UrlDialog = "snapshots" | "vault" | "extensions" | "logs";

export interface DetailDialogState {
  hand: DetailDialog | null;
  dismissed: UrlDialog | null;
}

export const initialDetailDialogState: DetailDialogState = {
  hand: null,
  dismissed: null,
};

/**
 * The dialog to render for a route naming `urlDialog`
 * (`undefined` when the host does not route sub-views).
 */
export function resolveDetailDialog(
  state: DetailDialogState,
  urlDialog: UrlDialog | null | undefined,
): DetailDialog | null {
  if (state.hand) return state.hand;
  if (!urlDialog) return null;
  return state.dismissed === urlDialog ? null : urlDialog;
}

/** Open a dialog from an in-page action. */
export function openDetailDialog(
  state: DetailDialogState,
  dialog: DetailDialog,
): DetailDialogState {
  return state.hand === dialog ? state : { ...state, hand: dialog };
}

/**
 * Close the currently resolved dialog: a hand-opened one clears,
 * revealing the URL-named dialog again if there is one; the
 * URL-named one is dismissed for as long as the route names it.
 */
export function closeDetailDialog(
  state: DetailDialogState,
  urlDialog: UrlDialog | null | undefined,
): DetailDialogState {
  if (state.hand) return { ...state, hand: null };
  if (urlDialog && state.dismissed !== urlDialog) {
    return { ...state, dismissed: urlDialog };
  }
  return state;
}
