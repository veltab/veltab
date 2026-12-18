/**
 * Create-browser dialog (@veltab/console): grouped Field layout —
 * basic (name, tag chips), fingerprint (engine choice with
 * capability labels from the contract catalog, platform segmented,
 * screen; timezone/language are not chosen here — creation always
 * sends "auto" and the server/agent calibrates them to the exit
 * IP),
 * collapsed advanced (proxy, start URL, node placement) —
 * plus a start-immediately switch. Full-screen on mobile, fixed
 * header/footer with a scrolling body on desktop.
 *
 * Proxy testing is not wired here: BrowserAdapter.proxyCheck takes
 * an existing profile id, so it cannot run before creation. The
 * proxy field validates format inline instead (scheme + host,
 * mirroring the server rules); egress checks stay in browser detail.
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
  FieldContent,
  FieldDescription,
  FieldError,
  FieldLabel,
  FieldTitle,
} from "@veltab/ui/components/ui/field";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
} from "@veltab/ui/components/ui/input-group";
import { Input } from "@veltab/ui/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@veltab/ui/components/ui/select";
import { Separator } from "@veltab/ui/components/ui/separator";
import { Switch } from "@veltab/ui/components/ui/switch";
import { Tabs, TabsList, TabsTrigger } from "@veltab/ui/components/ui/tabs";
import { Check, Loader2, Plus } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import type {
  BrowserAdapter,
  BrowserNode,
  ProfileEngineId,
} from "./adapter";
import { apiErrorText } from "./api-error";
import {
  engineCapabilityLabels,
  engineLabel,
  engineSupportsCamera,
  isValidProxy,
  SCREEN_OPTIONS,
  screenLabel,
} from "./browser-shared";
import {
  displayedEngine,
  ENGINE_IDS,
  engineToSend,
  nodeEngineSet,
  primaryEngine,
} from "./engine-selection";
import { AdvancedSection, TagInput } from "./form-controls";
import { messages, type Locale } from "./i18n/index";
import {
  defaultPlacement,
  singleNodeEngine,
  usableNodes,
} from "./node-placement";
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

/** scheme://host:port for the collapsed summary — never credentials. */
function proxySummary(value: string): string {
  try {
    const url = new URL(value);
    return `${url.protocol}//${url.host}`;
  } catch {
    return "";
  }
}

/** Display name for a node's single engine: branded for camoucat only. */
function nodeEngineName(engine: string): string {
  return engine === "camoucat" ? (engineLabel(engine) ?? engine) : engine;
}

function SectionHeading({ children }: { children: ReactNode }) {
  return (
    <h3 className="text-xs font-medium tracking-wide text-muted-foreground">
      {children}
    </h3>
  );
}

export function CreateBrowserDialog({
  adapter,
  locale,
  open,
  toast,
  onClose,
  onCreated,
}: {
  adapter: BrowserAdapter;
  locale: Locale;
  open: boolean;
  toast?: ToastFn;
  onClose: () => void;
  onCreated: () => Promise<void> | void;
}) {
  const t = messages(locale);
  const caps = adapter.capabilities;
  const [busy, setBusy] = useState(false);
  const [displayName, setDisplayName] = useState("");
  const [nameTouched, setNameTouched] = useState(false);
  const [proxyUri, setProxyUri] = useState("");
  const [proxyTouched, setProxyTouched] = useState(false);
  const [startUrl, setStartUrl] = useState("");
  const [startUrlTouched, setStartUrlTouched] = useState(false);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [tags, setTags] = useState<string[]>([]);
  const [startNow, setStartNow] = useState(true);
  const [cameraPassthrough, setCameraPassthrough] = useState(false);
  const [error, setError] = useState("");
  const [nodes, setNodes] = useState<BrowserNode[]>([]);
  const [placement, setPlacement] = useState("containers");
  const [platform, setPlatform] = useState("windows");
  const [screen, setScreen] = useState<string>("1920x1080");
  const [engine, setEngine] = useState<ProfileEngineId>(primaryEngine());
  const [defaultEngine, setDefaultEngine] =
    useState<ProfileEngineId>(primaryEngine());
  const nameRef = useRef<HTMLInputElement>(null);
  const proxyRef = useRef<HTMLInputElement>(null);
  const startUrlRef = useRef<HTMLInputElement>(null);

  // Placement preselection: until the user picks a backend
  // themselves, the picker defaults to their priority node (or
  // the cloud). A manual pick survives reloads of the node list,
  // unless the picked node stops being usable.
  const placementTouched = useRef(false);
  useEffect(() => {
    if (!open) {
      placementTouched.current = false;
      return;
    }
    if (!caps.nodes || !adapter.listNodes) return;
    let cancelled = false;
    adapter
      .listNodes()
      .then((list) => {
        if (cancelled) return;
        setNodes(list);
        if (!placementTouched.current) {
          setPlacement(defaultPlacement(list));
          return;
        }
        setPlacement((current) =>
          current.startsWith("node:") &&
          !usableNodes(list).some((node) => `node:${node.id}` === current)
            ? defaultPlacement(list)
            : current,
        );
      })
      .catch(() => {
        if (!cancelled) setNodes([]);
      });
    return () => {
      cancelled = true;
    };
  }, [open, caps.nodes, adapter]);

  const onPlacementChange = (value: string) => {
    placementTouched.current = true;
    setPlacement(value);
  };
  const usable = usableNodes(nodes);
  // A node that runs a single engine gives every browser placed
  // on it that engine (the server pins it, cloud ADR-0048); the
  // picker says so quietly instead of the create failing on an
  // engine mismatch the user cannot see or choose.
  const selectedNode =
    usable.find((node) => `node:${node.id}` === placement) ?? null;
  const selectedNodeEngine = selectedNode
    ? singleNodeEngine(selectedNode)
    : null;
  // Engine choice (ADR-0027): the picker displays the engine the
  // new profile will actually run — the user's pick when the
  // placement supports it, otherwise the server's own pick for
  // that placement (platform default re-pinned to the node).
  const nodeEngines = selectedNode
    ? nodeEngineSet(selectedNode.supportedEngines)
    : null;
  const shownEngine = displayedEngine(engine, defaultEngine, nodeEngines);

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
        // Keep the catalog primary as the default.
      });
    return () => {
      cancelled = true;
    };
  }, [open, adapter]);

  const nameInvalid = nameTouched && !displayName.trim();
  const proxyInvalid =
    proxyTouched && proxyUri.trim() !== "" && !isValidProxy(proxyUri.trim());
  const startUrlInvalid =
    startUrlTouched &&
    startUrl.trim() !== "" &&
    !isValidStartUrl(startUrl.trim());
  const onNode = caps.nodes === true && placement !== "containers";
  const showPlatform = Boolean(caps.platformScreen || caps.platform);
  const showScreen = Boolean(caps.platformScreen);

  const advancedSummary = [
    proxyUri.trim() && isValidProxy(proxyUri.trim())
      ? proxySummary(proxyUri.trim())
      : "",
    startUrl.trim() && isValidStartUrl(startUrl.trim())
      ? startUrl.trim()
      : "",
    onNode
      ? (nodes.find((node) => `node:${node.id}` === placement)
          ?.displayName ?? t.backendNode)
      : "",
  ]
    .filter(Boolean)
    .join(" · ");

  const submit = async () => {
    // Field errors live inline; expanding advanced + focusing the
    // first invalid field is the feedback, no summary duplicate.
    if (proxyUri.trim() && !isValidProxy(proxyUri.trim())) {
      setProxyTouched(true);
      setAdvancedOpen(true);
      requestAnimationFrame(() => proxyRef.current?.focus());
      return;
    }
    if (startUrl.trim() && !isValidStartUrl(startUrl.trim())) {
      setStartUrlTouched(true);
      setAdvancedOpen(true);
      requestAnimationFrame(() => startUrlRef.current?.focus());
      return;
    }
    setBusy(true);
    setError("");
    const sendEngine = engineToSend({
      displayed: shownEngine,
      defaultEngine,
      nodeEngines,
      serverHasDefault: Boolean(adapter.platformDefaultEngine),
    });
    try {
      await adapter.create({
        displayName: displayName.trim(),
        ...(sendEngine ? { engine: sendEngine } : {}),
        timezone: "auto",
        language: "auto",
        ...(proxyUri.trim() ? { proxyUri: proxyUri.trim() } : {}),
        ...(startUrl.trim() ? { startUrl: startUrl.trim() } : {}),
        ...(caps.nodes
          ? placement.startsWith("node:")
            ? {
                backend: "node",
                nodeId: placement.slice(5),
                ...(showPlatform ? { platform } : {}),
              }
            : {
                backend: "containers",
                ...(showPlatform ? { platform } : {}),
                ...(showScreen ? { screen } : {}),
              }
          : {
              ...(showPlatform ? { platform } : {}),
              ...(showScreen ? { screen } : {}),
            }),
        tags,
        startImmediately: startNow,
        ...(caps.cameraPassthrough ? { cameraPassthrough } : {}),
      });
      setDisplayName("");
      setEngine(defaultEngine);
      setCameraPassthrough(false);
      setProxyUri("");
      setStartUrl("");
      setTags([]);
      setNameTouched(false);
      setProxyTouched(false);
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

  return (
    <Dialog open={open} onOpenChange={(next) => !next && !busy && onClose()}>
      <DialogContent
        className="top-0 left-0 flex h-dvh max-h-none w-full max-w-none translate-x-0 translate-y-0 flex-col gap-0 overflow-hidden rounded-none p-0 sm:top-1/2 sm:left-1/2 sm:h-auto sm:max-h-[92dvh] sm:max-w-xl sm:-translate-x-1/2 sm:-translate-y-1/2 sm:rounded-xl"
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
              <SectionHeading>{t.sectionBasic}</SectionHeading>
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
            </section>

            <Separator />

            <section className="space-y-3.5">
              <SectionHeading>{t.sectionFingerprint}</SectionHeading>
              <Field className="gap-1.5">
                <FieldLabel>{t.engine}</FieldLabel>
                <Tabs
                  value={shownEngine}
                  onValueChange={(value) => {
                    engineTouched.current = true;
                    setEngine(value as ProfileEngineId);
                  }}
                >
                  <TabsList className="grid h-9 w-full grid-cols-3">
                    {ENGINE_IDS.map((id) => (
                      <TabsTrigger
                        key={id}
                        value={id}
                        disabled={
                          nodeEngines !== null && !nodeEngines.includes(id)
                        }
                      >
                        {engineLabel(id) ?? id}
                      </TabsTrigger>
                    ))}
                  </TabsList>
                </Tabs>
                <FieldDescription className="text-xs">
                  {[
                    ...engineCapabilityLabels(t, shownEngine),
                    ...(shownEngine === defaultEngine
                      ? [t.engineDefaultBadge]
                      : []),
                  ].join(" · ")}
                </FieldDescription>
                {nodeEngines !== null &&
                  nodeEngines.length < ENGINE_IDS.length && (
                    <FieldDescription className="text-xs">
                      {t.engineUnsupportedOnNode}
                    </FieldDescription>
                  )}
              </Field>
              {showPlatform && (
                <div className="grid gap-3.5 sm:grid-cols-[1fr_11rem]">
                  <Field className="gap-1.5">
                    <FieldLabel>{t.platformLabel}</FieldLabel>
                    <Tabs value={platform} onValueChange={setPlatform}>
                      <TabsList className="grid h-9 w-full grid-cols-3">
                        {(
                          [
                            ["windows", "Windows"],
                            ["macos", "macOS"],
                            ["linux", "Linux"],
                          ] as const
                        ).map(([value, label]) => (
                          <TabsTrigger key={value} value={value}>
                            {label}
                          </TabsTrigger>
                        ))}
                      </TabsList>
                    </Tabs>
                  </Field>
                  {showScreen && (
                    <Field className="gap-1.5">
                      <FieldLabel>{t.screenLabel}</FieldLabel>
                      <Select
                        value={screen}
                        disabled={onNode}
                        onValueChange={setScreen}
                      >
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
              )}
            </section>

            <Separator />

            <AdvancedSection
              label={t.advancedSettings}
              open={advancedOpen}
              onOpenChange={setAdvancedOpen}
              summary={advancedSummary}
              error={proxyInvalid || startUrlInvalid}
            >
              <Field
                data-invalid={proxyInvalid || undefined}
                className="gap-1.5"
              >
                <FieldLabel htmlFor="create-proxy">{t.proxy}</FieldLabel>
                <InputGroup className="h-9">
                  <InputGroupInput
                    id="create-proxy"
                    ref={proxyRef}
                    className="font-mono text-xs"
                    value={proxyUri}
                    placeholder="socks5://user:pass@host:1080"
                    aria-invalid={proxyInvalid}
                    onBlur={() => setProxyTouched(true)}
                    onChange={(e) => setProxyUri(e.target.value)}
                  />
                  {proxyUri.trim() && isValidProxy(proxyUri.trim()) && (
                    <InputGroupAddon align="inline-end">
                      <Check aria-hidden className="size-4" />
                    </InputGroupAddon>
                  )}
                </InputGroup>
                {proxyInvalid && (
                  <FieldError className="text-xs">{t.proxyInvalid}</FieldError>
                )}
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
                    placeholder="https://example.com"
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
                  <FieldLabel>{t.backend}</FieldLabel>
                  <Select value={placement} onValueChange={onPlacementChange}>
                    <SelectTrigger className="h-9 w-full">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="containers">
                        {t.backendCloud}
                      </SelectItem>
                      {usable.map((node) => {
                        const engine = singleNodeEngine(node);
                        return (
                          <SelectItem
                            key={node.id}
                            value={`node:${node.id}`}
                          >
                            {t.backendNode} · {node.displayName} ·{" "}
                            {t.nodeOnline} · {node.runningProfiles}/
                            {node.capacityProfiles}
                            {node.region ? ` · ${node.region}` : ""}
                            {node.priority ? ` · ${t.nodePriority}` : ""}
                            {engine ? ` · ${nodeEngineName(engine)}` : ""}
                          </SelectItem>
                        );
                      })}
                    </SelectContent>
                  </Select>
                  {selectedNodeEngine && (
                    <FieldDescription className="text-xs">
                      {t.nodeEngineNote(nodeEngineName(selectedNodeEngine))}
                    </FieldDescription>
                  )}
                </Field>
              )}
            </AdvancedSection>

            <FieldLabel
              htmlFor="create-start-now"
              className="w-full cursor-pointer"
            >
              <Field orientation="horizontal">
                <FieldContent>
                  <FieldTitle>{t.startImmediately}</FieldTitle>
                  <FieldDescription className="text-xs">
                    {t.startImmediatelyHint}
                  </FieldDescription>
                </FieldContent>
                <Switch
                  id="create-start-now"
                  checked={startNow}
                  onCheckedChange={setStartNow}
                />
              </Field>
            </FieldLabel>

            {caps.cameraPassthrough &&
              engineSupportsCamera(shownEngine) && (
              <FieldLabel
                htmlFor="create-camera"
                className="w-full cursor-pointer"
              >
                <Field orientation="horizontal">
                  <FieldContent>
                    <FieldTitle>{t.cameraPassthrough}</FieldTitle>
                    <FieldDescription className="text-xs">
                      {t.cameraPassthroughHint}
                    </FieldDescription>
                  </FieldContent>
                  <Switch
                    id="create-camera"
                    checked={cameraPassthrough}
                    onCheckedChange={setCameraPassthrough}
                  />
                </Field>
              </FieldLabel>
            )}
          </div>

          {error && (
            <p
              role="alert"
              className="shrink-0 px-5 pt-3 text-[13px] text-destructive"
            >
              {error}
            </p>
          )}
          <DialogFooter className="mx-0 mt-0 mb-0 shrink-0 flex-row px-5 py-3.5">
            <Button
              type="button"
              variant="ghost"
              className="flex-1 sm:flex-none"
              disabled={busy}
              onClick={onClose}
            >
              {t.cancel}
            </Button>
            <Button
              type="submit"
              className="flex-[2] sm:flex-none"
              disabled={busy || !displayName.trim()}
              aria-busy={busy}
            >
              {busy ? <Loader2 className="animate-spin" /> : <Plus />}
              {busy ? t.creating : t.create}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
