# ADR-0048: Windows-only fingerprint platform

- Status: Accepted
- Date: 2026-12-28
- Related: ADR-0015 (per-profile fingerprint platform),
  ADR-0032 (one image line), ADR-0047 (image diet)
- Supersedes: the platform-choice part of ADR-0015

## Context

ADR-0015 made the fingerprint platform a per-profile choice:
`windows`, `macos`, or `linux`, selectable in the create dialog,
changeable from the detail page, and carried on the create and
update requests of the shared contract. The persona font library
that backs the choice is ~77% of the browser image (ADR-0047):
the macOS shards alone are ~1.0GB raw of the ~1.6GB the whole
persona tree occupies uncompressed, and every cold start on
runtimes that pull the image per placement pays for all three
platforms' fonts although a profile only ever runs one.

The platform choice earned little: profiles are created for
Windows-shaped targets in practice, and maintaining three
first-class personas triples the font-probe surface the
selfcheck has to hold. The product decision (2026-12-28) is to
ship one platform well instead of three platforms adequately.

## Decision

1. **The fingerprint platform is fixed to `windows` at
   creation.** The create dialog no longer offers a platform
   selector; the detail page shows the platform read-only.
2. **The shared contract drops `platform` from
   `CreateProfileRequest` and `UpdateProfileRequest`.** The
   profile resource keeps serving the stored `platform` value:
   rows created before this ADR keep the value they were
   created with, and the guest contract still passes it to the
   container verbatim.
3. **Domain services pin the value.** The open-source
   `BrowserService` writes `windows` for every new record and
   no longer applies platform patches; the cloud API derives
   `windows` for every create and rejects `platform` as an
   updatable field. Backup import still validates a manifest's
   recorded platform (it restores stored data, it is not a
   choice surface).
4. **The browser images ship the Windows font groups only.**
   The mainline `chromium` / `firefox` images keep their single
   tag line (ADR-0032 stands — no per-platform tags): the
   font-split staging now keeps each group separate, and both
   targets copy only the groups a Windows persona reads
   (W, LW, MW, and the shared LMW shards). The macOS-only and
   Linux-only groups (M, L, LM) no longer ship.
5. The per-platform font tables in the fingerprint checks stay:
   they evaluate whatever platform a stored profile carries,
   and the Windows floor is the one new profiles are held to.

## Consequences

- New profiles are Windows personas everywhere — console, REST,
  and MCP creates all land on the same fixed value; there is no
  remaining surface that selects macOS or Linux.
- The chromium image drops to roughly 0.95GB compressed
  (from 1.55GB after ADR-0047); the pull-per-placement cost
  falls accordingly.
- Profiles created before this ADR with a macOS or Linux
  platform keep their stored value and keep starting, but on
  the new images their persona fonts are no longer present, so
  their font measurement degrades to the base system set. There
  are no production users yet; no migration or compatibility
  path is built for those rows.
- Reintroducing a second platform is a new decision: it would
  restore the font groups to the image (the split staging
  still produces them) and re-add the contract fields, under a
  superseding ADR.
