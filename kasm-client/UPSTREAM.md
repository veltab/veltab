# UPSTREAM — KasmVNC web client fork

This directory is a vendored fork of the KasmVNC web client
(kasmtech/noVNC), the client that ships with the KasmVNC 1.4.0
server in the browser image. The server deliberately breaks the
RFB spec, so stock noVNC cannot drive it (see
`docs/adr/0007-kasmvnc-player.md`); we fork the official client
to rebrand it, theme it, trim its panels, and wire its locale to
the console.

## Pin

- Upstream repo: https://github.com/kasmtech/noVNC
- Pinned commit: `fa18a555e4f75ee4254f5da1098e0b8ba57ce48d`
  (master; the client that ships with KasmVNC server 1.4.0 is
  master-shaped and Vite-built. Do **not** use the `v1.3.0` tag —
  it is the previous webpack generation and does not match the
  shipped client.)
- The import commit in this repo is the pristine upstream tree at
  that commit (minus `node_modules`). Every Veltab change is a
  separate, single-theme commit on top of it, in this order:
  debrand → theme → panel trim → locale → defaults. To upgrade:
  import the new upstream commit, replay the Veltab commits onto
  it, run the compatibility checklist below, then release.

## Licenses (do not strip notices)

| Part | License |
|---|---|
| Core JS (`core/**`, `app/*.js`) | MPL-2.0 |
| HTML / CSS / fonts / images | BSD-2-Clause |
| Orbitron font (removed by the theme commit) | SIL OFL 1.1 |
| pako (npm dependency) | MIT |

Full texts: `LICENSE.txt`, `docs/LICENSE.OFL-1.1`.

MPL-2.0 is file-level copyleft: modified client files stay
MPL-2.0, keep their copyright notices, and their source must be
available to recipients. This repository is public, which
satisfies that; the player also links back to this repository
from its footer. The console and API are separate programs that
only embed this page and are not covered.

The KasmVNC **server** is GPLv2 and is *not* forked here — the
browser image installs the official `.deb` unmodified and only
replaces its `www` directory with this client's build output.

## Build

```sh
npm install --legacy-peer-deps   # upstream devDeps have a peer conflict
npm run build                    # Vite → dist/
```

The browser image (`image/browser/Dockerfile`) builds this
directory in a Node stage and copies `dist/` over
`/usr/share/kasmvnc/www`.

## Compatibility checklist (run on every upstream replay)

- Embed seam unchanged: parent→client `setvideoquality`,
  `resize`, `clipboardsnd`, `terminate`; client→parent
  `connection_state`, `clipboardrx`, `fullscreen`, `disconnectrx`.
- Watch (view-only user) receives frames and cannot send input;
  takeover user can.
- Server-side quality caps still bind (client cannot exceed the
  tier set in `kasmvnc.yaml`).
- `npm run verify` (Veltab checks: branding, seam, locale
  coverage) passes.
