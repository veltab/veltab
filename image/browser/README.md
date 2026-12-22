# Browser images

One image line, one container per profile. The public engine variants are
`chromium` and `firefox` (ADR-0031/0032); both are built from the single
`image/browser/Dockerfile` with explicit targets:

```sh
docker build --target chromium -f image/browser/Dockerfile -t veltab-browser:chromium .
docker build --target firefox  -f image/browser/Dockerfile -t veltab-browser:firefox .
```

The release workflow builds both targets in one job so the shared
`common` stage layers are reused and carry the same layer digests.

## Firefox font layers

The camoucat archive contains a ~2.1GB font tree. The Cloudflare managed
container registry rejects/times out committing a single ~2.6GB engine
layer, and Docker only publishes layers from the final stage. The
`camoucat-engine` stage therefore downloads the archive once in an
intermediate stage, and `split-fonts.py` moves the font files into
byte-balanced top-level staging directories:

- `M` → 2 shards (`stage-m0`, `stage-m1`);
- `LMW` → 2 shards (`stage-lmw0`, `stage-lmw1`);
- `W` → 1 layer;
- `L`, `LM`, `LW`, `MW` → one `rest` layer;
- the remaining `/opt/camoucat` tree (binary, libs, `groups.json`,
  `TwemojiMozilla.ttf`) → the core layer.

The firefox target copies each staging directory with its own
`COPY --from=camoucat-engine`, producing one pushed layer per group.
Timestamps are normalised to a fixed date after splitting so layer
digests stay stable across rebuilds. If a future camoucat release adds
an unknown font group directory, `split-fonts.py` fails loudly so the
grouping can be updated instead of silently recreating the giant layer.

## Dependencies and build inputs

- `bridge/package-lock.json` and `sidecar-package-lock.json` pin the Node
  dependencies installed with `npm ci` in the image build.
- Base images are digest-pinned (`node:24-bookworm-slim`,
  `debian:bookworm-slim`); bump the digests deliberately.
- `.dockerignore` keeps repository-only trees out of the build context.
- Apt and npm installs use BuildKit cache mounts; keep BuildKit enabled.

For the cloud-side mirror and digest pin, see `veltab-cloud`
`docs/ops/browser-images.md` (ADR-0056 in that repo).
