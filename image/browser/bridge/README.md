# Firefox bridge

Standalone Node process that hosts one Firefox/Juggler persistent
context and exposes the Veltab page-op surface. The container entrypoint
supervises the process; the bridge itself owns browser lifecycle, identity blob
persistence, and crash state.

## Environment

| Variable | Default | Meaning |
| --- | --- | --- |
| `BRIDGE_PORT` | `9333` | Listen port (binds `0.0.0.0`). |
| `BRIDGE_WS_PORT` | `9334` | Playwright server port, loopback (127.0.0.1) only, inside the container. |
| `BRIDGE_DATA_DIR` | `/data` | Profile data root. Firefox profile is `<dataDir>/firefox-profile`; blobs and downloads live under `<dataDir>`. |
| `BRIDGE_UPLOADS` | `<dataDir>/uploads` | Staged-file root for the `upload` op (basename only). |
| `CAMOUCAT_EXE` | `/opt/camoucat/camoucat` | Upstream Firefox identity-browser executable passed to the engine library. |
| `FINGERPRINT_PLATFORM` | `windows` | Default OS (`windows`, `macos`/`mac`, `linux`); `/launch` body `os` overrides it. |
| `TIMEZONE` / `LANG_CODE` | (unset) | Passed to `generateContextFingerprint` when a blob must be generated. |
| `START_URL` | (unset) | Navigated after launch when not `about:blank`; `/launch` body `startUrl` overrides it. |

Hard-coded behaviour:

- `CAMOUCAT_TELEMETRY="0"` is set before the engine library is imported.
- `FONTCONFIG_FILE` is removed from `process.env` at startup; if it was present
  the bridge logs
  `bridge: FONTCONFIG_FILE was set in env; unsetting (font red line)`.
- `geoip: false` and `main_world_eval: true` are always passed on launch:
  timezone/locale come only from the identity blob.

## HTTP interface

All responses are JSON. Request bodies larger than 8 MB are rejected with
`413 {"error":"request body too large"}`.

### `POST /op`

Request: `{"op": "<name>", "args": {...}}`.

- Success: `200 {"value": ...}`
- No live context (never launched or closed): `409 {"error":"profile not running"}`
- Browser crashed while launched: `502 {"error":"browser crashed"}`
- Op failure: `502 {"error": "<message>"}`

Ops are **serialized** through one promise-chain mutex in arrival order because
all non-tab ops share the active page. Concurrent callers queue; they do not
interleave.

Ops (identical semantics to the bench bridge):

| Op | Args | Value |
| --- | --- | --- |
| `screenshot` | – | `{imageBase64, mimeType:"image/jpeg"}` (JPEG q55) |
| `snapshot` | – | `{url, title, elements:[{ref, tag, type?, role?, text?, placeholder?, ariaLabel?, href?, disabled?, checked?, x, y}]}` |
| `evaluate` | `expression` | `{result}` |
| `page_text` | `max_chars?` (default 8000) | `string` |
| `navigate` | `url` | `{ok:true, url, title}` (load, 20 s timeout) |
| `click` | `ref` \| `selector` \| `x`,`y` | `{ok:true, url}` |
| `type` | `ref` \| `selector`, `text`, `clear?`, `submit?` | `{ok:true, url}` |
| `scroll` | `ref` \| `selector` \| `dy?` (default 600) | `{ok:true, scrollY}` |
| `wait_for` | `selector` \| `text`, `timeout_ms?` (default 15 s, max 60 s) | `{ok, found, timeout_ms?}` |
| `upload` | `filename`, `path?`, `selector?` \| `ref?`, `size?` | `{ok:true, filename, size?}` |
| `tabs` | `action`: `list` \| `new` (`url?`) \| `close` (`tab_id`) \| `activate` (`tab_id`) | `{tabs:[{tab_id, title, url}]}` |

`upload` reads the staged file by `args.path` when given: the caller (agent
StageUpload) stages into the container at `/data/uploads/<name>` and passes
`{filename, path, size}`; the bridge validates that `path` resolves inside
`BRIDGE_UPLOADS` (default `<dataDir>/uploads`) and reads exactly that file.
`filename` is the page-side presentation name (basename only). Without
`args.path`, it falls back to `BRIDGE_UPLOADS/<basename(filename)>`.

### `POST /launch`

Request body: `{os?, proxy?, firefoxUserPrefs?, startUrl?}` (all optional).
Response: `200 {"ok":true,"launchMs":<ms>}`. Launching while already launched
returns `409 {"error":"already launched"}`.

- `os`: body `os`, else `FINGERPRINT_PLATFORM`, mapped `windows`→`windows`,
  `macos`/`mac`→`macos`, `linux`→`linux`; default `windows`.
- `proxy`: URL string such as `socks5://user:pass@host:1080` or
  `http://user:pass@host:8080`, converted to
  `{server:"<proto>//<host:port>", username?, password?}` with URL-decoded
  credentials. Omitted when absent/empty. the engine and Firefox handle proxy auth
  natively (including SOCKS5); there is no local shim.
- `firefoxUserPrefs`: merged after the bridge download prefs, so caller prefs
  win. Download prefs point `browser.download.dir` at `<dataDir>/Downloads`,
  `browser.download.folderList` at `2`, `browser.download.useDownloadDir` at
  `true`, set a shared `browser.helperApps.neverAsk.saveToDisk` list, and set
  `pdfjs.disabled: true`. `network.trr.mode` is never set.
- `startUrl`: if body `startUrl` or env `START_URL` is non-empty and not
  `about:blank`, the first page is navigated there best-effort after launch.

`/launch` holds the mutex for its whole duration, including blob
read/generate/write.

### `POST /close`

Idempotent from any state (including idle and crashed): closes the context,
clears pages, removes stale Firefox lock files, and returns to `idle`.
Response: `200 {"ok":true}`. Serialized through the same mutex.

### `GET /health`

Read-only and never queued behind ops or launch.

```json
{"ok":true,"launched":true,"browserAlive":true,"tabs":1,"uptimeMs":123,"rssMb":98.4,"playwright":{"listening":true},"browserVersion":"159.0"}
```

`browserVersion` is read once from the `application.ini` beside the
executable; it is optional — when unreadable the field is absent and
callers fall back to the engine name.

`playwright.listening` reports whether the WS server is up (false when
idle).

- Idle: `200`, `ok:true`, `launched:false`, `browserAlive:false`.
- Launched and healthy: `200`, `ok:true`, `launched:true`, `browserAlive:true`.
- Launched and crashed: `200`, `ok:false`, `launched:true`, `browserAlive:false`.

The HTTP status stays 200 while the bridge process is up; `ok` reflects browser
liveness. `rssMb` is `process.memoryUsage().rss`.

### `GET /blob`

Read-only readback of the persisted identity blob at
`<dataDir>/camou-config.json`. The response body is the blob JSON itself
(no envelope), exactly as persisted — callers (e.g. the cloud calibration
chain) read it, patch individual fields such as timezone/locale/languages,
and `PUT /blob` the merged result back.

- Blob present: `200 <blob JSON>`
- No blob persisted yet: `404 {"error":"blob not found"}`
- Persisted file unreadable or not valid JSON: `500 {"error": ...}`

Never launches the browser and never writes. Not queued behind the mutex:
blob writes are atomic renames, so a concurrent read sees either the old
or the new complete file.

### `PUT /blob`

Body must be a JSON object (the full `generateContextFingerprint` return value,
or a flat config dict). Written atomically (tmp file + rename) to
`<dataDir>/camou-config.json`.

- No browser launched / idle: `200 {"ok":true}`
- Browser already launched: `200 {"ok":true,"appliesOnNextLaunch":true}` —
  accepted and persisted, effective on the next launch.
- Non-object or invalid JSON: `400`.

`PUT /blob` takes the same mutex as `/launch` so a blob write never races the
launch read/generate step. Only the read-only endpoints (`/health`,
`GET /blob`) bypass the mutex.

## Playwright server (Juggler channel)

On `/launch` the bridge launches the persistent context through
playwright-core's in-process server API (`createPlaywright` +
`launchPersistentContext`), and serves it with `PlaywrightServer` mode
`launchServerShared` (`maxConnections` 3, path `/`) bound to
`127.0.0.1:BRIDGE_WS_PORT` only — never `0.0.0.0`, never published. The
bridge's own `/op` path connects back as a loopback Playwright client
(`firefox.connect`) and uses `contexts()[0]`, so `/op` and external
clients share one context. External reachability is only via the cloud
gateway relay (Spec 0002). `/close` disconnects the loopback client then
closes the server (which closes the browser).

## Reaching the bridge from outside the container

The bridge binds `0.0.0.0:9333` inside the browser container and the
image `EXPOSE`s 9333, so a caller on the container network (the Go agent
/ gateway) reaches it directly at `http://<container>:9333` — no relay
is needed. This differs from the Chromium variants, where Chrome binds
CDP to loopback and `forward.py` relays 9222 → 9223. There is no
`forward.py` equivalent for the bridge, and port 9333 must follow the
same rule as 9222/6901: never publish it on a public interface; compose
binds container ports to 127.0.0.1 on the host, and the agent/gateway is
the only intended caller. The bridge has no auth of its own — the
container network boundary is the trust boundary, exactly as with CDP.

Port `BRIDGE_WS_PORT` (9334 default) is loopback-only inside the container
and must never be published; only the gateway relay may reach it.

## Identity blob lifecycle

1. On `/launch`, if `<dataDir>/camou-config.json` exists, load it. If it has a
   `config` object, pass that object as the engine library's `config`. If it has no
   `config` field but is itself a flat config dict (keys containing `.` or
   `:`), pass the blob itself. Always `geoip: false`; timezone/locale come only
   from the blob.
2. If no blob exists, call
   `generateContextFingerprint({os, timezone?, locale?})` with env `TIMEZONE`
   and `LANG_CODE` when set, atomically persist the full return value to the
   blob path, and launch with its `config`.
3. The persistent context uses `<dataDir>/firefox-profile` as
   `user_data_dir`; the blob sits at the data ROOT (`<dataDir>`) alongside
   `Downloads`.

## Crash detection, recovery, and shutdown

- Liveness is tracked by context `disconnected`/`close` events, browser
  `disconnected`, and page `crash` events. A server-side context close also
  marks crashed. If the browser/context dies while
  launched, state becomes `crashed` (`browserAlive:false`, pages cleared, one
  crash log line).
- While `crashed`, `/op` returns `502 {"error":"browser crashed"}`. The bridge
  never silently relaunches: identity/session semantics belong to the caller.
- `/launch` from `crashed` is the recovery path: it closes/discards the dead
  context, removes stale profile lock files, and launches fresh from the same
  `user_data_dir` and identity blob. Recovery tears down the old
  PlaywrightServer before starting a new one. `/launch` from `idle` is a normal launch.
- `/close` works from any state and returns to `idle`.
- `SIGTERM`/`SIGINT` close the context gracefully (including removing stale
  locks) and exit 0. Process supervision/restart policy lives in the container
  entrypoint.

Logging is a small timestamped stdout logger limited to startup, launch,
close, crash, blob write/generate, and op errors.

## Fault-injection harness

`fault-injection.mjs` assumes the bridge is running (`BRIDGE_URL`, default
`http://127.0.0.1:9333`), `BRIDGE_DATA_DIR` (default `/data`), and
`CAMOUCAT_EXE` (default `/opt/camoucat/camoucat`). It uses Node builtins
and `fetch` (plus `playwright-core` for case 6), runs six cases in order, prints PASS/FAIL per case with timings,
prints a JSON summary, and exits non-zero on any FAIL:

1. Launch and verify `/health` shows `launched` and `browserAlive`.
2. 200 sequential mixed `evaluate`/`page_text`/`screenshot` ops, reporting
   total and p95 latency.
3. Open tabs to 12 total, list (count matches), close all but one, list again.
4. Kill the browser via `pgrep -f "$CAMOUCAT_EXE"` + `SIGKILL`, poll `/health`
   until `browserAlive:false` (15 s timeout), verify `/op` returns
   `502 browser crashed`, relaunch (recovery path), verify `evaluate` works.
5. `PUT /blob` with a marker config, verify `GET /blob` reads back exactly
   the sent payload, then compare the persisted
   `<BRIDGE_DATA_DIR>/camou-config.json` with the sent payload (file check
   skipped when the file is unreadable).
6. An external Playwright client connects to `BRIDGE_WS_PORT` and drives the
   same page in parallel with `/op`; each sees the other's URL.
