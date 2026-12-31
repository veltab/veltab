/**
 * Create-browser dialog (@veltab/console): sections ordered by
 * decision weight — name, exit (the ProxyPicker: library / paste /
 * direct, a first-class section since the proxy exit is half of a
 * profile's identity), fingerprint (compact engine choice + screen;
 * the platform is fixed to Windows, ADR-0048; timezone/language
 * are not chosen here — creation always sends "auto" and the
 * server calibrates them to the exit IP), and a collapsed "more"
 * section (tags, start URL, placement, region, camera). The footer
 * carries the start-immediately switch on the left and a submit
 * button that names its outcome (Create & start / Create only).
 * Full-screen on mobile, fixed header/footer with a scrolling
 * body on desktop.
 *
 * A pasted proxy whose pre-check failed soft-intercepts the first
 * submit: the warning shows and the button becomes "Create
 * anyway"; a second submit goes through (proxyCheckGate).
 */
import { Button } from "@veltab/ui/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@veltab/ui/components/ui/dialog";
import {
  Field,
  FieldDescription,
  FieldError,
  FieldLabel,
} from "@veltab/ui/components/ui/field";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
} from "@veltab/ui/components/ui/input-group";
import { Input } from "@veltab/ui/components/ui/input";
import {
  RadioGroup,
  RadioGroupItem,
} from "@veltab/ui/components/ui/radio-group";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@veltab/ui/components/ui/select";
import { Separator } from "@veltab/ui/components/ui/separator";
import { Switch } from "@veltab/ui/components/ui/switch";
import { Check, Loader2, Plus } from "lucide-react";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type {
  BrowserAdapter,
  PlaceableNode,
  ProfileEngineId,
  ProxyInfo,
} from "./adapter";
import { apiErrorText } from "./api-error";
import {
  engineCapabilityLabels,
  engineLabel,
  engineSupportsCamera,
  PLACEMENT_REGION_IDS,
  placementRegionLabel,
  SCREEN_OPTIONS,
  screenLabel,
} from "./browser-shared";
import {
  ENGINE_IDS,
  engineToSend,
  fallbackEngine,
} from "./engine-selection";
import {
  PLACEMENT_AUTO,
  placementRegionToSend,
} from "./placement-selection";
import { AdvancedSection, TagInput } from "./form-controls";
import { messages, type Locale } from "./i18n/index";
import {
  ProxyPicker,
  type ProxyPickerValue,
  type ProxyUriCheckState,
} from "./proxy-picker";
import {
  IDLE_PROXY_CHECK,
  defaultProxyPickerValue,
  proxyCheckGate,
  proxyInputFromUri,
  resolveCreateProxy,
} from "./proxy-selection";
import { isValidProxy } from "./proxy-uri";
import type { ToastFn } from "./toast";

function isValidStartUrl(value: string): boolean {
  if (value === "about:blank") return true;
  try {
    const url = new URL(value);
    return (
      (url.protocol === "http:" || url.protocol === "https:") &&
      url.hostname !== ""
    );
  } catch {
    return false;
  }
}

function usablePlaceableNodes(
  nodes: PlaceableNode[],
  engine: ProfileEngineId,
): PlaceableNode[] {
  // The effective engine (explicit pick or platform default) is
  // what will run, so the node must support it either way.
  return nodes.filter(
    (node) =>
      node.status === "online" &&
      node.engines.some((entry) => entry.id === engine && entry.available),
  );
}

function SectionHeading({ children }: { children: ReactNode }) {
  return (
    <h3 className="text-xs font-medium tracking-wide text-muted-foreground">
      {children}
    </h3>
  );
}

/** Pre-filled name so creating takes one click; freely editable. */
function autoBrowserName(): string {
  return `browser-${Math.floor(1000 + Math.random() * 9000)}`;
}

export function CreateBrowserDialog({
  adapter,
  locale,
  open,
  toast,
  onClose,
  onCreated,
  initialProxyId = null,
}: {
  adapter: BrowserAdapter;
  locale: Locale;
  open: boolean;
  toast?: ToastFn;
  onClose: () => void;
  onCreated: () => Promise<void> | void;
  /** Library proxy to preselect (e.g. "new browser with this proxy"). */
  initialProxyId?: string | null;
}) {
  const t = messages(locale);
  const caps = adapter.capabilities;
  const [busy, setBusy] = useState(false);
  const [displayName, setDisplayName] = useState("");
  const [nameTouched, setNameTouched] = useState(false);
  const [proxyValue, setProxyValue] = useState<ProxyPickerValue>({
    kind: "manual",
    uri: "",
    saveToLibrary: false,
  });
  const [proxyCheck, setProxyCheck] =
    useState<ProxyUriCheckState>(IDLE_PROXY_CHECK);
  // URI whose failed check the user has already been warned about.
  const [checkWarnedUri, setCheckWarnedUri] = useState<string | null>(null);
  const [libraryProxies, setLibraryProxies] = useState<ProxyInfo[]>([]);
  const [startUrl, setStartUrl] = useState("");
  const [startUrlTouched, setStartUrlTouched] = useState(false);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [tags, setTags] = useState<string[]>([]);
  const [startNow, setStartNow] = useState(true);
  const [cameraPassthrough, setCameraPassthrough] = useState(false);
  const [error, setError] = useState("");
  const [screen, setScreen] = useState<string>("1920x1080");
  const [engine, setEngine] = useState<ProfileEngineId>(fallbackEngine());
  const [defaultEngine, setDefaultEngine] =
    useState<ProfileEngineId>(fallbackEngine());
  const [nodes, setNodes] = useState<PlaceableNode[]>([]);
  const [placement, setPlacement] = useState("cloud");
  // Cloud placement region (capability: placementRegions);
  // "auto" sends nothing and keeps automatic placement.
  const [placementRegion, setPlacementRegion] = useState(PLACEMENT_AUTO);
  const nameRef = useRef<HTMLInputElement>(null);
  const startUrlRef = useRef<HTMLInputElement>(null);

  // Engine choice: the picker displays the engine the new profile
  // will run — the user's pick, pre-filled with the edition
  // default once the adapter reports it.
  const shownEngine = engine;

  // Platform default engine: pre-select it once known, unless the
  // user already picked an engine themselves.
  const engineTouched = useRef(false);
  useEffect(() => {
    if (!open) {
      engineTouched.current = false;
      return;
    }
    if (!adapter.platformDefaultEngine) return;
    let cancelled = false;
    adapter
      .platformDefaultEngine()
      .then((value) => {
        if (cancelled || !ENGINE_IDS.includes(value)) return;
        setDefaultEngine(value);
        if (!engineTouched.current) setEngine(value);
      })
      .catch(() => {
        // Keep the catalog edition default.
      });
    return () => {
      cancelled = true;
    };
  }, [open, adapter]);

  useEffect(() => {
    if (!open) return;
    setPlacement("cloud");
    setPlacementRegion(PLACEMENT_AUTO);
    if (!caps.nodes || !adapter.listPlaceableNodes) {
      setNodes([]);
      return;
    }
    let cancelled = false;
    adapter
      .listPlaceableNodes()
      .then((rows) => {
        if (!cancelled) setNodes(rows);
      })
      .catch(() => {
        if (!cancelled) setNodes([]);
      });
    return () => {
      cancelled = true;
    };
  }, [open, adapter, caps.nodes]);

  // Fresh form on every open: auto name, and the exit picker
  // defaulting to the library when it has entries (or to the
  // entry the caller preselected).
  useEffect(() => {
    if (!open) return;
    setDisplayName(autoBrowserName());
    setNameTouched(false);
    setProxyCheck(IDLE_PROXY_CHECK);
    setCheckWarnedUri(null);
    setError("");
    if (!caps.proxies || !adapter.listProxies) {
      setLibraryProxies([]);
      setProxyValue(
        defaultProxyPickerValue({ libraryAvailable: false, libraryCount: 0 }),
      );
      return;
    }
    let cancelled = false;
    adapter
      .listProxies()
      .then((rows) => {
        if (cancelled) return;
        setLibraryProxies(rows);
        setProxyValue(
          defaultProxyPickerValue({
            libraryAvailable: true,
            libraryCount: rows.length,
            preselectedProxyId: initialProxyId,
            firstProxyId: rows[0]?.id ?? null,
          }),
        );
      })
      .catch(() => {
        if (!cancelled) setLibraryProxies([]);
      });
    return () => {
      cancelled = true;
    };
  }, [open, adapter, caps.proxies, initialProxyId]);

  const usableNodes = useMemo(
    () => usablePlaceableNodes(nodes, shownEngine),
    [nodes, shownEngine],
  );
  useEffect(() => {
    if (
      placement !== "cloud" &&
      !usableNodes.some((node) => `node:${node.id}` === placement)
    ) {
      setPlacement("cloud");
    }
  }, [placement, usableNodes]);
  const selectedPlacement =
    placement !== "cloud" &&
    usableNodes.some((node) => `node:${node.id}` === placement)
      ? placement
      : "cloud";

  const nameInvalid = nameTouched && !displayName.trim();
  const manualUri =
    proxyValue.kind === "manual" ? proxyValue.uri.trim() : "";
  const proxyInvalid = manualUri !== "" && !isValidProxy(manualUri);
  const startUrlInvalid =
    startUrlTouched &&
    startUrl.trim() !== "" &&
    !isValidStartUrl(startUrl.trim());
  const showScreen = Boolean(caps.platformScreen);

  const gate = proxyCheckGate({
    value: proxyValue,
    check: proxyCheck,
    warnedUri: checkWarnedUri,
  });
  const checkWarningShown = gate.failedUri !== null && !gate.blocked;

  const advancedSummary = [
    tags.length > 0 ? tags.join(" · ") : "",
    startUrl.trim() && isValidStartUrl(startUrl.trim()) ? startUrl.trim() : "",
  ]
    .filter(Boolean)
    .join(" · ");

  const submit = async () => {
    // Field errors live inline; expanding "more" + focusing the
    // first invalid field is the feedback, no summary duplicate.
    if (proxyInvalid) {
      document.getElementById("proxy-picker-uri")?.focus();
      return;
    }
    if (startUrl.trim() && !isValidStartUrl(startUrl.trim())) {
      setStartUrlTouched(true);
      setAdvancedOpen(true);
      requestAnimationFrame(() => startUrlRef.current?.focus());
      return;
    }
    // Soft intercept: a failed pre-check warns once per URI before
    // the create goes through.
    if (gate.blocked && gate.failedUri) {
      setCheckWarnedUri(gate.failedUri);
      return;
    }
    setBusy(true);
    setError("");
    const sendEngine = engineToSend({
      displayed: shownEngine,
      defaultEngine: adapter.platformDefaultEngine ? defaultEngine : null,
    });
    // What the picker shows is what gets stored: an explicit
    // region goes out verbatim, Auto sends nothing (the server
    // stores null). The mapping is unit-tested in
    // placement-selection.ts.
    const sendPlacementRegion = placementRegionToSend({
      capability: Boolean(caps.placementRegions),
      selectedPlacement,
      placementRegion,
    });
    // Paste + save-to-library with an unparseable URI: flag the
    // field instead of surfacing a generic create failure.
    if (
      proxyValue.kind === "manual" &&
      proxyValue.saveToLibrary &&
      manualUri &&
      adapter.createProxy &&
      !proxyInputFromUri(manualUri, displayName.trim())
    ) {
      setError(t.proxyInvalid);
      setBusy(false);
      return;
    }
    try {
      const { proxyId, proxyUri } = await resolveCreateProxy(
        proxyValue,
        adapter.createProxy,
        displayName.trim(),
      );
      await adapter.create({
        displayName: displayName.trim(),
        ...(sendEngine ? { engine: sendEngine } : {}),
        timezone: "auto",
        language: "auto",
        ...(proxyId ? { proxyId } : proxyUri ? { proxyUri } : {}),
        ...(startUrl.trim() ? { startUrl: startUrl.trim() } : {}),
        ...(showScreen ? { screen } : {}),
        ...(caps.nodes && selectedPlacement.startsWith("node:")
          ? { placement: selectedPlacement }
          : {}),
        ...(sendPlacementRegion
          ? { placementRegion: sendPlacementRegion }
          : {}),
        tags,
        startImmediately: startNow,
        ...(caps.cameraPassthrough ? { cameraPassthrough } : {}),
      });
      setDisplayName("");
      setEngine(defaultEngine);
      setPlacement("cloud");
      setPlacementRegion(PLACEMENT_AUTO);
      setCameraPassthrough(false);
      setProxyValue({ kind: "manual", uri: "", saveToLibrary: false });
      setProxyCheck(IDLE_PROXY_CHECK);
      setCheckWarnedUri(null);
      setStartUrl("");
      setTags([]);
      setNameTouched(false);
      setStartUrlTouched(false);
      setAdvancedOpen(false);
      toast?.(t.browserCreated, "success");
      onClose();
      await onCreated();
    } catch (e) {
      setError(apiErrorText(e, t, t.createFailed));
    } finally {
      setBusy(false);
    }
  };

  const submitLabel = busy
    ? t.creating
    : checkWarningShown
      ? t.createAnyway
      : startNow
        ? t.createAndStart
        : t.createOnly;

  return (
    <Dialog open={open} onOpenChange={(next) => !next && !busy && onClose()}>
      <DialogContent
        className="top-0 left-0 flex h-dvh max-h-none w-full max-w-none translate-x-0 translate-y-0 flex-col gap-0 overflow-hidden rounded-none p-0 sm:top-1/2 sm:left-1/2 sm:h-auto sm:max-h-[92dvh] sm:max-w-[720px] sm:-translate-x-1/2 sm:-translate-y-1/2 sm:rounded-xl"
        onOpenAutoFocus={(e) => {
          e.preventDefault();
          nameRef.current?.focus();
        }}
      >
        <DialogHeader className="shrink-0 border-b border-border px-5 py-4">
          <DialogTitle>{t.newBrowser}</DialogTitle>
        </DialogHeader>
        <form
          className="flex min-h-0 flex-1 flex-col"
          onSubmit={(e) => {
            e.preventDefault();
            if (displayName.trim() && !busy) void submit();
          }}
        >
          <div className="min-h-0 flex-1 space-y-5 overflow-y-auto px-5 py-4">
            <section className="space-y-3.5">
              <Field
                data-invalid={nameInvalid || undefined}
                className="gap-1.5"
              >
                <FieldLabel htmlFor="create-name">{t.name}</FieldLabel>
                <Input
                  id="create-name"
                  ref={nameRef}
                  maxLength={64}
                  placeholder="us-shop-01"
                  value={displayName}
                  aria-invalid={nameInvalid}
                  onBlur={() => setNameTouched(true)}
                  onChange={(e) => setDisplayName(e.target.value)}
                />
                {nameInvalid && (
                  <FieldError className="text-xs">{t.nameRequired}</FieldError>
                )}
              </Field>
            </section>

            <Separator />

            <section className="space-y-3.5">
              <SectionHeading>{t.sectionExit}</SectionHeading>
              <ProxyPicker
                adapter={adapter}
                locale={locale}
                value={proxyValue}
                onChange={setProxyValue}
                libraryProxies={libraryProxies}
                disabled={busy}
                onCheckStateChange={setProxyCheck}
              />
              {checkWarningShown && (
                <p role="alert" className="text-xs text-destructive">
                  {t.proxyPickerCheckWarn}
                </p>
              )}
            </section>

            <Separator />

            <section className="space-y-3.5">
              <SectionHeading>{t.sectionFingerprint}</SectionHeading>
              <div
                className={
                  showScreen
                    ? "grid gap-3.5 sm:grid-cols-2"
                    : "grid gap-3.5"
                }
              >
                <Field className="gap-1.5">
                  <FieldLabel>{t.engine}</FieldLabel>
                  <RadioGroup
                    aria-label={t.engine}
                    value={shownEngine}
                    onValueChange={(value) => {
                      engineTouched.current = true;
                      setEngine(value as ProfileEngineId);
                    }}
                    className="flex flex-wrap gap-x-5 gap-y-2 pt-1.5"
                  >
                    {ENGINE_IDS.map((id) => (
                      <label
                        key={id}
                        className="flex cursor-pointer items-center gap-2 text-[13px] font-medium"
                      >
                        <RadioGroupItem value={id} />
                        {engineLabel(id) ?? id}
                        {id === defaultEngine && (
                          <span className="text-[11px] font-normal text-muted-foreground">
                            {t.engineDefaultBadge}
                          </span>
                        )}
                      </label>
                    ))}
                  </RadioGroup>
                </Field>
                {showScreen && (
                  <Field className="gap-1.5">
                    <FieldLabel>{t.screenLabel}</FieldLabel>
                    <Select value={screen} onValueChange={setScreen}>
                      <SelectTrigger className="h-9 w-full">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {SCREEN_OPTIONS.map((value) => (
                          <SelectItem key={value} value={value}>
                            {screenLabel(value)}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </Field>
                )}
              </div>
              <FieldDescription className="text-xs">
                {engineCapabilityLabels(t, shownEngine).join(" · ")}
              </FieldDescription>
            </section>

            <Separator />

            <AdvancedSection
              label={t.advancedSettings}
              open={advancedOpen}
              onOpenChange={setAdvancedOpen}
              summary={advancedSummary}
              error={startUrlInvalid}
            >
              <Field className="gap-1.5">
                <FieldLabel htmlFor="create-tags">
                  {t.tags}
                  <span className="font-normal text-muted-foreground">
                    · {t.optional}
                  </span>
                </FieldLabel>
                <TagInput
                  id="create-tags"
                  value={tags}
                  onChange={setTags}
                  placeholder="amazon"
                  locale={locale}
                />
                <FieldDescription className="text-xs">
                  {t.tagsHint}
                </FieldDescription>
              </Field>
              <Field
                data-invalid={startUrlInvalid || undefined}
                className="gap-1.5"
              >
                <FieldLabel htmlFor="create-start-url">
                  {t.startUrlOptional}
                </FieldLabel>
                <InputGroup className="h-9">
                  <InputGroupInput
                    id="create-start-url"
                    ref={startUrlRef}
                    className="font-mono text-xs"
                    value={startUrl}
                    aria-invalid={startUrlInvalid}
                    onBlur={() => setStartUrlTouched(true)}
                    onChange={(e) => setStartUrl(e.target.value)}
                  />
                  {startUrl.trim() && isValidStartUrl(startUrl.trim()) && (
                    <InputGroupAddon align="inline-end">
                      <Check aria-hidden className="size-4" />
                    </InputGroupAddon>
                  )}
                </InputGroup>
                {startUrlInvalid && (
                  <FieldError className="text-xs">
                    {t.startUrlInvalid}
                  </FieldError>
                )}
              </Field>
              {caps.nodes && (
                <Field className="gap-1.5">
                  <FieldLabel>{t.placement}</FieldLabel>
                  <Select
                    value={selectedPlacement}
                    onValueChange={setPlacement}
                  >
                    <SelectTrigger className="h-9 w-full">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="cloud">{t.hostingCloud}</SelectItem>
                      {usableNodes.map((node) => (
                        <SelectItem key={node.id} value={`node:${node.id}`}>
                          {node.name}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </Field>
              )}
              {caps.placementRegions && selectedPlacement === "cloud" && (
                <Field className="gap-1.5">
                  <FieldLabel>{t.placementRegion}</FieldLabel>
                  <Select
                    value={placementRegion}
                    onValueChange={setPlacementRegion}
                  >
                    <SelectTrigger className="h-9 w-full">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value={PLACEMENT_AUTO}>
                        {t.regionAuto}
                      </SelectItem>
                      {PLACEMENT_REGION_IDS.map((id) => (
                        <SelectItem key={id} value={id}>
                          {placementRegionLabel(t, id)}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  <FieldDescription className="text-xs">
                    {t.placementRegionHint}
                  </FieldDescription>
                </Field>
              )}
              {caps.cameraPassthrough && engineSupportsCamera(shownEngine) && (
                <Field className="gap-1.5">
                  <span className="flex items-center justify-between gap-3">
                    <FieldLabel htmlFor="create-camera">
                      {t.cameraPassthrough}
                    </FieldLabel>
                    <Switch
                      id="create-camera"
                      checked={cameraPassthrough}
                      onCheckedChange={setCameraPassthrough}
                    />
                  </span>
                  <FieldDescription className="text-xs">
                    {t.cameraPassthroughHint}
                  </FieldDescription>
                </Field>
              )}
            </AdvancedSection>
          </div>

          {error && (
            <p
              role="alert"
              className="shrink-0 px-5 pt-3 text-[13px] text-destructive"
            >
              {error}
            </p>
          )}
          <DialogFooter className="mx-0 mt-0 mb-0 shrink-0 flex-row items-center px-5 py-3.5">
            <label
              htmlFor="create-start-now"
              className="flex flex-1 cursor-pointer items-center gap-2"
            >
              <Switch
                id="create-start-now"
                checked={startNow}
                disabled={busy}
                onCheckedChange={setStartNow}
              />
              <span className="truncate text-[13px] font-medium">
                {t.startImmediately}
              </span>
            </label>
            <Button
              type="button"
              variant="ghost"
              disabled={busy}
              onClick={onClose}
            >
              {t.cancel}
            </Button>
            <Button
              type="submit"
              disabled={busy || !displayName.trim()}
              aria-busy={busy}
            >
              {busy ? <Loader2 className="animate-spin" /> : <Plus />}
              {submitLabel}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
