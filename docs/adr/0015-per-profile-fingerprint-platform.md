# ADR-0015: Per-profile fingerprint platform on the node agent

Status: accepted (2026-12-15).

## Context

The browser image entrypoint (`image/browser/entrypoint.sh`)
already reads the `FINGERPRINT_PLATFORM` environment variable
(default `windows`) and passes it to `--fingerprint-platform`.
Containers and Cloud nodes run the same image, so the image was
never the constraint.

The open-source node agent, however, never carried the field:
`store.Profile` had no `Platform`, `profile.CreateSpec` had no
`Platform`, and `containerEnv` never emitted
`FINGERPRINT_PLATFORM`. Every profile on a node therefore ran
with the entrypoint default — the fingerprint platform was
always windows on nodes, regardless of what the operator wanted.

## Decision

1. **Per-profile field.** `store.Profile` gains
   `Platform string` (`json:"platform,omitempty"`), registered in
   the shared contract (`packages/contract/contract.json`,
   `profileFields`: canonical/cloud/oss all `platform`,
   type `string?`).
2. **Validation.** `profile.ValidatePlatform` is the single
   exported validator, reused by create, PATCH, and backup
   restore: empty means unspecified; a non-empty value must be
   one of `windows`, `macos`, or `linux`.
3. **Env delivery.** `containerEnv` always emits
   `FINGERPRINT_PLATFORM=<effective>`, where the effective value
   is the stored platform, or `windows` when it is empty. The
   platform therefore travels through the existing
   profile → container-environment channel, like the proxy and
   camera-passthrough settings.
4. **Mutation recreates.** `platform` is settable at profile
   creation (REST create body) and via PATCH. A PATCH that
   changes it sets `envChanged`, so the existing
   recreate-and-restart handling applies, exactly as for
   `cameraPassthrough`.
5. **Self-check follows the profile.** The self-check's
   platform expectation is derived from the profile: windows or
   empty expects `Win` in `navigator.platform`, `macos` expects
   `Mac`, and `linux` expects `Linux`.

## Consequences

- Node profiles can now run as macos or linux fingerprints, not
  only windows; the setting is per browser (profile), not per
  node or per image.
- Profiles created before this field existed have an empty
  `Platform` and behave exactly as before: `containerEnv`
  resolves the empty value to `windows`, matching the
  entrypoint's own default.
- Changing the platform on a running profile recreates its
  container (the env is launch-time only); login state in the
  data volume is unaffected.
