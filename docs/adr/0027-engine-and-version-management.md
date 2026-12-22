# 0027 — Engine and version management: creation-time engine choice, platform-managed versions

Status: accepted (2026-12-18).

## Context

Three engines now ship: Camoucat (the platform primary), Clearcote and
adryfish (alternates). Their capabilities are mutually exclusive in
ways users plan real work around: Camoucat passes strict sign-in gates
(e.g. Google) but has no CDP endpoint and no camera passthrough; the
Chromium engines offer CDP direct connect and camera but fail those
gates. Engine choice is therefore a workload property, not a taste
preference.

The 2026-12-16 console decision A kept engine choice away from users
entirely: the engine renders as a read-only line in the detail page,
only the platform admin sets the platform default or switches a
stopped profile's engine, and cloud ADR-0042 makes `engine` at create
an admin-only input. With a third engine whose strengths are exactly
the other engines' gaps, hiding the choice forces predictable,
legitimate needs through admin intervention.

Engine *versions* are a different axis. Upstreams move on their own
cadences (Camoucat beta trains tracking Firefox, Clearcote
pre-releases, adryfish per Chromium milestone), and a version is part
of both a profile's fingerprint and its security surface. Whether
versions deserve the same treatment as engines is decided here, once.

## Decision

### Engine selection

1. **Platform default + user choice at creation.** A new profile
   defaults to the platform primary engine (currently `camoucat`).
   The creation UI offers an engine choice; every option carries a
   plain-language capability label (e.g. 「能登录 Google 等严格站点」
   for Camoucat, 「支持 CDP 直连、摄像头」 for the Chromium engines),
   and the primary engine is pre-selected. The alternates are
   `clearcote` and `adryfish`. A user who changes nothing gets the
   primary engine.
2. **Engine is a birth attribute.** After creation a user cannot
   change a profile's engine: swapping the engine replaces the whole
   fingerprint substrate while keeping the cookies — the "same
   account, suddenly a different device" shape that risk systems
   flag. To move engines, create a new profile or clone one (clone
   already regenerates the fingerprint seed). The existing admin
   mechanism — switching a *stopped* profile's engine, platform admin
   only — is retained unchanged.

### Version management

3. **Versions are platform-managed only; users never pick a
   version.** The rationale is decided here so it is not relitigated
   per bump:
   - *Security surface*: an old browser version holding logged-in
     sessions is an unpatched target; no user preference justifies
     pinning one.
   - *Support matrix*: engines × versions × architectures multiplies
     the self-check and support surface combinatorially.
   - *Natural shape*: real browsers auto-update; version movement is
     what sites expect to see.
   - *Delivery model*: versions ship as container images, so a
     version is a deployment property of the fleet, not a per-profile
     attribute; a per-profile version pin would mean keeping a
     private image alive for that profile.
4. **Rollout mechanism.** A new engine version must pass the full
   fingerprint self-check before rollout, then rolls out in waves. A
   profile upgrades at its next start; a running session is never
   interrupted by a version change. The previous version's image
   tags are retained until the rollout completes, so the fleet can
   roll back as a whole. Admins can see the fleet's engine-version
   distribution.

## Relations to earlier decisions

- **Partially supersedes the 2026-12-16 decision A** (engine
  read-only to users, admin-only control; recorded cloud-side in
  ADR-0042, whose create-time rule is superseded in part by point 1
  above): creation-time engine choice is now open to users. The
  other two points of that decision continue unchanged — the engine
  is not user-editable after creation, and admin switching of
  stopped profiles stays.
- **Continues ADR-0020**: the per-profile engine pin at creation is
  unchanged; this ADR governs who chooses the pinned value and how
  versions move, not the pinning itself.
- ADR-0024/0025 (Camoucat image, bridge transport) are unaffected.
  Camoucat being the primary engine is a platform-default setting
  under point 1, not a property of those ADRs; the primary can
  change by platform decision without revisiting this ADR.

## Consequences

- The creation UI gains an engine picker with capability labels in
  all locales (implementation follows separately; this ADR fixes
  the mechanism — the label rule in point 1 governs the copy).
- Engine version bumps must run the point-4 machinery (self-check
  gate, waves, tag retention, version distribution view); a bump
  that skips the self-check gate is out of policy.
- Support answers become mechanical: engine questions resolve to
  the creation-time choice and its capability labels; version
  questions resolve to "the platform keeps every profile current".
