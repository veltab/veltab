# ADR-0013: Camera passthrough via a single-frame Y4M slot file

Status: accepted (2026-12-15).

## Context

Users need their local camera to appear as the camera of the
remote fingerprint browser (identity-verification flows are the
motivating case). A spike on 2026-12-15 (fingerprint-chromium
150.0.7871.186, the build pinned in image/browser/Dockerfile)
established:

- Chromium's fake file capture supports only `.y4m` and `.mjpeg`
  files. The Y4M parser uses positioned reads and CHECK-fails on
  short reads; the MJPEG parser mmaps. A FIFO therefore crashes
  the capture process — the pipe design is dead.
- A regular Y4M file containing exactly one frame is looped by
  the parser, so an external writer that overwrites that frame
  in place turns the file into a live "latest frame" slot.
  Measured end-to-end latency at 640x480@30 was 15 ms median.
  When the writer pauses, the page freezes on the last frame
  (track stays live, no mute/ended) and resumes when writing
  resumes — no browser or getUserMedia restart.
- Raw I420 at 480p30 is 110 Mbps and can never cross the user
  link; JPEG frames (one per message) are the transport format,
  decoded to I420 on the container/node side.

## Decision

1. **Slot file.** `<profile data dir>/camera/cam.y4m` is a Y4M
   file (header + `FRAME\n` + exactly one 640x480 I420 frame,
   nominal 30 fps). It is created complete — placeholder black
   frame — before Chromium starts, and afterwards is only ever
   overwritten in place via pwrite at the frame offset. It is
   never truncated and its size never changes.
2. **Enablement.** Only when the profile setting
   `cameraPassthrough` is true does the gateway pass
   `CAMERA_PASSTHROUGH=1` to the container (same delivery channel
   as the proxy setting). The entrypoint then adds
   `--use-fake-device-for-media-stream
   --use-file-for-fake-video-capture=<data dir>/camera/cam.y4m`,
   pre-allows `media_stream_camera` through the existing prefs
   mechanism, and starts the receiver. With the setting off,
   nothing changes: no fake-device flags, no pref, no receiver.
3. **Receiver.** A small Go binary, `veltab-camera`
   (cmd/veltab-camera + internal/camera), ships in the browser
   image, so Cloud containers and self-hosted nodes run the
   identical implementation. It serves a WebSocket on port 6902,
   path `/camera`: one binary message = one complete JPEG frame.
   It decodes with the standard library (`image/jpeg`), converts
   to I420 in pure Go (no cgo), and pwrites the slot. Bad frames
   are dropped and counted, never fatal. On SIGTERM it resets
   the slot to the black placeholder before exiting.
4. **Gateway endpoint.** The agent exposes the ingestion
   endpoint `GET /camera/{profileId}` (WebSocket upgrade),
   authenticated like the takeover/CDP surfaces and restricted
   to operators. It refuses profiles without
   `cameraPassthrough` (412) and stopped profiles (409), and
   relays the upgrade to the container receiver at
   `{containerIP}:6902/camera`.
5. **Setting surface.** `cameraPassthrough` (boolean, default
   false) is settable at profile creation and via PATCH; a
   change recreates the container, like proxy/timezone changes,
   because it is delivered as container environment.

## Known limitations

- The fake device's label is the slot file path itself — an
  inherent fingerprint tell of the file-capture route (the spike
  verified fingerprint flags do not rewrite it). Do not claim
  parity with a real camera.
- 640x480 only in this MVP; 720p is a parameter change on the
  same path, not a redesign.
- Microphone passthrough is out of scope (the spike verified a
  static fake-audio file separately; a live audio slot needs
  its own design because WAV headers carry lengths).
- Pages that sample the video through 2D canvas `getImageData`
  hit a pre-existing fingerprint-build hang (spike finding,
  unrelated to this feature); video-element and server-side
  analysis flows are unaffected.
