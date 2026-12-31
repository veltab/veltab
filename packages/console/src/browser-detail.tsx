/**
 * Browser detail page (@veltab/console): a single-browser
 * workbench. Top row: back, inline name, status pill, open-in-tab,
 * start/stop. Left column: remote screen with the watch/takeover
 * operation band and a one-line subordinate facts strip. Right rail:
 * three inspector tabs — runtime (proxy, lifecycle, identity,
 * then a compact metrics strip), fingerprint (check on top, then
 * platform fields), access (connection endpoints, then stored
 * assets) — with per-row saves and no global save bar.
 * Sync is event-driven (adapter subscribeEvents) with a >=120s
 * fallback poll; field drafts follow pushed detail only while not
 * dirty, and row actions update optimistically with rollback.
 * Edition differences are adapter capabilities, not forks.
 */
import { Button } from "@veltab/ui/components/ui/button";
import { cn } from "@veltab/ui/lib/utils";
import { Input } from "@veltab/ui/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@veltab/ui/components/ui/select";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@veltab/ui/components/ui/dropdown-menu";
import { Separator } from "@veltab/ui/components/ui/separator";
import { Skeleton } from "@veltab/ui/components/ui/skeleton";
import { Switch } from "@veltab/ui/components/ui/switch";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@veltab/ui/components/ui/tooltip";
import {
  ArrowLeft,
  Bot,
  Camera,
  Check,
  ChevronRight,
  Clock,
  Copy,
  ExternalLink,
  Eye,
  Hand,
  Info,
  Loader2,
  MoreVertical,
  PanelLeft,
  Play,
  Plus,
  RefreshCw,
  Square,
  Trash2,
  X,
} from "lucide-react";
import { Fragment, useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import type {
  BrowserAdapter,
  BrowserProfile,
  ProfileMetrics,
  ProfileOperation,
  ProxyCheckResult,
  ProxyInfo,
  RemoteSession,
  SelfcheckItem,
  UpdateBrowserInput,
} from "./adapter";
import { apiErrorText, errorReason } from "./api-error";
import {
  ExtensionsDialog,
  LogsDiskDialog,
  SelfcheckDialog,
  VaultDialog,
} from "./browser-detail-dialogs";
import {
  DETAIL_FALLBACK_POLL_MS,
  mergeProfileEvent,
  subscribeConsoleEvents,
} from "./browser-detail-workbench";
import {
  closeDetailDialog,
  initialDetailDialogState,
  openDetailDialog,
  resolveDetailDialog,
  type DetailDialog,
} from "./detail-dialog-state";
import { BrowserRail } from "./browser-rail";
import {
  chromeVersionLabel,
  engineLabel,
  engineSupportsCamera,
  engineSupportsCdp,
  engineSupportsPlaywright,
  ErrorRetry,
  formatDate,
  quotaStopReason,
  placementRegionLabel,
  platformLabel,
  QuotaStopNotice,
  SCREEN_OPTIONS,
  screenLabel,
  STARTING_POLL_INTERVAL_MS,
  StatusPill,
  stopRemoteHeartbeat,
  TagPill,
  takeLiveIntent,
  useVisiblePolling,
} from "./browser-shared";
import { ActivityCenter } from "./activity-center";
import { CloneBrowserDialog } from "./clone-browser-dialog";
import { ConfirmDialog } from "./confirm-dialog";
import { messages, type Locale, type Messages } from "./i18n/index";
import { LanguageSelect, TimezoneSelect } from "./locale-select";
import { recordedExit } from "./proxy-selection";
import {
  composeProxyUri,
  defaultProxyPort,
  isValidProxy,
  parseProxyUri,
  parseProxyUriParts,
  type ProxyScheme,
} from "./proxy-uri";
import { RemotePlayer } from "./remote-player";
import { StartProgressSteps } from "./start-progress";
import { hasStartProgress } from "./start-progress-logic";
import {
  modeAfterControlExit,
  nextNullLeasePolls,
  reconnectDelayMs,
  reissueFallbackMode,
  reissueMode,
  restoreLiveMode,
  shouldExitControlView,
  shouldHoldLiveSession,
  type ControlExitReason,
} from "./remote-player-logic";
import { SnapshotsDialog } from "./snapshots-dialog";
import type { ToastFn } from "./toast";
import { QuotaHoursDialog, useQuotaBuyAction, useQuotaGate } from "./quota-gate";
import { useUpgradeGate } from "./upgrade-gate";

const DETAIL_RAIL_OPEN_KEY = "veltab.detailRail.open";

/**
 * Insights refresh cadence: metrics and the operation stream move
 * slowly, so 15s is enough even though /metrics measures a live
 * status round-trip on every call.
 */
const INSIGHTS_POLL_MS = 15_000;

function fieldSources(profile: BrowserProfile) {
  return {
    timezone: profile.timezoneAuto ? "auto" : profile.timezone,
    language: profile.languageAuto ? "auto" : profile.language,
    platform: profile.platform ?? "windows",
    screen: profile.screen ?? "1920x1080",
  };
}

/**
 * Only emit the screen field when it is enabled and differs from
 * the current detail value. (The fingerprint platform is not
 * editable: it is fixed to Windows at creation, ADR-0048.)
 */
function screenPatch(
  form: { screen: string },
  base: { screen: string },
  showScreen: boolean,
): Pick<UpdateBrowserInput, "screen"> {
  const body: Pick<UpdateBrowserInput, "screen"> = {};
  if (showScreen && form.screen !== base.screen) body.screen = form.screen;
  return body;
}

function splitProxy(value: string): { scheme: ProxyScheme; address: string } {
  const parsed = parseProxyUri(value);
  // No stored proxy (or an unparseable one): the form starts on SOCKS5,
  // the protocol users overwhelmingly paste in.
  return parsed ?? { scheme: "socks5", address: value };
}

function isMaskedAddress(address: string): boolean {
  return /(?:\*{3}|•{3,})[@:]/.test(address);
}

function formatRuntime(t: Messages, seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  if (s < 60) return t.secondsShort(s);
  const m = Math.floor(s / 60);
  if (m < 60) return t.minutesShort(m);
  return t.hoursShort((s / 3600).toFixed(1));
}

/** Skeleton blocks reserve their final size from the first paint
 * but only fade in after `delayMs`, so fast loads never flash. */
function useDelayedVisible(active: boolean, delayMs = 200): boolean {
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    if (!active) {
      setVisible(false);
      return;
    }
    const timer = setTimeout(() => setVisible(true), delayMs);
    return () => clearTimeout(timer);
  }, [active, delayMs]);
  return visible;
}

function useLeaseClock(expiresAt: string | null): string | null {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!expiresAt) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [expiresAt]);
  if (!expiresAt) return null;
  const msLeft = Math.max(0, new Date(expiresAt).getTime() - now);
  return `${String(Math.floor(msLeft / 60000)).padStart(2, "0")}:${String(
    Math.floor((msLeft % 60000) / 1000),
  ).padStart(2, "0")}`;
}

function LeaseCountdown({
  expiresAt,
  format,
}: {
  expiresAt: string;
  format: (clock: string) => string;
}) {
  const clock = useLeaseClock(expiresAt);
  if (!clock) return null;
  return (
    <span className="flex h-6 items-center rounded-md border border-warning/40 bg-warning-muted px-1.5 font-mono text-[11px] tabular-nums text-warning-muted-foreground">
      {format(clock)}
    </span>
  );
}

/** Reject after `ms` so a hung request surfaces the retry state
 * instead of an endless skeleton. The underlying request may still
 * land later; the next poll clears the error. */
function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([
    promise.finally(() => {
      if (timer !== undefined) clearTimeout(timer);
    }),
    new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error("timeout")), ms);
    }),
  ]);
}

function DetailSkeleton({ visible }: { visible: boolean }) {
  return (
    <div
      aria-hidden
      className={`transition-opacity duration-200 motion-reduce:transition-none ${
        visible ? "opacity-100" : "opacity-0"
      }`}
    >
      <div className="flex items-center gap-2 py-2">
        <Skeleton className="size-8 shrink-0 rounded-lg" />
        <Skeleton className="h-7 w-48 max-w-[40%]" />
        <Skeleton className="h-5 w-16 rounded-full" />
        <span className="flex-1" />
        <Skeleton className="size-8 shrink-0 rounded-lg" />
        <Skeleton className="size-8 shrink-0 rounded-lg" />
      </div>
      <div className="flex min-h-0 flex-1 flex-col gap-6 lg:flex-row">
        <div className="flex min-w-0 flex-1 flex-col gap-3">
          <Skeleton className="min-h-[280px] flex-1 rounded-xl" />
          <Skeleton className="h-8 w-full rounded-lg" />
          <Skeleton className="h-4 w-64 max-w-full" />
        </div>
        <div className="w-full shrink-0 space-y-5 pr-2 lg:w-[380px]">
          {Array.from({ length: 4 }, (_, section) => (
            <div key={section} className="space-y-2">
              <Skeleton className="h-4 w-24" />
              {Array.from({ length: 3 }, (_, row) => (
                <div key={row} className="flex items-center gap-3">
                  <Skeleton className="h-4 w-16 shrink-0" />
                  <Skeleton className="h-4 flex-1" />
                </div>
              ))}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

function useFieldAction(t: Messages, onError?: (error: unknown) => boolean) {
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState("");
  const savingRef = useRef(false);
  const onErrorRef = useRef(onError);
  onErrorRef.current = onError;
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () => () => {
      if (timerRef.current) clearTimeout(timerRef.current);
    },
    [],
  );
  const run = useCallback(
    async (fn: () => Promise<void>): Promise<boolean> => {
      if (savingRef.current) return false;
      savingRef.current = true;
      setSaving(true);
      setError("");
      try {
        await fn();
        setSaved(true);
        if (timerRef.current) clearTimeout(timerRef.current);
        timerRef.current = setTimeout(() => setSaved(false), 1600);
        return true;
      } catch (e) {
        if (onErrorRef.current?.(e)) {
          return false;
        }
        setError(apiErrorText(e, t, t.actionFailed));
        return false;
      } finally {
        savingRef.current = false;
        setSaving(false);
      }
    },
    [t],
  );
  return { saving, saved, error, setError, run };
}

function useCommittedField<T>({
  source,
  onCommit,
  t,
  normalize,
  onError,
}: {
  source: T;
  onCommit: (value: T) => Promise<void>;
  t: Messages;
  normalize?: (value: T) => T;
  onError?: (error: unknown) => boolean;
}) {
  const norm = normalize ?? ((value: T) => value);
  const [draft, setDraft] = useState<T>(source);
  const [dirty, setDirty] = useState(false);
  const dirtyRef = useRef(false);
  const handledErrorRef = useRef(false);
  const sourceRef = useRef(source);
  sourceRef.current = source;
  const action = useFieldAction(t, (e) => {
    const handled = Boolean(onError?.(e));
    handledErrorRef.current = handled;
    return handled;
  });

  useEffect(() => {
    if (!dirtyRef.current) setDraft(source);
  }, [source]);

  const markEdited = (next: T) => {
    dirtyRef.current = true;
    setDirty(true);
    setDraft(next);
  };

  const clearDirty = () => {
    dirtyRef.current = false;
    setDirty(false);
  };

  const reset = () => {
    dirtyRef.current = false;
    setDirty(false);
    setDraft(sourceRef.current);
    action.setError("");
  };

  const submitValue = async (raw?: T): Promise<boolean> => {
    const candidate = raw === undefined ? draft : raw;
    const next = norm(candidate);
    const base = norm(sourceRef.current);
    if (Object.is(next, base)) {
      clearDirty();
      setDraft(base);
      return true;
    }
    handledErrorRef.current = false;
    const ok = await action.run(async () => {
      await onCommit(next);
    });
    if (ok) {
      clearDirty();
    } else if (handledErrorRef.current) {
      reset();
    }
    return ok;
  };

  return {
    draft,
    dirty,
    saving: action.saving,
    saved: action.saved,
    error: action.error,
    setError: action.setError,
    markEdited,
    clearDirty,
    reset,
    submitValue,
    setDraft,
  };
}

function FieldSaved() {
  return <Check aria-hidden className="size-3.5 shrink-0 text-[var(--vt-status-running)]" />;
}

function Row({
  label,
  children,
  action,
}: {
  label: ReactNode;
  children?: ReactNode;
  action?: ReactNode;
}) {
  return (
    <div className="flex min-h-8 items-center gap-2 py-2">
      <span className="w-20 shrink-0 text-[11px] leading-4 text-muted-foreground">{label}</span>
      <div className="min-w-0 flex-1 text-[12px] leading-[18px]">{children}</div>
      {action && <span className="flex shrink-0 items-center gap-1">{action}</span>}
    </div>
  );
}

/**
 * Editable rail values wear a field look — a one-step fill on top of the
 * base control's hairline border and brand focus ring — so they read as
 * editable next to bare read-only text, which stays unboxed. The base
 * Input/SelectTrigger already carry border-input and the focus ring;
 * the rail editors used to override both away with transparent classes.
 */
const FIELD_CLASS = "bg-muted/40 hover:bg-muted/70 dark:hover:bg-input/50";

function Section({
  title,
  hint,
  children,
}: {
  title: ReactNode;
  hint?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="pb-4">
      <h2 className="flex items-baseline gap-2 pb-2 text-[13px] leading-[18px] font-semibold tracking-tight">
        {title}
        {hint && <span className="text-[11px] font-normal text-muted-foreground">{hint}</span>}
      </h2>
      <div className="divide-y divide-border/70">{children}</div>
    </section>
  );
}

/**
 * Runtime metrics as one compact strip at the foot of the Runtime
 * tab: plain label/value pairs in a two-column grid with tabular
 * numerals and no section rows. Resources span both columns.
 */
function MetricsStrip({ t, metrics }: { t: Messages; metrics: ProfileMetrics }) {
  const items: { label: string; value: string; wide?: boolean }[] = [];
  if (metrics.statusLatencyMs != null) {
    items.push({ label: t.metricsStatusLatency, value: `${metrics.statusLatencyMs} ms` });
  }
  if (metrics.avgOperationLatencyMs != null) {
    items.push({ label: t.metricsAvgLatency, value: `${metrics.avgOperationLatencyMs} ms` });
  }
  if (metrics.p95OperationLatencyMs != null) {
    items.push({ label: t.metricsP95Latency, value: `${metrics.p95OperationLatencyMs} ms` });
  }
  if (metrics.operationsLast24h != null) {
    items.push({
      label: t.metricsOperations24h,
      value: `${metrics.operationsLast24h}${
        metrics.operationsErrors24h ? ` · ${metrics.operationsErrors24h} ${t.opStreamFailed}` : ""
      }`,
    });
  }
  if (metrics.uptimeSeconds != null) {
    items.push({ label: t.metricsUptime, value: formatRuntime(t, metrics.uptimeSeconds) });
  }
  if (metrics.resources) {
    items.push({
      label: t.metricsResources,
      wide: true,
      value: `${metrics.resources.vcpu} vCPU · ${Math.round(metrics.resources.memoryMib / 1024)} GiB ${t.metricsMemory} · ${Math.round(metrics.resources.diskMb / 1024)} GiB ${t.metricsDisk}`,
    });
  }
  if (items.length === 0) return null;
  return (
    <section className="pb-4">
      <h2 className="pb-2 text-[11px] leading-4 font-medium text-muted-foreground">
        {t.metricsTitle}
      </h2>
      <div className="grid grid-cols-2 gap-x-3 gap-y-2.5">
        {items.map((item) => (
          <div key={item.label} className={item.wide ? "col-span-2" : undefined}>
            <div className="text-[10px] leading-[14px] text-muted-foreground">{item.label}</div>
            <div className="truncate font-mono text-xs leading-[18px] tabular-nums">
              {item.value}
            </div>
          </div>
        ))}
      </div>
    </section>
  );
}

function TopNameInput({
  t,
  source,
  disabled,
  onCommit,
}: {
  t: Messages;
  source: string;
  disabled: boolean;
  onCommit: (value: string) => Promise<void>;
}) {
  const field = useCommittedField({
    source,
    onCommit,
    t,
    normalize: (value) => value.trim(),
  });
  const submit = () => {
    if (!field.draft.trim()) {
      field.reset();
      return;
    }
    void field.submitValue();
  };
  return (
    <div className="min-w-0 max-w-80">
      <div className="flex min-w-0 items-center gap-2">
        {/* Content-fit width: a hidden sizer in the same grid cell
            measures the draft in the input's own type; size={1}
            keeps the input's intrinsic width out of the sizing.
            The sizer carries the input's padding plus a little
            breathing room; min/max bounds live on the wrappers. */}
        <div className="inline-grid min-w-12 max-w-full">
          <span
            aria-hidden
            className="invisible col-start-1 row-start-1 min-w-0 overflow-hidden pr-5 pl-1.5 text-[15px] font-semibold whitespace-pre"
          >
            {field.draft || " "}
          </span>
          <Input
            size={1}
            value={field.draft}
            disabled={disabled || field.saving}
            aria-label={t.name}
            spellCheck={false}
            className="col-start-1 row-start-1 h-7 min-w-0 truncate border-transparent bg-transparent px-1.5 text-[15px] font-semibold hover:border-input focus-visible:border-ring focus-visible:bg-muted/40"
            aria-invalid={field.error ? true : undefined}
            onChange={(e) => field.markEdited(e.target.value)}
            onBlur={submit}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                submit();
              } else if (e.key === "Escape") {
                e.preventDefault();
                field.reset();
              }
            }}
          />
        </div>
        {field.saved && <FieldSaved />}
      </div>
      {field.error && <p className="px-2 text-xs text-destructive">{field.error}</p>}
    </div>
  );
}

function InputFieldRow({
  t,
  label,
  source,
  onCommit,
  disabled,
  mono,
  placeholder,
  id,
}: {
  t: Messages;
  label: string;
  source: string;
  onCommit: (value: string) => Promise<void>;
  disabled: boolean;
  mono?: boolean;
  placeholder?: string;
  id?: string;
}) {
  const field = useCommittedField({
    source,
    onCommit,
    t,
    normalize: (value) => value.trim(),
  });
  return (
    <Row label={label} action={field.saved ? <FieldSaved /> : undefined}>
      <Input
        id={id}
        value={field.draft}
        disabled={disabled || field.saving}
        aria-label={label}
        spellCheck={mono ? false : undefined}
        placeholder={placeholder}
        className={`h-7 px-2 ${mono ? "font-mono text-xs" : "text-[13px]"} ${FIELD_CLASS}`}
        aria-invalid={field.error ? true : undefined}
        onChange={(e) => field.markEdited(e.target.value)}
        onBlur={() => void field.submitValue()}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            void field.submitValue();
          } else if (e.key === "Escape") {
            e.preventDefault();
            field.reset();
          }
        }}
      />
      {field.error && <p className="px-2 pt-0.5 text-xs text-destructive">{field.error}</p>}
    </Row>
  );
}

function NumberFieldRow({
  t,
  label,
  source,
  unit,
  onCommit,
  disabled,
  id,
}: {
  t: Messages;
  label: string;
  source: string;
  unit: string;
  onCommit: (value: string) => Promise<void>;
  disabled: boolean;
  id?: string;
}) {
  const field = useCommittedField({
    source,
    onCommit,
    t,
    normalize: (value) => value.trim(),
  });
  return (
    <Row label={label} action={field.saved ? <FieldSaved /> : undefined}>
      <div className="flex items-center gap-1.5">
        <Input
          id={id}
          type="number"
          min={0}
          value={field.draft}
          disabled={disabled || field.saving}
          aria-label={label}
          className={`h-7 w-16 px-2 font-mono text-xs ${FIELD_CLASS}`}
          aria-invalid={field.error ? true : undefined}
          onChange={(e) => field.markEdited(e.target.value)}
          onBlur={() => void field.submitValue()}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              void field.submitValue();
            } else if (e.key === "Escape") {
              e.preventDefault();
              field.reset();
            }
          }}
        />
        <span className="text-xs text-muted-foreground">{unit}</span>
      </div>
      {field.error && <p className="px-2 pt-0.5 text-xs text-destructive">{field.error}</p>}
    </Row>
  );
}

function SelectFieldRow({
  t,
  label,
  source,
  options,
  onCommit,
  disabled,
}: {
  t: Messages;
  label: string;
  source: string;
  options: readonly { value: string; label: string }[];
  onCommit: (value: string) => Promise<void>;
  disabled: boolean;
}) {
  const field = useCommittedField({ source, onCommit, t });
  return (
    <Row label={label} action={field.saved ? <FieldSaved /> : undefined}>
      <Select
        value={field.draft}
        disabled={disabled || field.saving}
        onValueChange={(next) => {
          field.markEdited(next);
          void field.submitValue(next);
        }}
      >
        <SelectTrigger aria-label={label} className={`h-7 w-full px-2 text-[13px] ${FIELD_CLASS}`}>
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {options.map((option) => (
            <SelectItem key={option.value} value={option.value}>
              {option.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      {field.error && <p className="px-2 pt-0.5 text-xs text-destructive">{field.error}</p>}
    </Row>
  );
}

function TimezoneFieldRow({
  t,
  locale,
  source,
  actual,
  disabled,
  calibrateDisabled,
  onCommit,
  onCalibrate,
}: {
  t: Messages;
  locale: Locale;
  source: string;
  actual: string;
  disabled: boolean;
  calibrateDisabled: boolean;
  onCommit: (value: string) => Promise<void>;
  onCalibrate: () => Promise<string>;
}) {
  const field = useCommittedField({ source, onCommit, t });
  const [calibrating, setCalibrating] = useState(false);
  const [calMessage, setCalMessage] = useState<{
    text: string;
    error?: boolean;
  } | null>(null);
  const calibrate = async () => {
    if (calibrating) return;
    setCalibrating(true);
    setCalMessage(null);
    try {
      const text = await onCalibrate();
      setCalMessage({ text });
    } catch (e) {
      setCalMessage({
        text: apiErrorText(e, t, t.actionFailed),
        error: true,
      });
    } finally {
      setCalibrating(false);
    }
  };
  return (
    <>
      <Row
        label={t.timezone}
        action={
          <>
            {field.saved && <FieldSaved />}
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  type="button"
                  size="icon-sm"
                  variant="ghost"
                  aria-label={t.calibrateTzLang}
                  disabled={calibrateDisabled || calibrating}
                  onClick={() => void calibrate()}
                >
                  <RefreshCw className={calibrating ? "animate-spin" : undefined} />
                </Button>
              </TooltipTrigger>
              <TooltipContent>{t.calibrateTzLang}</TooltipContent>
            </Tooltip>
          </>
        }
      >
        <div className="flex min-w-0 items-center gap-2">
          <TimezoneSelect
            locale={locale}
            disabled={disabled || field.saving}
            value={field.draft}
            autoActual={actual}
            triggerClassName={`h-7 min-w-0 px-2 text-[13px] ${FIELD_CLASS}`}
            onChange={(next) => {
              field.markEdited(next);
              void field.submitValue(next);
            }}
          />
        </div>
        {field.error && <p className="px-2 pt-0.5 text-xs text-destructive">{field.error}</p>}
      </Row>
      {calMessage && (
        <p
          className={`px-2 pb-1 text-xs ${
            calMessage.error ? "text-destructive" : "text-muted-foreground"
          }`}
        >
          {calMessage.text}
        </p>
      )}
    </>
  );
}

function LanguageFieldRow({
  t,
  locale,
  source,
  actual,
  disabled,
  onCommit,
}: {
  t: Messages;
  locale: Locale;
  source: string;
  actual: string;
  disabled: boolean;
  onCommit: (value: string) => Promise<void>;
}) {
  const field = useCommittedField({ source, onCommit, t });
  return (
    <Row label={t.language} action={field.saved ? <FieldSaved /> : undefined}>
      <div className="flex min-w-0 items-center gap-2">
        <LanguageSelect
          locale={locale}
          disabled={disabled || field.saving}
          value={field.draft}
          autoActual={actual}
          triggerClassName={`h-7 min-w-0 px-2 text-[13px] ${FIELD_CLASS}`}
          onChange={(next) => {
            field.markEdited(next);
            void field.submitValue(next);
          }}
        />
      </div>
      {field.error && <p className="px-2 pt-0.5 text-xs text-destructive">{field.error}</p>}
    </Row>
  );
}

function SwitchFieldRow({
  t,
  label,
  source,
  valueText,
  disabled,
  onCommit,
  onError,
}: {
  t: Messages;
  label: string;
  source: boolean;
  valueText?: string;
  disabled: boolean;
  onCommit: (value: boolean) => Promise<void>;
  onError?: (error: unknown) => boolean;
}) {
  const field = useCommittedField({ source, onCommit, t, onError });
  return (
    <Row
      label={label}
      action={
        <Switch
          aria-label={label}
          checked={field.draft}
          disabled={disabled || field.saving}
          onCheckedChange={(checked) => {
            field.markEdited(checked);
            void field.submitValue(checked);
          }}
        />
      }
    >
      <div className="flex items-center gap-2">
        {valueText && <span className="truncate text-xs text-muted-foreground">{valueText}</span>}
        {field.saved && <FieldSaved />}
      </div>
      {field.error && <p className="pt-0.5 text-xs text-destructive">{field.error}</p>}
    </Row>
  );
}

function TagsRow({
  t,
  tags,
  canEdit,
  disabled,
  onCommit,
}: {
  t: Messages;
  tags: string[];
  canEdit: boolean;
  disabled: boolean;
  onCommit: (tags: string[]) => Promise<void>;
}) {
  const [localTags, setLocalTags] = useState(tags);
  const [adding, setAdding] = useState(false);
  const [newTag, setNewTag] = useState("");
  const dirtyRef = useRef(false);
  const action = useFieldAction(t);

  useEffect(() => {
    if (!dirtyRef.current) setLocalTags(tags);
  }, [tags]);

  const commit = async (next: string[]) => {
    dirtyRef.current = true;
    setLocalTags(next);
    const ok = await action.run(async () => {
      await onCommit(next);
    });
    if (ok) dirtyRef.current = false;
  };

  const addTag = () => {
    const value = newTag.trim();
    if (!value) {
      setAdding(false);
      setNewTag("");
      return;
    }
    if (localTags.some((tag) => tag.toLowerCase() === value.toLowerCase())) {
      setNewTag("");
      return;
    }
    setAdding(false);
    setNewTag("");
    void commit([...localTags, value]);
  };

  return (
    <Row
      label={t.tags}
      action={
        <>
          {action.saved && <FieldSaved />}
          {!adding && (
            <Button
              type="button"
              size="icon-xs"
              variant="ghost"
              aria-label={t.addTag}
              disabled={!canEdit || disabled || action.saving}
              onClick={() => setAdding(true)}
            >
              <Plus />
            </Button>
          )}
        </>
      }
    >
      <div className="flex flex-wrap items-center gap-1.5">
        {localTags.map((tag) => (
          <span key={tag} className="group inline-flex items-center gap-0.5">
            <TagPill label={tag} />
            {canEdit && (
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                aria-label={`${t.remove} ${tag}`}
                disabled={disabled || action.saving}
                className="size-4 p-0 opacity-0 group-hover:opacity-100 focus-visible:opacity-100"
                onClick={() => void commit(localTags.filter((item) => item !== tag))}
              >
                <X className="size-3" />
              </Button>
            )}
          </span>
        ))}
        {adding && (
          <Input
            autoFocus
            value={newTag}
            disabled={disabled || action.saving}
            aria-label={t.addTag}
            placeholder={t.tagsHint}
            className="h-6 w-28 px-1.5 text-xs"
            onChange={(e) => setNewTag(e.target.value)}
            onBlur={() => {
              setAdding(false);
              setNewTag("");
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                addTag();
              } else if (e.key === "Escape") {
                e.preventDefault();
                setAdding(false);
                setNewTag("");
              }
            }}
          />
        )}
        {localTags.length === 0 && !adding && <span className="text-muted-foreground">—</span>}
      </div>
      {action.error && <p className="pt-0.5 text-xs text-destructive">{action.error}</p>}
    </Row>
  );
}

function ProxyFields({
  t,
  sourceValue,
  disabled,
  running,
  onSave,
}: {
  t: Messages;
  sourceValue: string;
  disabled: boolean;
  running: boolean;
  onSave: (proxyUri: string | null, wasRunning: boolean) => Promise<void>;
}) {
  const action = useFieldAction(t);
  const source = splitProxy(sourceValue);
  const sourceScheme = source.scheme;
  const sourceAddress = source.address;
  const [scheme, setScheme] = useState<ProxyScheme>(sourceScheme);
  const [address, setAddress] = useState(sourceAddress);
  const [link, setLink] = useState("");
  const [linkInvalid, setLinkInvalid] = useState(false);
  const dirtyRef = useRef(false);

  useEffect(() => {
    if (!dirtyRef.current) {
      setScheme(sourceScheme);
      setAddress(sourceAddress);
      setLink("");
      setLinkInvalid(false);
    }
  }, [sourceScheme, sourceAddress]);

  const submit = async (nextScheme: string, nextAddress: string) => {
    if (action.saving) return;
    const trimmed = nextAddress.trim();
    if (trimmed === sourceAddress.trim() && nextScheme === sourceScheme) {
      dirtyRef.current = false;
      action.setError("");
      setScheme(sourceScheme);
      setAddress(sourceAddress);
      return;
    }
    if (trimmed === "" && sourceAddress.trim() === "") {
      dirtyRef.current = false;
      action.setError("");
      setScheme(nextScheme as ProxyScheme);
      setAddress("");
      return;
    }
    let uri: string | null;
    if (trimmed === "") {
      uri = null;
    } else {
      if (isMaskedAddress(trimmed)) {
        action.setError(t.proxyMaskedReenter);
        return;
      }
      uri = composeProxyUri(nextScheme, trimmed);
      if (!isValidProxy(uri)) {
        action.setError(t.proxyInvalid);
        return;
      }
    }
    dirtyRef.current = true;
    setScheme(nextScheme as ProxyScheme);
    setAddress(nextAddress);
    const ok = await action.run(async () => {
      await onSave(uri, running);
    });
    if (ok) dirtyRef.current = false;
  };

  const commitAddress = () => {
    void submit(scheme, address);
  };

  /** Paste-a-link: a full proxy URI fills the protocol and address fields. */
  const onLinkChange = (value: string) => {
    setLink(value);
    const parts = value.trim() ? parseProxyUriParts(value) : null;
    setLinkInvalid(value.includes("://") && !parts);
    if (!parts) return;
    const nextScheme: ProxyScheme = parts.protocol === "socks5h" ? "socks5" : parts.protocol;
    // The address field carries the credentials inline; re-encode them so
    // the composed URI round-trips even when they contain reserved chars.
    const auth = parts.username
      ? `${encodeURIComponent(parts.username)}${parts.password ? `:${encodeURIComponent(parts.password)}` : ""}@`
      : "";
    const host = parts.host.includes(":") ? `[${parts.host}]` : parts.host;
    const nextAddress = `${auth}${host}:${parts.port ?? defaultProxyPort(parts.protocol)}`;
    dirtyRef.current = true;
    setScheme(nextScheme);
    setAddress(nextAddress);
    void submit(nextScheme, nextAddress);
  };

  return (
    <>
      <Row label={t.proxyLibUri}>
        <Input
          value={link}
          disabled={disabled || action.saving}
          aria-label={t.proxyLibUri}
          spellCheck={false}
          placeholder={t.proxyLibUriPlaceholder}
          className={`h-7 px-2 font-mono text-xs ${FIELD_CLASS}`}
          aria-invalid={linkInvalid ? true : undefined}
          onChange={(e) => onLinkChange(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Escape") {
              e.preventDefault();
              setLink("");
              setLinkInvalid(false);
            }
          }}
        />
        {linkInvalid && (
          <p className="px-2 pt-0.5 text-xs text-destructive">{t.proxyLibUriInvalid}</p>
        )}
      </Row>
      <Row label={t.protocol}>
        <Select
          value={scheme}
          disabled={disabled || action.saving}
          onValueChange={(next) => {
            dirtyRef.current = true;
            setScheme(next as ProxyScheme);
            void submit(next, address);
          }}
        >
          <SelectTrigger
            aria-label={t.protocol}
            className={`h-7 w-full px-2 text-[13px] ${FIELD_CLASS}`}
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="http">HTTP</SelectItem>
            <SelectItem value="https">HTTPS</SelectItem>
            <SelectItem value="socks4">SOCKS4</SelectItem>
            <SelectItem value="socks5">SOCKS5</SelectItem>
          </SelectContent>
        </Select>
      </Row>
      <Row label={t.address} action={action.saved ? <FieldSaved /> : undefined}>
        <Input
          value={address}
          disabled={disabled || action.saving}
          aria-label={t.address}
          spellCheck={false}
          placeholder={t.proxyAddressPlaceholder}
          className={`h-7 px-2 font-mono text-xs ${FIELD_CLASS}`}
          aria-invalid={action.error ? true : undefined}
          onChange={(e) => {
            dirtyRef.current = true;
            setAddress(e.target.value);
          }}
          onBlur={commitAddress}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              commitAddress();
            } else if (e.key === "Escape") {
              e.preventDefault();
              dirtyRef.current = false;
              action.setError("");
              setAddress(sourceAddress);
              setScheme(sourceScheme);
            }
          }}
        />
        {action.error && <p className="px-2 pt-0.5 text-xs text-destructive">{action.error}</p>}
      </Row>
    </>
  );
}

function IconCopyButton({
  t,
  value,
  label,
  disabled,
}: {
  t: Messages;
  value: string;
  label?: string;
  disabled?: boolean;
}) {
  const [copied, setCopied] = useState(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () => () => {
      if (timerRef.current) clearTimeout(timerRef.current);
    },
    [],
  );
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      if (timerRef.current) clearTimeout(timerRef.current);
      timerRef.current = setTimeout(() => setCopied(false), 1600);
    } catch {
      // Clipboard API may be unavailable or denied in non-secure/restricted contexts.
    }
  };
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          type="button"
          size="icon-sm"
          variant="ghost"
          aria-label={label ?? t.copy}
          disabled={disabled}
          onClick={() => void copy()}
        >
          {copied ? <Check className="text-[var(--vt-status-running)]" /> : <Copy />}
        </Button>
      </TooltipTrigger>
      <TooltipContent>{copied ? t.copied : (label ?? t.copy)}</TooltipContent>
    </Tooltip>
  );
}

export function BrowserDetail({
  adapter,
  locale,
  profileId,
  initialProfile,
  canOperate = true,
  detailUrlFor,
  urlTab,
  urlDialog,
  toast,
  onBack,
  onChanged,
  onSelectProfile,
  brand,
  railUser,
}: {
  adapter: BrowserAdapter;
  locale: Locale;
  profileId: string;
  /** Row the list already has: rendered immediately (actions locked)
   * while the full detail loads silently behind it, so opening a
   * browser never flashes a skeleton. */
  initialProfile?: BrowserProfile | null;
  canOperate?: boolean;
  /** Builds a profile's bare detail URL (/browsers/<id>); the
   * console appends /<view> segments for the open-in-new-tab
   * actions on the rail and the inspector entries. */
  detailUrlFor?: (profileId: string) => string;
  /** Inspector tab named by the detail URL (/browsers/<id>/assets). */
  urlTab?: "fingerprint" | "assets";
  /** Dialog named by the detail URL (/browsers/<id>/snapshots);
   * null means the URL names no dialog (Back to the bare detail). */
  urlDialog?: "snapshots" | "vault" | "extensions" | "logs" | null;
  toast?: ToastFn;
  onBack: () => void;
  onChanged?: () => Promise<void> | void;
  /** When supplied, renders the collapsible left BrowserRail for switching profiles in place. */
  onSelectProfile?: (id: string) => void;
  /** Brand block shown at the top of the left switcher rail. */
  brand?: ReactNode;
  /** Account row shown at the bottom of the left switcher rail. */
  railUser?: { name: string; detail?: string };
}) {
  const t = messages(locale);
  const caps = adapter.capabilities;
  const openUpgrade = useUpgradeGate();
  const quotaGate = useQuotaGate();
  const quotaBuyAction = useQuotaBuyAction();
  const [quotaDialogOpen, setQuotaDialogOpen] = useState(false);
  const showScreen = Boolean(caps.platformScreen);
  const initial = initialProfile?.id === profileId ? initialProfile : null;
  const [detail, setDetail] = useState<BrowserProfile | null>(initial);
  const [hydrated, setHydrated] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [busyAction, setBusyAction] = useState("");
  // Dialog state is derived, not synchronized: the URL names the
  // dialog (ADR-0045) and resolveDetailDialog layers the user's
  // hand-opened dialog and dismissal on top of it. No effect
  // writes this state, so a cold-loaded deep link opens its
  // dialog on the first render no matter when the profile data
  // loads, and a dismissed dialog cannot be reopened by a data
  // refresh. A route or profile change resets both layers: a
  // dismissal belongs to the URL that named the dialog, a
  // hand-opened dialog to the profile it was opened on.
  const [dialogState, setDialogState] = useState(initialDetailDialogState);
  const [dialogContext, setDialogContext] = useState({ profileId, urlDialog });
  if (dialogContext.profileId !== profileId || dialogContext.urlDialog !== urlDialog) {
    setDialogContext({ profileId, urlDialog });
    setDialogState(initialDetailDialogState);
  }
  const dialog = resolveDetailDialog(dialogState, urlDialog);
  const openDialog = (next: DetailDialog) =>
    setDialogState((state) => openDetailDialog(state, next));
  const closeDialog = () => setDialogState((state) => closeDetailDialog(state, urlDialog));
  const [railOpen, setRailOpen] = useState(true);
  const [inspectorTab, setInspectorTab] = useState<"runtime" | "fingerprint" | "assets">(
    () => urlTab ?? "runtime",
  );
  // URL-driven tab sub-views (deep links, Back/Forward between
  // detail URLs): when the host's route segment changes, follow
  // it. Unlike the dialogs above, the tab has no second writer,
  // so a plain prop-change effect is enough here.
  useEffect(() => {
    if (urlTab) setInspectorTab(urlTab);
  }, [urlTab]);
  const [previewFailed, setPreviewFailed] = useState(false);
  const [isDesktop, setIsDesktop] = useState(true);
  const [railReloadKey, setRailReloadKey] = useState(0);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [confirmForce, setConfirmForce] = useState(false);
  const [live, setLive] = useState<RemoteSession | null>(null);
  // Explicit Disconnect latch (ADR-0042): the only settled
  // no-live state while the profile runs. Set by the player's
  // Disconnect, cleared by a manual re-entry (startLive) and
  // on profile switch.
  const [liveDisconnected, setLiveDisconnected] = useState(false);
  // Latched by every control-view exit (Return to AI, lease
  // expiry, the stale-view backstop, Disconnect): afterwards
  // a reconnect may never re-issue a control session in this
  // mount — issuance re-acquires the lease and would undo
  // the exit (ADR-0014). Cleared when the user explicitly
  // takes over again.
  const controlExitRef = useRef(false);
  // A live-entry attempt (cold-mount restore, a control-exit
  // landing, the keeper below) is in flight; entries never
  // race each other.
  const liveEntryInFlightRef = useRef(false);
  const liveEntryAttemptRef = useRef(0);
  const [liveEntryTick, setLiveEntryTick] = useState(0);
  const [selfcheck, setSelfcheck] = useState<SelfcheckItem[] | null>(null);
  const [proxyResult, setProxyResult] = useState<ProxyCheckResult | null>(null);
  const [proxyNeedsRestart, setProxyNeedsRestart] = useState(false);
  const [libraryProxies, setLibraryProxies] = useState<ProxyInfo[]>([]);
  const [vaultCount, setVaultCount] = useState<number | null>(null);
  const [extensionsCount, setExtensionsCount] = useState<number | null>(null);
  const [latestSnapshotAt, setLatestSnapshotAt] = useState<string | null | undefined>(undefined);
  const [diskSummary, setDiskSummary] = useState<
    { totalMb: number; cacheMb: number } | null | undefined
  >(undefined);
  const [now, setNow] = useState(() => Date.now());
  const [operations, setOperations] = useState<ProfileOperation[]>([]);
  const [metrics, setMetrics] = useState<ProfileMetrics | null>(null);
  const [insightsFailed, setInsightsFailed] = useState(false);

  const initialRef = useRef(initialProfile);
  initialRef.current = initialProfile;
  const tRef = useRef(t);
  tRef.current = t;
  const detailRef = useRef<BrowserProfile | null>(null);
  detailRef.current = detail;
  const onBackRef = useRef(onBack);
  onBackRef.current = onBack;
  const hydratedRef = useRef(false);
  const loadSeqRef = useRef(0);
  const nullLeasePollsRef = useRef(0);
  const liveRestoredRef = useRef(false);
  const liveIntentRef = useRef(false);
  const hadLiveRef = useRef(false);
  const prevLiveModeRef = useRef<"watch" | "control" | null>(null);
  const staleExitFiredRef = useRef(false);
  const startedAtRef = useRef<number | null>(null);

  useEffect(() => {
    if (!onSelectProfile || typeof window === "undefined") return;
    const mq = window.matchMedia("(min-width: 1024px)");
    const syncViewport = (desktop: boolean) => {
      setIsDesktop(desktop);
      if (!desktop) {
        setRailOpen(false);
        return;
      }
      try {
        const stored = window.localStorage.getItem(DETAIL_RAIL_OPEN_KEY);
        setRailOpen(stored === "0" ? false : true);
      } catch {
        setRailOpen(true);
      }
    };
    syncViewport(mq.matches);
    const onChange = (e: MediaQueryListEvent) => syncViewport(e.matches);
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, [onSelectProfile]);

  const toggleRail = () => {
    setRailOpen((prev) => {
      const next = !prev;
      try {
        window.localStorage.setItem(DETAIL_RAIL_OPEN_KEY, next ? "1" : "0");
      } catch {
        // Storage may be unavailable in restricted contexts.
      }
      return next;
    });
  };

  const closeMobileRail = () => {
    setRailOpen(false);
  };

  const running = detail?.state === "running";

  // Proxy-library entries for the rebind control (capability:
  // proxies); loaded once per profile, independent of detail loads.
  useEffect(() => {
    if (!caps.proxies || !adapter.listProxies) {
      setLibraryProxies([]);
      return;
    }
    let cancelled = false;
    adapter
      .listProxies()
      .then((rows) => {
        if (!cancelled) setLibraryProxies(rows);
      })
      .catch(() => {
        if (!cancelled) setLibraryProxies([]);
      });
    return () => {
      cancelled = true;
    };
  }, [adapter, caps.proxies, profileId]);

  const load = useCallback(async () => {
    const seq = ++loadSeqRef.current;
    try {
      const next = await withTimeout(adapter.get(profileId), 15000);
      if (seq !== loadSeqRef.current) return;
      nullLeasePollsRef.current = nextNullLeasePolls(nullLeasePollsRef.current, next.lease != null);
      setDetail(next);
      setError("");
      hydratedRef.current = true;
      setHydrated(true);
    } catch (e) {
      if (seq !== loadSeqRef.current) return;
      setError(
        e instanceof Error && e.message === "timeout"
          ? tRef.current.loadFailed
          : apiErrorText(e, tRef.current, tRef.current.loadFailed),
      );
    }
  }, [adapter, profileId]);

  /** Rebind this browser to a library proxy (or back to direct fill-in). */
  const rebindProxy = async (next: string) => {
    if (!detail) return;
    try {
      if (next === "direct") {
        if (!detail.proxyId) return;
        await adapter.unbindProxy?.(detail.proxyId, profileId);
      } else {
        if (next === detail.proxyId) return;
        await adapter.bindProxy?.(next, profileId);
      }
      await load();
      await onChanged?.();
      if (running && caps.proxyWhileRunning) {
        setProxyNeedsRestart(true);
      }
    } catch (e) {
      toast?.(apiErrorText(e, t, t.actionFailed), "error");
    }
  };

  useEffect(() => {
    const seed = initialRef.current?.id === profileId ? initialRef.current : null;
    setDetail(seed);
    hydratedRef.current = false;
    setHydrated(false);
    setError("");
    setNotice("");
    setLive(null);
    setSelfcheck(null);
    setProxyResult(null);
    setProxyNeedsRestart(false);
    // Dialog state is deliberately not reset here: it derives
    // from the route (see the dialog state block above), so this
    // effect running on mount or on a load-identity change can
    // neither clear a URL-named dialog nor reopen a dismissed
    // one.
    setConfirmDelete(false);
    setConfirmForce(false);
    liveRestoredRef.current = false;
    liveIntentRef.current = false;
    hadLiveRef.current = false;
    setLiveDisconnected(false);
    controlExitRef.current = false;
    liveEntryInFlightRef.current = false;
    liveEntryAttemptRef.current = 0;
    prevLiveModeRef.current = null;
    staleExitFiredRef.current = false;
    nullLeasePollsRef.current = 0;
    startedAtRef.current = null;
    setOperations([]);
    setMetrics(null);
    setInsightsFailed(false);
    void load();
  }, [load, profileId]);

  // Event subscription (cross-line contract): the adapter pushes
  // profile upserts/removals, merged into the displayed profile
  // field-by-field. This handler never writes an editable field
  // draft — a push landing mid-edit updates status/controller/lease
  // only, so unsaved edits cannot be overwritten by a background
  // update.
  useEffect(() => {
    const unsubscribe = subscribeConsoleEvents(adapter, (event) => {
      if (event.type === "node-failover" || event.type === "node-status") {
        void load();
        return;
      }
      if (event.type === "profile-removed") {
        if (event.profileId === profileId) onBackRef.current();
        return;
      }
      if (event.type === "profile-changed") {
        // Payload-free invalidation: refetch this profile.
        if (event.profileId === profileId) void load();
        return;
      }
      if (event.type !== "profile-upsert") return;
      if (event.profile.id !== profileId) return;
      nullLeasePollsRef.current = nextNullLeasePolls(
        nullLeasePollsRef.current,
        event.profile.lease != null,
      );
      setDetail((current) => (current ? mergeProfileEvent(current, event.profile) : current));
    });
    return () => unsubscribe?.();
  }, [adapter, profileId, load]);

  // While this profile is starting, poll at the short cadence so
  // the stage sequence advances live and the completion lands
  // within seconds even if the completion event is lost; the
  // 120 s fallback resumes the moment it leaves `starting`.
  useVisiblePolling(
    () => void load(),
    detail?.state === "starting" ? STARTING_POLL_INTERVAL_MS : DETAIL_FALLBACK_POLL_MS,
  );

  const hasInsights = Boolean(caps.insights && adapter.profileOperations && adapter.profileMetrics);
  const insightsSeqRef = useRef(0);
  const insightsInFlightRef = useRef<number | null>(null);
  const loadInsights = useCallback(async () => {
    if (!hasInsights || !adapter.profileOperations || !adapter.profileMetrics) {
      return;
    }
    if (insightsInFlightRef.current !== null) return;
    const seq = ++insightsSeqRef.current;
    insightsInFlightRef.current = seq;
    try {
      const [opsResult, metricsResult] = await Promise.allSettled([
        adapter.profileOperations(profileId),
        adapter.profileMetrics(profileId),
      ]);
      if (seq !== insightsSeqRef.current) return;
      // Keep the last good data on a failed refresh so a flaky
      // poll never flashes the panel into a lying empty state.
      if (opsResult.status === "fulfilled") setOperations(opsResult.value);
      if (metricsResult.status === "fulfilled") setMetrics(metricsResult.value);
      setInsightsFailed(opsResult.status === "rejected" || metricsResult.status === "rejected");
    } finally {
      if (insightsInFlightRef.current === seq) {
        insightsInFlightRef.current = null;
      }
    }
  }, [adapter, hasInsights, profileId]);
  useEffect(() => {
    insightsSeqRef.current += 1;
    insightsInFlightRef.current = null;
    setOperations([]);
    setMetrics(null);
    setInsightsFailed(false);
    void loadInsights();
    return () => {
      insightsSeqRef.current += 1;
      insightsInFlightRef.current = null;
    };
  }, [loadInsights, profileId]);
  useVisiblePolling(() => void loadInsights(), INSIGHTS_POLL_MS, hasInsights);

  // Summary rows in the advanced section: count vault entries,
  // extensions, the latest snapshot and total disk usage in the
  // background. Failures show an em dash.
  useEffect(() => {
    let cancelled = false;
    setVaultCount(null);
    setExtensionsCount(null);
    setLatestSnapshotAt(undefined);
    setDiskSummary(undefined);
    if (caps.vault && adapter.listVaultEntries) {
      adapter
        .listVaultEntries(profileId)
        .then((rows) => {
          if (!cancelled) setVaultCount(rows.length);
        })
        .catch(() => {
          if (!cancelled) setVaultCount(null);
        });
    }
    adapter
      .listExtensions(profileId)
      .then((rows) => {
        if (!cancelled) setExtensionsCount(rows.length);
      })
      .catch(() => {
        if (!cancelled) setExtensionsCount(null);
      });
    adapter
      .listSnapshots(profileId)
      .then((rows) => {
        if (cancelled) return;
        let latest: string | null = null;
        for (const row of rows) {
          if (!row.createdAt) continue;
          if (!latest || Date.parse(row.createdAt) > Date.parse(latest)) {
            latest = row.createdAt;
          }
        }
        setLatestSnapshotAt(latest);
      })
      .catch(() => {
        if (!cancelled) setLatestSnapshotAt(null);
      });
    adapter
      .disk(profileId)
      .then((disk) => {
        if (!cancelled) setDiskSummary(disk);
      })
      .catch(() => {
        if (!cancelled) setDiskSummary(null);
      });
    return () => {
      cancelled = true;
    };
  }, [adapter, profileId, caps.vault]);

  useEffect(() => {
    if (!running) setProxyNeedsRestart(false);
  }, [running]);

  useEffect(() => {
    if (!running) {
      startedAtRef.current = null;
      return;
    }
    const parsed = detail?.startedAt ? Date.parse(detail.startedAt) : NaN;
    if (!Number.isNaN(parsed)) startedAtRef.current = parsed;
    else if (startedAtRef.current == null) startedAtRef.current = Date.now();
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [running, detail?.startedAt]);

  const leaseExpiresAt = detail?.lease?.expiresAt ?? null;

  useEffect(() => {
    setPreviewFailed(false);
  }, [profileId, live]);

  // Keep human control lease alive while embedded control is open.
  useEffect(() => {
    if (live?.mode !== "control") return;
    const timer = setInterval(
      () => {
        void adapter.lease(profileId, "heartbeat").catch(() => {});
      },
      2 * 60 * 1000,
    );
    return () => clearInterval(timer);
  }, [live?.mode, adapter, profileId]);

  // Entering control starts the no-lease poll counter from zero:
  // the polls that ran before the acquire knew nothing about the
  // lease this session is about to hold.
  const liveMode = live?.mode ?? null;
  useEffect(() => {
    if (liveMode === "control" && prevLiveModeRef.current !== "control")
      nullLeasePollsRef.current = 0;
    prevLiveModeRef.current = liveMode;
  }, [liveMode]);

  // The landing for every control exit (ADR-0042): enter the
  // watch view on the same page. A transient issuance failure
  // is not a landing at all — with no live session the keeper
  // below retries the entry with backoff; from a control view
  // the stale-control backstop retries it instead (the lease
  // is gone by then, so the polls keep agreeing it is time to
  // leave). Resolves whether the landing happened, so the
  // backstop caller can re-arm itself on a failure.
  const enterWatch = useCallback(
    async (reason: ControlExitReason): Promise<boolean> => {
      liveEntryInFlightRef.current = true;
      try {
        const session = await adapter.remoteSession(profileId, modeAfterControlExit(reason));
        liveEntryAttemptRef.current = 0;
        setLive(session);
        return true;
      } catch {
        // The keeper (no-live) or the backstop (from control)
        // retries the entry.
        return false;
      } finally {
        liveEntryInFlightRef.current = false;
      }
    },
    [adapter, profileId],
  );

  // Live-entry keeper (ADR-0042): while the page is open on a
  // running profile with no live session — and no explicit
  // Disconnect — the page owes the user a live view. Once the
  // cold-mount restore has settled, any remaining absence is
  // retried here as watch (never control: a retry loop must
  // not resurrect a lease, ADR-0014) with backoff, until the
  // entry lands, the profile stops, or the user disconnects
  // or enters manually.
  const detailState = detail?.state;
  useEffect(() => {
    if (!hydrated || busy) return;
    if (!liveRestoredRef.current) return;
    if (liveEntryInFlightRef.current) return;
    if (
      !shouldHoldLiveSession({
        hasLiveSession: live != null,
        profileRunning: detailState === "running",
        explicitDisconnect: liveDisconnected,
      })
    )
      return;
    let cancelled = false;
    const timer = setTimeout(() => {
      liveEntryInFlightRef.current = true;
      void (async () => {
        try {
          const session = await adapter.remoteSession(profileId, "watch");
          if (cancelled) return;
          liveEntryAttemptRef.current = 0;
          setLive(session);
        } catch {
          if (cancelled) return;
          liveEntryAttemptRef.current += 1;
          setLiveEntryTick((n) => n + 1);
        } finally {
          liveEntryInFlightRef.current = false;
        }
      })();
    }, reconnectDelayMs(liveEntryAttemptRef.current));
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [live, detailState, hydrated, busy, liveDisconnected, adapter, profileId, liveEntryTick]);

  // Leave the control view and re-enter as a watcher — the
  // same landing as Return to AI. The exit is latched so a
  // reconnect can never resurrect control behind it. The live
  // session is NOT dropped first: the player keeps the control
  // picture (input frozen) up until the watch frame is ready,
  // so the switch has no no-live gap to flash through. If the
  // watch entry fails, the backstop latch re-arms so the next
  // poll retries the landing — the lease is already gone, so
  // the polls keep agreeing it is time to leave.
  const exitControlView = useCallback(async () => {
    controlExitRef.current = true;
    const landed = await enterWatch("lease-lost");
    if (!landed) staleExitFiredRef.current = false;
  }, [enterWatch]);

  // Truth backstop: when consecutive polls agree there is no lease
  // at all, leave the control view (shouldExitControlView requires
  // two, so one flaky status read cannot kick a real controller).
  useEffect(() => {
    if (live?.mode !== "control") {
      staleExitFiredRef.current = false;
      return;
    }
    if (!detail || detail.state !== "running" || busy) return;
    if (
      !shouldExitControlView({
        liveMode: live.mode,
        leasePresent: detail.lease != null,
        consecutiveNullLeasePolls: nullLeasePollsRef.current,
      })
    )
      return;
    if (staleExitFiredRef.current) return;
    staleExitFiredRef.current = true;
    void exitControlView();
  }, [live?.mode, detail, busy, exitControlView]);

  const act = async (
    fn: () => Promise<unknown>,
    action = "",
    options?: {
      reload?: boolean;
      optimistic?: (profile: BrowserProfile) => BrowserProfile;
      onError?: (error: unknown) => boolean;
    },
  ): Promise<boolean> => {
    const snapshot = options?.optimistic ? detailRef.current : null;
    if (options?.optimistic && snapshot) {
      setDetail(options.optimistic(snapshot));
    }
    setBusy(true);
    setBusyAction(action);
    setError("");
    setNotice("");
    try {
      await fn();
      if (options?.reload !== false) await load();
      await onChanged?.();
      return true;
    } catch (e) {
      if (snapshot) {
        setDetail(snapshot);
      }
      if (options?.onError?.(e)) {
        return false;
      }
      if (snapshot) {
        setError(tRef.current.optimisticFailed);
      } else {
        setError(apiErrorText(e, t, t.actionFailed));
      }
      return false;
    } finally {
      setBusy(false);
      setBusyAction("");
    }
  };

  const updateValue = async (
    patch: UpdateBrowserInput,
    optimistic?: (profile: BrowserProfile) => BrowserProfile,
  ) => {
    const snapshot = optimistic ? detailRef.current : null;
    if (optimistic && snapshot) setDetail(optimistic(snapshot));
    try {
      await adapter.update(profileId, patch);
      await load();
      setRailReloadKey((n) => n + 1);
      await onChanged?.();
    } catch (e) {
      if (snapshot) setDetail(snapshot);
      throw e;
    }
  };

  const handleStartError = (e: unknown): boolean => {
    const reason = errorReason(e);
    if (reason === "ACTIVE_HOURS_EXCEEDED") {
      // Zero available hours: the quota dialog with its three
      // ways forward, not a toast. Hosts without the quota gate
      // keep the legacy upgrade-gate flow.
      if (quotaGate) {
        setQuotaDialogOpen(true);
        return true;
      }
      if (openUpgrade) {
        openUpgrade("active-hours");
        return true;
      }
      return false;
    }
    if (!openUpgrade) return false;
    if (reason === "CONCURRENT_LIMIT_EXCEEDED") {
      openUpgrade("concurrency");
      return true;
    }
    return false;
  };

  const handleResidentError = (e: unknown): boolean => {
    if (!openUpgrade) return false;
    const reason = errorReason(e);
    if (reason === "RESIDENT_SLOTS_EXCEEDED" || reason === "RESIDENT_SLOTS_EXHAUSTED") {
      openUpgrade("resident-slots");
      return true;
    }
    return false;
  };

  const startLive = (mode: "watch" | "control") =>
    act(async () => {
      // A manual entry is the way back from every latched
      // exit: it clears the Disconnect latch, and an explicit
      // takeover also clears the control-exit latch.
      setLiveDisconnected(false);
      if (mode === "control") controlExitRef.current = false;
      const session = await adapter.remoteSession(profileId, mode);
      setLive(session);
    });

  // Enter the live view on mount: opening the detail page of a
  // running profile shows the picture directly, no Watch click
  // first (ADR-0041). A human lease still held on the server means
  // this user was controlling — silently re-enter control; an
  // explicit ?live= mode wins; otherwise enter watch. Cold mounts
  // only (ADR-0014): this restore never re-enters once a live
  // session has existed in the mount — later re-entries are the
  // keeper's, and they only ever enter watch (ADR-0042).
  useEffect(() => {
    if (live) hadLiveRef.current = true;
  }, [live]);
  useEffect(() => {
    if (!hydrated || live || !detail) return;
    if (detail.state !== "running") return;
    const wanted =
      typeof window !== "undefined"
        ? new URLSearchParams(window.location.search).get("live")
        : null;
    const mode = restoreLiveMode({
      wanted,
      leaseHolderType: detail.lease?.holderType,
      hadLiveSession: hadLiveRef.current,
      restoreAttempted: liveRestoredRef.current,
    });
    if (!mode) return;
    liveRestoredRef.current = true;
    liveEntryInFlightRef.current = true;
    void (async () => {
      try {
        const session = await adapter.remoteSession(profileId, mode);
        setLive(session);
      } catch {
        // A failed entry is transient under the state model:
        // the keeper retries it as watch while the profile
        // runs (ADR-0042).
      } finally {
        liveEntryInFlightRef.current = false;
      }
    })();
  }, [detail, live, adapter, profileId, hydrated]);

  // List handoff: the card takeover button records a one-shot
  // intent before opening this view. Another human holding the
  // lease routes to the same force-takeover confirmation the
  // band offers; anything else enters control directly.
  useEffect(() => {
    if (liveIntentRef.current || !hydrated || !detail) return;
    const intent = takeLiveIntent(profileId);
    liveIntentRef.current = true;
    if (intent !== "control") return;
    if (detail.state !== "running" || !canOperate) return;
    if (detail.lease?.holderType === "human" && detail.lease?.heldBySelf !== true) {
      setConfirmForce(true);
      return;
    }
    if (live?.mode === "control") return;
    void startLive("control");
  }, [hydrated, detail, live, canOperate, profileId]);

  const restart = () =>
    act(async () => {
      await adapter.stop(profileId);
      await adapter.start(profileId);
    }, "restart");

  /** URL of one of this profile's addressable sub-views. */
  const viewUrl = (view: string) =>
    detailUrlFor ? `${detailUrlFor(profileId)}/${view}` : undefined;

  /** Open-in-new-tab action for an inspector entry whose view
   * has a URL: a real anchor, same conventions as the list. */
  const newTabAction = (view: string) => {
    const href = viewUrl(view);
    if (!href) return null;
    return (
      <Tooltip>
        <TooltipTrigger asChild>
          <Button asChild size="icon-sm" variant="ghost" aria-label={t.openInNewTab}>
            <a href={href} target="_blank" rel="noreferrer">
              <ExternalLink />
            </a>
          </Button>
        </TooltipTrigger>
        <TooltipContent>{t.openInNewTab}</TooltipContent>
      </Tooltip>
    );
  };

  const saveAndRestart = async () => {
    const ok = await restart();
    if (ok) setProxyNeedsRestart(false);
  };

  // Return to AI: release the control lease, then land back in
  // the watch view on the same page (ADR-0042) — never on the
  // idle panel. The exit is latched first, so no reconnect can
  // re-issue a control session behind the release (ADR-0014).
  // The live session stays set through the release: the player
  // buffers the watch session underneath the control picture
  // and swaps when it is ready, so the view never drops to
  // the idle panel mid-switch.
  const returnControl = () =>
    act(async () => {
      controlExitRef.current = true;
      stopRemoteHeartbeat(profileId);
      await adapter.lease(profileId, "release");
      const next = await adapter.get(profileId);
      setDetail(next);
      // Release only works for the holder; if a lease is still
      // there it belongs to someone else (or to the automation
      // that just resumed) and expires on its own. Watch never
      // touches the lease, so the landing is watch either way —
      // the notice just keeps the lease situation visible.
      if (next.lease && next.lease.holderType !== "unknown") {
        setNotice(t.leaseStillHeld);
      }
      await enterWatch("return-to-ai");
    });

  const calibrate = async () => {
    const res = await adapter.calibrate(profileId);
    if (res.geo) setProxyResult({ ok: true, geo: res.geo });
    await load();
    await onChanged?.();
    return res.changed ? t.calibratedChanged : t.calibratedUnchanged;
  };

  const railToggle = onSelectProfile ? (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          aria-label={railOpen ? t.railCollapse : t.railExpand}
          aria-pressed={railOpen}
          className="shrink-0"
          onClick={toggleRail}
        >
          <PanelLeft />
        </Button>
      </TooltipTrigger>
      <TooltipContent>{railOpen ? t.railCollapse : t.railExpand}</TooltipContent>
    </Tooltip>
  ) : null;

  const railInitials =
    railUser?.name
      .trim()
      .split(/\s+/)
      .filter(Boolean)
      .slice(0, 2)
      .map((part) => part[0]!.toUpperCase())
      .join("") || "VT";

  const desktopRail =
    onSelectProfile && railOpen ? (
      <aside className="hidden min-h-0 w-56 shrink-0 flex-col overflow-hidden border-r border-border bg-sidebar lg:flex">
        <div className="flex h-14 shrink-0 items-center justify-between gap-2 border-b border-border px-3">
          <div className="flex min-w-0 items-center gap-2 text-foreground">
            {brand ?? (
              <span className="truncate text-[15px] font-semibold tracking-tight">Veltab</span>
            )}
          </div>
          {railToggle}
        </div>
        <div className="min-h-0 flex-1 overflow-hidden px-3 py-3">
          <BrowserRail
            adapter={adapter}
            locale={locale}
            currentId={profileId}
            reloadKey={railReloadKey}
            detailUrlFor={detailUrlFor}
            onSelect={(id) => {
              if (id !== profileId) onSelectProfile(id);
            }}
          />
        </div>
        {railUser && (
          <div className="flex shrink-0 items-center gap-2.5 border-t border-border p-2.5">
            <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-brand-muted text-xs font-semibold text-brand-muted-foreground">
              {railInitials}
            </span>
            <span className="grid min-w-0 flex-1 leading-tight">
              <span className="truncate text-[13px] font-medium text-foreground">
                {railUser.name}
              </span>
              {railUser.detail && (
                <span className="truncate text-[11px] text-muted-foreground">
                  {railUser.detail}
                </span>
              )}
            </span>
          </div>
        )}
      </aside>
    ) : null;

  const mobileRailDrawer =
    onSelectProfile && railOpen && !isDesktop ? (
      <div className="fixed inset-0 z-40 flex lg:hidden">
        <div
          aria-hidden
          className="fixed inset-0 bg-black/40 backdrop-blur-xs"
          onClick={closeMobileRail}
        />
        <div className="relative z-10 flex h-full w-56 max-w-[85vw] flex-col border-r border-border bg-sidebar shadow-lg">
          <div className="flex h-14 shrink-0 items-center justify-between gap-2 border-b border-border px-3">
            <div className="flex min-w-0 items-center gap-2 text-foreground">
              {brand ?? (
                <span className="truncate text-[15px] font-semibold tracking-tight">Veltab</span>
              )}
            </div>
            {railToggle}
          </div>
          <div className="min-h-0 flex-1 p-3">
            <BrowserRail
              adapter={adapter}
              locale={locale}
              currentId={profileId}
              reloadKey={railReloadKey}
              detailUrlFor={detailUrlFor}
              onSelect={(id) => {
                closeMobileRail();
                if (id !== profileId) onSelectProfile(id);
              }}
              onClose={closeMobileRail}
            />
          </div>
        </div>
      </div>
    ) : null;

  const skeletonVisible = useDelayedVisible(!detail && !error);
  if (!detail) {
    return (
      <TooltipProvider>
        <section
          aria-busy={!error}
          className="flex min-h-0 flex-1 flex-col overflow-hidden bg-card"
        >
          <span className="sr-only" role="status">
            {error ? "" : t.loading}
          </span>
          <div className="flex items-center gap-2 py-2">
            {railToggle}
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              aria-label={t.back}
              className="shrink-0"
              onClick={onBack}
            >
              <ArrowLeft />
            </Button>
          </div>
          <div className="flex min-h-0 flex-1 flex-col gap-3 lg:flex-row lg:gap-0">
            {desktopRail}
            <div className="min-w-0 flex-1">
              {error ? (
                <ErrorRetry message={error} retryLabel={t.retry} onRetry={() => void load()} />
              ) : (
                <DetailSkeleton visible={skeletonVisible} />
              )}
            </div>
          </div>
          {mobileRailDrawer}
        </section>
      </TooltipProvider>
    );
  }
  const locked = busy || !hydrated;
  const sources = fieldSources(detail);
  const origin = typeof window !== "undefined" ? window.location.origin : "";
  const cdpEndpoint = detail.connection?.cdpEndpoint ?? `${origin}/cdp/${detail.id}`;
  const playwrightEndpoint = detail.connection?.playwrightEndpoint ?? null;
  const engineVersionText = (() => {
    const version = chromeVersionLabel(detail.chromeVersion);
    if (!version) return null;
    const name = engineLabel(detail.engine);
    return name ? `${name} ${version}` : version;
  })();
  const hostingStatus =
    detail.hostKind === "node" && detail.nodeStatus === "suspect"
      ? t.nodeUnstable
      : detail.hostKind === "node" &&
          (detail.nodeStatus === "offline" || detail.nodeStatus === "revoked")
        ? t.nodeOffline
        : null;
  const failoverNote =
    detail.hostKind !== "node" && detail.failover
      ? [
          t.failoverNote,
          detail.failover.dataAsOf ? t.dataAsOf(formatDate(detail.failover.dataAsOf)) : null,
        ]
          .filter(Boolean)
          .join(" · ")
      : null;
  const mcpEndpoint = detail.connection?.mcpEndpoint ?? `${origin}/mcp`;
  const mcpConfig = JSON.stringify(
    {
      mcpServers: {
        veltab: {
          type: "http",
          url: mcpEndpoint,
          headers: { Authorization: "Bearer <API_KEY>" },
        },
      },
    },
    null,
    2,
  );
  const lease = detail.lease;
  const otherHolds =
    live?.mode !== "control" && lease?.holderType === "human" && lease?.heldBySelf !== true;
  const whoText =
    live?.mode === "control"
      ? null
      : running
        ? detail.controller === "automation"
          ? t.aiOperating
          : detail.controller === "human"
            ? lease?.holder
              ? t.humanTakingOver(lease.holder)
              : t.humanTakeover
            : detail.controller === "idle"
              ? t.controllerIdle
              : null
        : null;
  const runtimeSeconds =
    running && startedAtRef.current != null
      ? Math.max(0, (now - startedAtRef.current) / 1000)
      : null;
  const exitPlace = detail.region || detail.proxyHost || t.direct;
  const previewHost = (() => {
    if (!detail.startUrl) return t.direct;
    try {
      return new URL(detail.startUrl).host || detail.startUrl;
    } catch {
      return detail.startUrl;
    }
  })();
  const previewShot =
    running && !live && !previewFailed
      ? adapter.screenshotUrl(profileId, Math.floor(now / 60000))
      : null;
  const selfcheckIssues = (selfcheck ?? []).filter((item) => item.status !== "pass").length;
  const selfcheckSummary =
    selfcheck && selfcheck.length > 0
      ? selfcheckIssues === 0
        ? t.selfcheckAllPass(selfcheck.length)
        : t.selfcheckIssues(selfcheckIssues)
      : running
        ? t.selfcheckNotRun
        : t.selfcheckNeedsRun;

  // Recorded exit (library entry's detected exit, else the
  // profile region) fills the row until a fresh check succeeds;
  // it is not a live result, so it never wears the connected
  // badge.
  const recorded = proxyResult?.ok ? null : recordedExit(detail, libraryProxies);
  const proxyExitValue =
    proxyResult?.ok && proxyResult.geo ? (
      <>
        <span>
          {[proxyResult.geo.country, proxyResult.geo.city].filter(Boolean).join(" · ") ||
            detail.region ||
            "—"}
        </span>{" "}
        <span className="text-xs text-[var(--vt-status-running)]">{t.proxyConnected}</span>
      </>
    ) : (
      <span className="truncate">{recorded?.place || "—"}</span>
    );
  const proxyDetailParts = proxyResult?.ok
    ? ([
        proxyResult.geo?.ip,
        proxyResult.geo?.timezone,
        proxyResult.latencyMs !== undefined ? `${proxyResult.latencyMs} ms` : null,
      ].filter(Boolean) as string[])
    : (recorded?.parts ?? []);

  const runtimeText = running && runtimeSeconds != null ? formatRuntime(t, runtimeSeconds) : null;
  const metaItems: { key: string; text: string; className?: string }[] = [];
  if (whoText) metaItems.push({ key: "who", text: whoText });
  if (runtimeText) {
    metaItems.push({
      key: "runtime",
      text: runtimeText,
      className: "font-mono tabular-nums",
    });
  }
  if (exitPlace) {
    metaItems.push({
      key: "exit",
      text: exitPlace,
      className: running ? "max-lg:hidden" : undefined,
    });
  }
  const formatOpTime = (value: string) => {
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return "—";
    try {
      return date.toLocaleTimeString(locale, { hour12: false });
    } catch {
      return date.toISOString().slice(11, 19);
    }
  };
  const metaStrip = (
    <div className="flex shrink-0 items-center gap-x-2 text-xs text-muted-foreground">
      {metaItems.map((item, index) => (
        <Fragment key={item.key}>
          {index > 0 && (
            <span
              aria-hidden
              className={item.key === "exit" && running ? "max-lg:hidden" : undefined}
            >
              ·
            </span>
          )}
          <span className={item.className}>{item.text}</span>
        </Fragment>
      ))}
    </div>
  );

  const headerStateLabel =
    detail.state === "failed"
      ? t.failed
      : detail.state === "unknown"
        ? t.stateUnknown
        : detail.state === "starting"
          ? t.starting
          : running
            ? t.running
            : t.stopped;

  // The player's left (status) cluster: who holds the lease
  // and how long is left, plus Extend in control mode — the
  // countdown is what makes Extend meaningful. The mode label
  // itself ("Human takeover") is the player's own indicator.
  const liveToolbarStatus = otherHolds ? (
    <span className="flex min-w-0 items-center gap-2 text-[11px]">
      <span className="max-w-40 truncate font-medium">
        {lease?.holder ? t.humanTakingOver(lease.holder) : t.humanTakeover}
      </span>
      {leaseExpiresAt && <LeaseCountdown expiresAt={leaseExpiresAt} format={t.leaseLeft} />}
    </span>
  ) : live && live.mode === "control" ? (
    <span className="flex min-w-0 items-center gap-1">
      {leaseExpiresAt && <LeaseCountdown expiresAt={leaseExpiresAt} format={t.leaseLeft} />}
      <Tooltip>
        <TooltipTrigger asChild>
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={locked}
            className="h-8 gap-1 rounded-md px-2.5 text-[11px] font-medium"
            onClick={() =>
              void act(async () => {
                await adapter.lease(profileId, "acquire");
              }, "renew")
            }
          >
            <Clock className="size-4" /> {t.extendLease}
          </Button>
        </TooltipTrigger>
        <TooltipContent>{t.extendLeaseTip}</TooltipContent>
      </Tooltip>
    </span>
  ) : null;

  // The player's primary slot: one action per mode in the
  // same place — Take over in watch, Return to AI in control.
  const liveToolbarPrimaryAction = otherHolds ? (
    canOperate && (
      <Button
        type="button"
        size="sm"
        disabled={locked}
        className="h-8 gap-1 rounded-md px-2.5 text-[11px] font-medium"
        onClick={() => setConfirmForce(true)}
      >
        <Hand className="size-4" /> {t.forceTakeover}
      </Button>
    )
  ) : live && live.mode === "watch" ? (
    canOperate && (
      <Button
        type="button"
        size="sm"
        disabled={locked}
        className="h-8 gap-1 rounded-md px-2.5 text-[11px] font-medium"
        onClick={() => void startLive("control")}
      >
        <Hand className="size-4" /> {t.takeover}
      </Button>
    )
  ) : live && live.mode === "control" ? (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          type="button"
          size="sm"
          disabled={locked}
          className="h-8 gap-1 rounded-md px-2.5 text-[11px] font-medium"
          onClick={() => void returnControl()}
        >
          <Bot className="size-4" /> {t.returnToAi}
        </Button>
      </TooltipTrigger>
      <TooltipContent>{t.returnToAiTip}</TooltipContent>
    </Tooltip>
  ) : null;

  return (
    <TooltipProvider>
      <section aria-busy={!hydrated} className="flex min-h-0 flex-1 overflow-hidden bg-card">
        {desktopRail}
        <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
          <header className="flex min-h-[52px] flex-wrap items-center gap-2 border-b border-border bg-card px-4 py-2">
            {(!railOpen || !isDesktop) && railToggle}
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  aria-label={t.back}
                  className="shrink-0"
                  onClick={onBack}
                >
                  <ArrowLeft />
                </Button>
              </TooltipTrigger>
              <TooltipContent>{t.back}</TooltipContent>
            </Tooltip>
            <span className="hidden items-center gap-1 text-[11px] text-muted-foreground sm:flex">
              <Button
                type="button"
                variant="link"
                size="sm"
                className="h-auto px-0 py-0 text-[11px] font-normal text-muted-foreground"
                onClick={onBack}
              >
                {t.browsers}
              </Button>
              <ChevronRight className="size-3.5" aria-hidden />
            </span>
            <TopNameInput
              key={profileId}
              t={t}
              source={detail.displayName}
              disabled={!canOperate || !hydrated}
              onCommit={async (next) => {
                await updateValue({ displayName: next });
              }}
            />
            <StatusPill
              t={t}
              profile={live?.mode === "control" ? { ...detail, controller: "idle" } : detail}
            />
            {!hydrated && !error && (
              <Loader2
                aria-label={t.loading}
                className="size-3.5 shrink-0 animate-spin text-muted-foreground"
              />
            )}
            <span className="min-w-0 flex-1" />
            <div className="flex shrink-0 flex-wrap items-center gap-1">
              <ActivityCenter />
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="h-8 gap-1 rounded-md px-2.5 text-[11px] font-medium"
                disabled={locked}
                onClick={() => openDialog("snapshots")}
              >
                <Camera className="size-4" /> {t.snapshots}
              </Button>
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="h-8 gap-1 rounded-md px-2.5 text-[11px] font-medium"
                disabled={!canOperate || locked || !running}
                onClick={() => void restart()}
              >
                <RefreshCw className="size-4" /> {t.restart}
              </Button>
              <Separator orientation="vertical" className="mx-1 h-5 shrink-0" />
              <Button
                type="button"
                variant={running ? "outline" : "default"}
                size="sm"
                className={cn(
                  "h-8 gap-1 rounded-md px-2.5 text-[11px] font-medium",
                  running &&
                    "border-destructive/40 text-destructive hover:bg-destructive-muted/40 hover:text-destructive",
                )}
                aria-label={running ? t.stop : t.start}
                disabled={!canOperate || locked || (!running && detail.state === "starting")}
                onClick={() => {
                  if (running) {
                    void act(
                      async () => {
                        setLive(null);
                        await adapter.stop(profileId);
                      },
                      "stop",
                      { optimistic: (p) => ({ ...p, state: "stopped" }) },
                    );
                  } else {
                    void act(() => adapter.start(profileId), "start", {
                      optimistic: (p) => ({ ...p, state: "starting" }),
                      onError: handleStartError,
                    });
                  }
                }}
              >
                {busy ? (
                  <Loader2 className="size-4 animate-spin" />
                ) : running ? (
                  <Square className="size-4" />
                ) : (
                  <Play className="size-4" />
                )}
                {running ? t.stop : t.start}
              </Button>
            </div>
          </header>

          {!canOperate && (
            <p className="border-b border-border bg-warning-muted px-4 py-2 text-xs text-warning-muted-foreground">
              {t.nodeRestricted}
            </p>
          )}

          <div className="flex min-h-0 flex-1 flex-col lg:flex-row">
            <main className="flex min-h-0 min-w-0 flex-1 flex-col gap-4 overflow-y-auto bg-muted/40 p-4">
              {error && <ErrorRetry message={error} retryLabel={t.retry} onRetry={load} />}
              <div className="relative flex min-h-[420px] flex-1 flex-col overflow-hidden rounded-lg border border-border bg-card shadow-[var(--vt-card-shadow)]">
                {running && live ? (
                  <RemotePlayer
                    adapter={adapter}
                    profileId={profileId}
                    locale={locale}
                    session={live}
                    leaseExpiresAt={leaseExpiresAt}
                    viewerCount={detail.viewerCount ?? null}
                    heldBySelf={live.mode === "watch" && lease?.heldBySelf === true}
                    onTakeOverHere={canOperate ? () => void startLive("control") : undefined}
                    onDisconnect={() => {
                      // The one settled no-live state (ADR-0042):
                      // latch it so neither the keeper nor a
                      // reconnect re-enters behind the click.
                      setLiveDisconnected(true);
                      controlExitRef.current = true;
                      setLive(null);
                    }}
                    onReconnectSession={async () => {
                      // Re-issue in the session's own mode —
                      // unless a deliberate control exit latched
                      // it off (ADR-0014), and degrade a failed
                      // control re-issuance to watch instead of
                      // giving up the picture (ADR-0042).
                      const wanted = reissueMode({
                        currentMode: live.mode,
                        deliberateControlExit: controlExitRef.current,
                      });
                      try {
                        const session = await adapter.remoteSession(profileId, wanted);
                        setLive(session);
                        return session;
                      } catch (error) {
                        const fallback = reissueFallbackMode(wanted);
                        if (!fallback) throw error;
                        const session = await adapter.remoteSession(profileId, fallback);
                        setLive(session);
                        return session;
                      }
                    }}
                    onLeaseExpired={() => {
                      void act(async () => {
                        controlExitRef.current = true;
                        await adapter.lease(profileId, "release");
                        await enterWatch("lease-expired");
                        setNotice(t.playerLeaseExpired);
                      });
                    }}
                    toolbarStatus={liveToolbarStatus}
                    toolbarPrimaryAction={liveToolbarPrimaryAction}
                  />
                ) : (
                  <>
                    <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-border bg-card px-3 py-2">
                      <span className="flex items-center gap-1.5 text-[11px] leading-4 font-medium text-foreground">
                        <span
                          aria-hidden
                          className={cn(
                            "size-2 shrink-0 rounded-full",
                            running
                              ? "bg-success"
                              : detail.state === "failed" || detail.state === "unknown"
                                ? "bg-destructive"
                                : "bg-muted-foreground/50",
                          )}
                        />
                        {headerStateLabel}
                      </span>
                      {detail.state === "failed" && detail.startFailure?.message ? (
                        <span
                          className="min-w-0 truncate text-destructive"
                          title={detail.startFailure.message}
                        >
                          {detail.startFailure.message}
                        </span>
                      ) : null}
                      {running && metrics?.statusLatencyMs != null && (
                        <span className="font-mono text-[11px] text-success-muted-foreground tabular-nums">
                          {metrics.statusLatencyMs} ms
                        </span>
                      )}
                      <span className="text-[11px] text-muted-foreground">{metaStrip}</span>
                      <span className="flex-1" />
                      {running && !liveDisconnected ? (
                        // No live session yet, but the page owes
                        // one (ADR-0042): the cold-mount entry or
                        // the keeper is (re)trying — a transient
                        // state, not a dead end, so no Watch /
                        // Take over buttons to settle on.
                        <span className="flex items-center gap-1.5 text-[11px] leading-4 font-medium text-foreground">
                          <Loader2 className="size-3.5 animate-spin" />
                          {t.playerReconnecting}
                        </span>
                      ) : running ? (
                        <>
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            className="h-7 gap-1 px-2.5 text-[11px] font-medium"
                            disabled={locked}
                            onClick={(e) => {
                              e.stopPropagation();
                              void startLive("watch");
                            }}
                          >
                            <Eye className="size-3.5" /> {t.watch}
                          </Button>
                          {canOperate && (
                            <Button
                              type="button"
                              size="sm"
                              className="h-7 gap-1 px-2.5 text-[11px] font-medium"
                              disabled={locked}
                              onClick={(e) => {
                                e.stopPropagation();
                                void startLive("control");
                              }}
                            >
                              <Hand className="size-3.5" /> {t.takeover}
                            </Button>
                          )}
                        </>
                      ) : canOperate &&
                        detail.state !== "starting" &&
                        detail.state !== "unknown" ? (
                        <Button
                          type="button"
                          size="sm"
                          variant={detail.state === "failed" ? "destructive" : "default"}
                          className={cn(
                            "h-7 gap-1 px-2.5 text-[11px] font-medium",
                            detail.state === "failed" &&
                              "bg-destructive text-destructive-foreground hover:bg-destructive/90",
                          )}
                          disabled={locked}
                          onClick={() =>
                            void act(() => adapter.start(profileId), "start", {
                              optimistic: (p) => ({ ...p, state: "starting" }),
                              onError: handleStartError,
                            })
                          }
                        >
                          <Play className="size-3.5" /> {t.start}
                        </Button>
                      ) : null}
                    </div>
                    {quotaStopReason(detail) && (
                      <div className="flex shrink-0 items-center border-b border-border bg-card px-3 py-2">
                        <QuotaStopNotice t={t} profile={detail} onBuy={quotaBuyAction} />
                      </div>
                    )}
                    <div className="flex min-h-0 flex-1 items-center justify-center bg-muted/40 p-4">
                      {previewShot ? (
                        <div className="flex h-full min-h-[320px] w-full flex-col overflow-hidden rounded-[12px] border border-border bg-card shadow-[var(--vt-card-shadow)]">
                          <div className="flex h-8 shrink-0 items-center gap-2 border-b border-border bg-sidebar px-3">
                            <span className="flex shrink-0 items-center gap-1" aria-hidden>
                              <span className="size-1.5 rounded-full bg-border" />
                              <span className="size-1.5 rounded-full bg-border" />
                              <span className="size-1.5 rounded-full bg-border" />
                            </span>
                            <span className="min-w-0 flex-1 truncate rounded-sm bg-muted px-2 py-0.5 text-center font-mono text-[10px] text-muted-foreground">
                              {previewHost}
                            </span>
                            <span className="shrink-0 font-mono text-[10px] text-muted-foreground">
                              {detail.screen
                                ? screenLabel(detail.screen)
                                : (engineLabel(detail.engine) ?? "—")}
                            </span>
                          </div>
                          <div className="relative min-h-0 flex-1 bg-card">
                            <img
                              key={previewShot}
                              src={previewShot}
                              alt={detail.displayName}
                              className="h-full w-full object-contain object-top"
                              onError={() => setPreviewFailed(true)}
                            />
                          </div>
                        </div>
                      ) : (
                        <div className="flex h-full min-h-[320px] w-full flex-col items-center justify-center gap-3 rounded-md border border-border bg-card px-6 py-10 text-center">
                          <span
                            className={cn(
                              "flex size-10 items-center justify-center rounded-full",
                              running
                                ? "bg-success-muted text-success-muted-foreground"
                                : detail.state === "failed"
                                  ? "bg-destructive-muted text-destructive-muted-foreground"
                                  : "bg-muted text-muted-foreground",
                            )}
                          >
                            {running ? (
                              <Eye className="size-5" />
                            ) : detail.state === "failed" ? (
                              <Square className="size-5" />
                            ) : (
                              <Play className="size-5" />
                            )}
                          </span>
                          <p className="text-[13px] font-medium">{headerStateLabel}</p>
                          {detail.state === "starting" && hasStartProgress(detail) ? (
                            <StartProgressSteps t={t} profile={detail} />
                          ) : (
                            <p className="max-w-sm text-xs text-muted-foreground">
                              {running
                                ? t.runningReadyHint
                                : detail.state === "starting"
                                  ? t.startingLabel
                                  : detail.state === "failed"
                                    ? t.failed
                                    : t.startForEnvCheckHint}
                            </p>
                          )}
                        </div>
                      )}
                    </div>
                  </>
                )}
              </div>
              {hasInsights && (
                <div className="shrink-0 overflow-hidden rounded-lg border border-border bg-card">
                  <div className="flex items-center justify-between gap-2 border-b border-border px-3 py-2">
                    <h2 className="text-[12px] leading-4 font-medium">{t.opStream}</h2>
                    <span
                      className={cn(
                        "flex items-center gap-1.5 text-[11px]",
                        running ? "text-success-muted-foreground" : "text-muted-foreground",
                      )}
                    >
                      <span
                        aria-hidden
                        className={cn(
                          "size-1.5 rounded-full",
                          running ? "bg-success" : "bg-muted-foreground/50",
                        )}
                      />
                      {running ? t.opStreamRunning : headerStateLabel}
                    </span>
                  </div>
                  <div className="max-h-40 overflow-y-auto px-3 py-1">
                    {operations.length === 0 ? (
                      insightsFailed ? (
                        <ErrorRetry
                          message={t.loadFailed}
                          retryLabel={t.retry}
                          onRetry={() => void loadInsights()}
                        />
                      ) : (
                        <p className="py-2 text-[11px] text-muted-foreground">{t.opStreamEmpty}</p>
                      )
                    ) : (
                      <ul className="divide-y divide-border/60">
                        {operations.slice(0, 10).map((op) => (
                          <li
                            key={op.id}
                            className="flex items-center gap-3 py-1.5 font-mono text-[11px]"
                          >
                            <span className="shrink-0 text-muted-foreground tabular-nums">
                              {formatOpTime(op.at)}
                            </span>
                            <span className="min-w-0 flex-1 truncate">{op.kind}()</span>
                            <span
                              className={cn(
                                "shrink-0 font-sans text-[10px] font-medium",
                                op.status === "ok"
                                  ? "text-success-muted-foreground"
                                  : "text-destructive",
                              )}
                            >
                              {op.status === "ok" ? "OK" : t.opStreamFailed}
                            </span>
                            {op.latencyMs != null && (
                              <span className="shrink-0 text-muted-foreground tabular-nums">
                                {op.latencyMs} ms
                              </span>
                            )}
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                </div>
              )}
              {notice && <p className="text-xs text-muted-foreground">{notice}</p>}
            </main>

            <aside
              key={profileId}
              className="flex min-w-0 shrink-0 flex-col border-t border-border bg-card lg:w-72 lg:border-t-0 lg:border-l"
            >
              <div className="flex shrink-0 items-center gap-1 border-b border-border p-2">
                <div
                  role="tablist"
                  aria-label={t.detail}
                  className="grid flex-1 grid-cols-3 gap-0.5 rounded-md bg-muted p-0.5"
                >
                  {(
                    [
                      ["runtime", t.tabRuntime],
                      ["fingerprint", t.tabFingerprint],
                      ["assets", t.tabAccess],
                    ] as const
                  ).map(([value, label]) => (
                    <Button
                      key={value}
                      type="button"
                      role="tab"
                      data-value={value}
                      variant="ghost"
                      aria-selected={inspectorTab === value}
                      aria-pressed={inspectorTab === value}
                      className={cn(
                        "h-7 rounded-sm px-2 text-[11px] font-medium",
                        inspectorTab === value
                          ? "bg-popover text-foreground shadow-sm hover:bg-popover"
                          : "text-muted-foreground",
                      )}
                      onClick={() => setInspectorTab(value)}
                    >
                      {label}
                    </Button>
                  ))}
                </div>
              </div>
              <div className="min-h-0 flex-1 overflow-y-auto px-4 py-4">
                {inspectorTab === "runtime" && (
                  <>
                    <Section
                      title={t.sectionProxy}
                      hint={
                        running && caps.proxyWhileRunning ? (
                          <Tooltip>
                            <TooltipTrigger asChild>
                              <Button
                                type="button"
                                size="icon-xs"
                                variant="ghost"
                                aria-label={t.proxyAppliesNextStart}
                              >
                                <Info />
                              </Button>
                            </TooltipTrigger>
                            <TooltipContent>{t.proxyAppliesNextStart}</TooltipContent>
                          </Tooltip>
                        ) : running && !caps.proxyWhileRunning ? (
                          t.stopToEditHint
                        ) : undefined
                      }
                    >
                      {caps.proxies && libraryProxies.length > 0 && (
                        <Row label={t.proxyLibFromLibrary}>
                          <Select
                            value={detail.proxyId ?? "direct"}
                            disabled={
                              !canOperate || !hydrated || (running && !caps.proxyWhileRunning)
                            }
                            onValueChange={(next) => void rebindProxy(next)}
                          >
                            <SelectTrigger
                              aria-label={t.proxyLibFromLibrary}
                              className={`h-7 w-full px-2 text-[13px] ${FIELD_CLASS}`}
                            >
                              <SelectValue />
                            </SelectTrigger>
                            <SelectContent>
                              <SelectItem value="direct">{t.proxyLibManual}</SelectItem>
                              {libraryProxies.map((proxy) => (
                                <SelectItem key={proxy.id} value={proxy.id}>
                                  {proxy.displayName} · {proxy.protocol}://
                                  {proxy.address}
                                </SelectItem>
                              ))}
                            </SelectContent>
                          </Select>
                        </Row>
                      )}
                      <ProxyFields
                        t={t}
                        sourceValue={detail.proxyUriMasked ?? ""}
                        disabled={!canOperate || !hydrated || (running && !caps.proxyWhileRunning)}
                        running={running}
                        onSave={async (proxyUri, wasRunning) => {
                          await adapter.update(profileId, { proxyUri });
                          await load();
                          await onChanged?.();
                          if (wasRunning && caps.proxyWhileRunning) {
                            setProxyNeedsRestart(true);
                          }
                        }}
                      />
                      <Row
                        label={t.exitPlace}
                        action={
                          <Tooltip>
                            <TooltipTrigger asChild>
                              <Button
                                type="button"
                                size="icon-sm"
                                variant="ghost"
                                aria-label={t.checkProxy}
                                disabled={locked || !canOperate}
                                onClick={() =>
                                  void act(async () => {
                                    const result = await adapter.proxyCheck(profileId);
                                    if (!result.ok && result.error) {
                                      // Raw probe errors are diagnostics for
                                      // the log only; the row renders the
                                      // localized failure copy (ADR-0046).
                                      console.error("proxy check failed:", result.error);
                                    }
                                    setProxyResult(result);
                                  }, "proxyCheck")
                                }
                              >
                                <RefreshCw />
                              </Button>
                            </TooltipTrigger>
                            <TooltipContent>{t.checkProxy}</TooltipContent>
                          </Tooltip>
                        }
                      >
                        <span className="block truncate">{proxyExitValue}</span>
                      </Row>
                      {(proxyResult || proxyDetailParts.length > 0) && (
                        <div className="py-1 pl-[calc(5rem+0.75rem)]">
                          {!proxyResult || proxyResult.ok ? (
                            proxyDetailParts.length > 0 && (
                              <p className="truncate font-mono text-xs text-muted-foreground">
                                {proxyDetailParts.join(" · ")}
                              </p>
                            )
                          ) : (
                            <p className="text-xs text-destructive">{t.proxyCheckFailed}</p>
                          )}
                        </div>
                      )}
                      {running && caps.proxyWhileRunning && canOperate && proxyNeedsRestart && (
                        <div className="py-1">
                          <Button
                            type="button"
                            variant="link"
                            size="xs"
                            className="h-auto px-0 text-xs"
                            disabled={locked}
                            onClick={() => void saveAndRestart()}
                          >
                            {t.saveAndRestart}
                          </Button>
                        </div>
                      )}
                    </Section>
                    <Section title={t.sectionLifecycle}>
                      <InputFieldRow
                        t={t}
                        id="detail-start-url"
                        label={t.startUrl}
                        source={detail.startUrl ?? ""}
                        onCommit={async (value) => {
                          await updateValue({ startUrl: value ? value : null });
                        }}
                        disabled={!canOperate || !hydrated}
                        mono
                      />
                      {caps.resident && (
                        <SwitchFieldRow
                          t={t}
                          label={t.resident}
                          source={Boolean(detail.resident)}
                          disabled={!canOperate || locked}
                          onError={handleResidentError}
                          onCommit={async (checked) => {
                            await updateValue({ resident: checked }, (p) => ({
                              ...p,
                              resident: checked,
                            }));
                          }}
                        />
                      )}
                      {caps.idleAutoSnapshot && (
                        <NumberFieldRow
                          t={t}
                          id="detail-idle-stop"
                          label={t.idleStopLabel}
                          source={
                            detail.idleStopMinutes == null ? "" : String(detail.idleStopMinutes)
                          }
                          unit={t.minutesUnit}
                          disabled={!canOperate || !hydrated}
                          onCommit={async (value) => {
                            const trimmed = value.trim();
                            const parsed = trimmed === "" ? null : Number(trimmed);
                            if (parsed != null && (!Number.isFinite(parsed) || parsed < 0)) {
                              throw new Error(t.actionFailed);
                            }
                            await updateValue({ idleStopMinutes: parsed });
                          }}
                        />
                      )}
                    </Section>
                    <Section title={t.sectionIdentity}>
                      <TagsRow
                        t={t}
                        tags={detail.tags}
                        canEdit={canOperate}
                        disabled={!canOperate || !hydrated}
                        onCommit={async (tags) => {
                          await updateValue({ tags });
                        }}
                      />
                      <Row label={t.engine}>
                        <span className="flex min-w-0 items-center gap-2">
                          <span className="truncate">{engineLabel(detail.engine) ?? "—"}</span>
                          {engineVersionText && (
                            <span className="shrink-0 font-mono text-xs text-muted-foreground">
                              {engineVersionText}
                            </span>
                          )}
                        </span>
                      </Row>
                      {caps.nodes && (
                        <Row label={t.hosting}>
                          <span className="flex min-w-0 flex-col gap-0.5">
                            <span className="flex min-w-0 items-center gap-2">
                              <span className="truncate">
                                {detail.hostKind === "node"
                                  ? (detail.nodeName ?? "—")
                                  : detail.placementRegion
                                    ? placementRegionLabel(t, detail.placementRegion)
                                    : t.hostingCloud}
                              </span>
                              {hostingStatus && (
                                <span className="shrink-0 text-xs text-muted-foreground">
                                  {hostingStatus}
                                </span>
                              )}
                            </span>
                            {failoverNote && (
                              <span className="text-xs text-muted-foreground">{failoverNote}</span>
                            )}
                          </span>
                        </Row>
                      )}
                      <Row label={t.createdAt}>
                        <span className="block truncate font-mono text-xs text-muted-foreground">
                          {formatDate(detail.createdAt)}
                        </span>
                      </Row>
                    </Section>
                    {metrics && <MetricsStrip t={t} metrics={metrics} />}
                  </>
                )}
                {inspectorTab === "fingerprint" && (
                  <>
                    <Section title={t.fingerprintSelfcheck}>
                      <Row
                        label={t.statusInfo}
                        action={
                          <>
                            <Tooltip>
                              <TooltipTrigger asChild>
                                <Button
                                  type="button"
                                  size="icon-sm"
                                  variant="ghost"
                                  aria-label={t.fingerprintSelfcheck}
                                  disabled={!running || locked || !canOperate}
                                  onClick={() =>
                                    void act(async () => {
                                      const res = await adapter.selfcheck(profileId);
                                      setSelfcheck(res.checks ?? []);
                                    }, "selfcheck")
                                  }
                                >
                                  <RefreshCw />
                                </Button>
                              </TooltipTrigger>
                              <TooltipContent>{t.fingerprintSelfcheck}</TooltipContent>
                            </Tooltip>
                            <Tooltip>
                              <TooltipTrigger asChild>
                                <Button
                                  type="button"
                                  size="icon-sm"
                                  variant="ghost"
                                  aria-label={t.detail}
                                  disabled={locked}
                                  onClick={() => openDialog("selfcheck")}
                                >
                                  <ChevronRight />
                                </Button>
                              </TooltipTrigger>
                              <TooltipContent>{t.detail}</TooltipContent>
                            </Tooltip>
                          </>
                        }
                      >
                        <span
                          className={`block truncate ${
                            selfcheck && selfcheckIssues > 0 ? "text-destructive" : undefined
                          }`}
                        >
                          {selfcheckSummary}
                        </span>
                      </Row>
                    </Section>
                    <Section
                      title={t.sectionPlatform}
                      hint={running ? t.stopToEditHint : undefined}
                    >
                      <Row label={t.platformLabel}>
                        {platformLabel(sources.platform) ?? sources.platform}
                      </Row>
                      {showScreen && (
                        <SelectFieldRow
                          t={t}
                          label={t.screenLabel}
                          source={sources.screen}
                          options={[...new Set([sources.screen, ...SCREEN_OPTIONS])].map(
                            (value) => ({ value, label: screenLabel(value) }),
                          )}
                          disabled={running || !canOperate || !hydrated}
                          onCommit={async (screen) => {
                            const base = fieldSources(detail);
                            await updateValue(screenPatch({ screen }, base, showScreen));
                          }}
                        />
                      )}
                      <TimezoneFieldRow
                        t={t}
                        locale={locale}
                        source={sources.timezone}
                        actual={detail.timezone}
                        disabled={running || !canOperate || !hydrated}
                        calibrateDisabled={locked || !canOperate}
                        onCommit={async (timezone) => {
                          await updateValue({ timezone });
                        }}
                        onCalibrate={calibrate}
                      />
                      <LanguageFieldRow
                        t={t}
                        locale={locale}
                        source={sources.language}
                        actual={detail.language}
                        disabled={running || !canOperate || !hydrated}
                        onCommit={async (language) => {
                          await updateValue({ language });
                        }}
                      />
                      <Row
                        label={t.fingerprintSeed}
                        action={
                          <IconCopyButton
                            t={t}
                            value={detail.seed != null ? String(detail.seed) : ""}
                            disabled={detail.seed == null}
                          />
                        }
                      >
                        <span className="block truncate font-mono text-xs">
                          {detail.seed != null ? String(detail.seed) : "—"}
                        </span>
                      </Row>
                      {caps.cameraPassthrough && engineSupportsCamera(detail.engine) && (
                        <SwitchFieldRow
                          t={t}
                          label={t.cameraPassthrough}
                          source={Boolean(detail.cameraPassthrough)}
                          valueText={t.useLocalCamera}
                          disabled={!canOperate || locked}
                          onCommit={async (checked) => {
                            await updateValue({ cameraPassthrough: checked }, (p) => ({
                              ...p,
                              cameraPassthrough: checked,
                            }));
                          }}
                        />
                      )}
                    </Section>
                  </>
                )}
                {inspectorTab === "assets" && (
                  <>
                    <Section title={t.connection}>
                      {engineSupportsCdp(detail.engine) && (
                        <Row
                          label={t.cdpEndpoint}
                          action={<IconCopyButton t={t} value={cdpEndpoint} />}
                        />
                      )}
                      {engineSupportsPlaywright(detail.engine) && playwrightEndpoint && (
                        <Row
                          label={t.playwrightEndpoint}
                          action={<IconCopyButton t={t} value={playwrightEndpoint} />}
                        >
                          <span className="flex min-w-0 flex-col gap-0.5">
                            <span className="block truncate font-mono text-xs">
                              {playwrightEndpoint}
                            </span>
                            <span className="text-xs text-muted-foreground">
                              {t.playwrightClientNote}
                            </span>
                            <span className="text-xs text-muted-foreground">
                              {t.playwrightSecurityNote}
                            </span>
                          </span>
                        </Row>
                      )}
                      <Row label={t.mcpTitle} action={<IconCopyButton t={t} value={mcpConfig} />} />
                    </Section>
                    <Section title={t.sectionAssets}>
                      {caps.vault && adapter.listVaultEntries && (
                        <Row
                          label={t.vaultCredentials}
                          action={
                            <>
                              {newTabAction("vault")}
                              <Tooltip>
                                <TooltipTrigger asChild>
                                  <Button
                                    type="button"
                                    size="icon-sm"
                                    variant="ghost"
                                    aria-label={t.vaultCredentials}
                                    disabled={locked}
                                    onClick={() => openDialog("vault")}
                                  >
                                    <ChevronRight />
                                  </Button>
                                </TooltipTrigger>
                                <TooltipContent>{t.vaultCredentials}</TooltipContent>
                              </Tooltip>
                            </>
                          }
                        >
                          <span className="block truncate">
                            {vaultCount == null ? "—" : t.vaultCount(vaultCount)}
                          </span>
                        </Row>
                      )}
                      <Row
                        label={t.extensions}
                        action={
                          <>
                            {newTabAction("extensions")}
                            <Tooltip>
                              <TooltipTrigger asChild>
                                <Button
                                  type="button"
                                  size="icon-sm"
                                  variant="ghost"
                                  aria-label={t.extensions}
                                  disabled={locked}
                                  onClick={() => openDialog("extensions")}
                                >
                                  <ChevronRight />
                                </Button>
                              </TooltipTrigger>
                              <TooltipContent>{t.extensions}</TooltipContent>
                            </Tooltip>
                          </>
                        }
                      >
                        <span className="block truncate">
                          {extensionsCount == null ? "—" : t.extensionCount(extensionsCount)}
                        </span>
                      </Row>
                      <Row
                        label={t.snapshots}
                        action={
                          <>
                            {newTabAction("snapshots")}
                            <Tooltip>
                              <TooltipTrigger asChild>
                                <Button
                                  type="button"
                                  size="icon-sm"
                                  variant="ghost"
                                  aria-label={t.snapshots}
                                  disabled={locked}
                                  onClick={() => openDialog("snapshots")}
                                >
                                  <ChevronRight />
                                </Button>
                              </TooltipTrigger>
                              <TooltipContent>{t.snapshots}</TooltipContent>
                            </Tooltip>
                          </>
                        }
                      >
                        <span className="block truncate font-mono text-xs">
                          {latestSnapshotAt === undefined
                            ? "—"
                            : latestSnapshotAt === null
                              ? t.none
                              : formatDate(latestSnapshotAt)}
                        </span>
                      </Row>
                      {caps.idleAutoSnapshot && (
                        <NumberFieldRow
                          t={t}
                          id="detail-auto-snapshot"
                          label={t.autoSnapshotLabel}
                          source={
                            detail.autoSnapshotHours == null ? "" : String(detail.autoSnapshotHours)
                          }
                          unit={t.hoursUnit}
                          disabled={!canOperate || !hydrated}
                          onCommit={async (value) => {
                            const trimmed = value.trim();
                            const parsed = trimmed === "" ? null : Number(trimmed);
                            if (parsed != null && (!Number.isFinite(parsed) || parsed < 0)) {
                              throw new Error(t.actionFailed);
                            }
                            await updateValue({ autoSnapshotHours: parsed });
                          }}
                        />
                      )}
                      <Row
                        label={t.logsDisk}
                        action={
                          <>
                            {newTabAction("logs")}
                            <Tooltip>
                              <TooltipTrigger asChild>
                                <Button
                                  type="button"
                                  size="icon-sm"
                                  variant="ghost"
                                  aria-label={t.logsDisk}
                                  disabled={locked}
                                  onClick={() => openDialog("logs")}
                                >
                                  <ChevronRight />
                                </Button>
                              </TooltipTrigger>
                              <TooltipContent>{t.logsDisk}</TooltipContent>
                            </Tooltip>
                          </>
                        }
                      >
                        <span className="block truncate font-mono text-xs">
                          {diskSummary == null ? "—" : `${diskSummary.totalMb} MB`}
                        </span>
                      </Row>
                    </Section>
                  </>
                )}
              </div>
              <div className="flex shrink-0 items-center gap-2 border-t border-border p-2.5">
                {canOperate && (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="h-7 flex-1 gap-1 px-2 text-[11px] font-medium"
                    disabled={locked}
                    onClick={() => openDialog("clone")}
                  >
                    {t.clone}
                  </Button>
                )}
                {canOperate && (
                  <DropdownMenu>
                    <Tooltip>
                      <TooltipTrigger asChild>
                        <DropdownMenuTrigger asChild>
                          <Button
                            type="button"
                            size="icon-sm"
                            variant="outline"
                            aria-label={t.more}
                            disabled={locked}
                            className="size-7 shrink-0 rounded-md border-border bg-card text-muted-foreground hover:text-foreground"
                          >
                            <MoreVertical />
                          </Button>
                        </DropdownMenuTrigger>
                      </TooltipTrigger>
                      <TooltipContent>{t.more}</TooltipContent>
                    </Tooltip>
                    <DropdownMenuContent align="end" className="w-44">
                      <DropdownMenuItem
                        variant="destructive"
                        disabled={locked || running}
                        onClick={() => setConfirmDelete(true)}
                      >
                        <Trash2 /> {t.deleteBrowser}
                      </DropdownMenuItem>
                    </DropdownMenuContent>
                  </DropdownMenu>
                )}
              </div>
            </aside>
          </div>
        </div>

        <QuotaHoursDialog t={t} open={quotaDialogOpen} onClose={() => setQuotaDialogOpen(false)} />
        <ConfirmDialog
          open={confirmForce}
          title={t.forceTakeover}
          confirmLabel={t.forceTakeover}
          cancelLabel={t.cancel}
          destructive={false}
          busy={busy}
          onClose={() => setConfirmForce(false)}
          onConfirm={() => {
            setConfirmForce(false);
            void act(async () => {
              await adapter.lease(profileId, "acquire", true);
              setLiveDisconnected(false);
              controlExitRef.current = false;
              const session = await adapter.remoteSession(profileId, "control");
              setLive(session);
            }, "takeover");
          }}
        />
        <ConfirmDialog
          open={confirmDelete}
          title={t.confirmDeleteProfile(detail.displayName)}
          description={t.deleteProfileBody}
          confirmLabel={busyAction === "delete" ? t.deleting : t.delete}
          cancelLabel={t.cancel}
          busy={busy}
          onClose={() => setConfirmDelete(false)}
          onConfirm={() => {
            void act(
              async () => {
                await adapter.remove(profileId);
                onBack();
              },
              "delete",
              { reload: false },
            ).then((ok) => {
              if (ok) setConfirmDelete(false);
            });
          }}
        />

        {dialog === "selfcheck" && (
          <SelfcheckDialog
            locale={locale}
            items={selfcheck}
            running={running}
            onClose={() => closeDialog()}
          />
        )}
        {dialog === "vault" && caps.vault && adapter.listVaultEntries && (
          <VaultDialog
            adapter={adapter}
            profileId={profileId}
            locale={locale}
            onClose={() => closeDialog()}
          />
        )}
        {dialog === "extensions" && (
          <ExtensionsDialog
            adapter={adapter}
            locale={locale}
            id={profileId}
            canOperate={canOperate}
            running={running}
            restartBusy={busyAction === "restart"}
            toast={toast}
            onRestart={() => restart()}
            onCountChange={setExtensionsCount}
            onClose={() => closeDialog()}
          />
        )}
        {dialog === "logs" && (
          <LogsDiskDialog
            adapter={adapter}
            locale={locale}
            id={profileId}
            canOperate={canOperate}
            toast={toast}
            onDiskChange={setDiskSummary}
            onClose={() => closeDialog()}
          />
        )}
        {dialog === "snapshots" && (
          <SnapshotsDialog
            adapter={adapter}
            locale={locale}
            profileId={profileId}
            profileName={detail.displayName}
            canOperate={canOperate}
            toast={toast}
            snapshotsUrl={viewUrl("snapshots")}
            onClose={() => closeDialog()}
            onChanged={async () => {
              await load();
              try {
                const rows = await adapter.listSnapshots(profileId);
                let latest: string | null = null;
                for (const row of rows) {
                  if (!row.createdAt) continue;
                  if (!latest || Date.parse(row.createdAt) > Date.parse(latest)) {
                    latest = row.createdAt;
                  }
                }
                setLatestSnapshotAt(latest);
              } catch {
                setLatestSnapshotAt(null);
              }
            }}
          />
        )}
        {dialog === "clone" && (
          <CloneBrowserDialog
            adapter={adapter}
            locale={locale}
            source={detail}
            open
            toast={toast}
            onClose={() => closeDialog()}
            onCloned={async () => {
              setRailReloadKey((n) => n + 1);
              await onChanged?.();
            }}
          />
        )}
        {mobileRailDrawer}
      </section>
    </TooltipProvider>
  );
}
