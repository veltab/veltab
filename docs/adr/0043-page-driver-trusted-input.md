# ADR-0043: Page operations go through a PageDriver with trusted input

- Status: Accepted
- Date: 2026-12-24
- Related: ADR-0007 (automation channels), ADR-0009 (leases)

## Context

The gateway's MCP page tools drive Chromium through a `withCdp`
helper and refuse Firefox outright ("firefox profiles expose no
CDP endpoint"), even though the Firefox bridge already exposes a
full page-operation set and a `BridgeClient` exists in
`@veltab/host`. The two engines have no shared page-operation
semantics on the control plane.

Worse, the Chromium click and type tools do not send input at
all in the browser's sense: they evaluate scripts that dispatch
synthetic `MouseEvent`s, call `el.click()`, or assign
`el.value`. Those events carry `isTrusted=false`. Ordinary pages
accept them; challenge pages (Turnstile, reCAPTCHA, hCaptcha)
specifically reject untrusted input, so an agent driving Veltab
cannot act on exactly the pages where acting matters most.

## Decision

`@veltab/host` gains a `PageDriver` interface — the page
operations the MCP tools call (navigate, evaluate, screenshot,
snapshot, click, type, scroll, waitFor, pageText, tab
operations) with engine-neutral semantics — and a CDP
implementation, `CdpPageDriver`, with these rules:

- All pointer and keyboard input goes through the native input
  channel: `Input.dispatchMouseEvent`, `Input.dispatchKeyEvent`,
  `Input.insertText`. Events are trusted (`isTrusted=true`).
  No script-dispatched synthetic event, `el.click()`, value
  assignment, or `execCommand` is ever used for input.
- Scroll is a `mouseWheel` input event, not a script scroll.
- `evaluate` remains as a read/escape hatch (state reads, DOM
  signals, resolving element geometry); it is never an input
  path.
- Snapshot refs keep the existing walker semantics (DOM order,
  center coordinates) so snapshot -> click/type round-trips are
  unchanged.

The Firefox implementation (over `BridgeClient`) and the gateway
migration onto `PageDriver` are follow-up changes; this ADR
records the interface and the trusted-input rule they must both
satisfy. The direct CDP/Playwright endpoint tools are unchanged:
they hand the raw channel to the caller's own stack.

## Consequences

- The MCP page tools keep their current wire behavior until the
  migration lands; the gateway still carries its synthetic
  scripts until then. The migration deletes them.
- Type-by-ref always replaces the field content (focus, select
  all, delete, insert), mirroring the old value-assignment
  semantics; type-by-selector keeps its clear-by-default option.
- Submitting a form after typing is an Enter key press rather
  than `form.requestSubmit()` — the trusted equivalent; a form
  that does not submit on Enter behaves differently than before.
  This is accepted: synthetic submit was part of the untrusted
  surface being removed.
