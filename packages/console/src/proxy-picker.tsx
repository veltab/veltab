/**
 * ProxyPicker (@veltab/console): the one proxy choice shared by
 * the create dialog and the browser list's proxy editor — a
 * three-mode segmented control (library / paste a link / direct)
 * replacing the per-surface proxy forms that used to disagree.
 *
 * Library rows carry the exit the server recorded for each entry
 * (ProxyInfo exit fields), so picking a proxy shows where the new
 * browser will appear to live. A pasted link parses live into a
 * preview, and on editions with the proxyUriCheck capability it
 * can be probed before anything is created; editions without it
 * (the hosted backend refuses arbitrary-proxy probing) show a note
 * that the exit is detected at creation instead.
 */
import { Badge } from "@veltab/ui/components/ui/badge";
import { Button } from "@veltab/ui/components/ui/button";
import {
  Field,
  FieldError,
  FieldLabel,
} from "@veltab/ui/components/ui/field";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
} from "@veltab/ui/components/ui/input-group";
import { Switch } from "@veltab/ui/components/ui/switch";
import { Tabs, TabsList, TabsTrigger } from "@veltab/ui/components/ui/tabs";
import { cn } from "@veltab/ui/lib/utils";
import { Check, Loader2, Search } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import type { BrowserAdapter, ProxyInfo } from "./adapter";
import { messages, type Locale } from "./i18n/index";
import {
  IDLE_PROXY_CHECK,
  knownExitCalibration,
  proxyExitPlace,
  type ProxyPickerValue,
  type ProxyUriCheckState,
} from "./proxy-selection";
import { isValidProxy, parseProxyUriParts } from "./proxy-uri";

export type { ProxyPickerValue, ProxyUriCheckState };

function statusDotClass(status: ProxyInfo["status"]): string {
  return status === "ok"
    ? "bg-success"
    : status === "failed"
      ? "bg-destructive"
      : "bg-muted-foreground";
}

export function ProxyPicker({
  adapter,
  locale,
  value,
  onChange,
  libraryProxies,
  disabled = false,
  onCheckStateChange,
}: {
  adapter: BrowserAdapter;
  locale: Locale;
  value: ProxyPickerValue;
  onChange: (next: ProxyPickerValue) => void;
  /** Library rows (capability: proxies); empty when unavailable. */
  libraryProxies: ProxyInfo[];
  disabled?: boolean;
  /** Reports the manual-mode check lifecycle for submit gating. */
  onCheckStateChange?: (state: ProxyUriCheckState) => void;
}) {
  const t = messages(locale);
  const caps = adapter.capabilities;
  const libraryAvailable = Boolean(caps.proxies && adapter.listProxies);
  const canCheckUri = Boolean(caps.proxyUriCheck && adapter.proxyCheckUri);
  // Saving to the library only makes sense where the library is
  // actually reachable; without it the switch (and its copy) would
  // promise a mode the picker cannot offer.
  const canSaveToLibrary = libraryAvailable && Boolean(adapter.createProxy);
  const [query, setQuery] = useState("");
  const [uriTouched, setUriTouched] = useState(false);
  const [check, setCheck] = useState<ProxyUriCheckState>(IDLE_PROXY_CHECK);
  const checkRef = useRef(check);
  checkRef.current = check;

  const reportCheck = (next: ProxyUriCheckState) => {
    setCheck(next);
    onCheckStateChange?.(next);
  };

  const manualUri = value.kind === "manual" ? value.uri : "";
  // Any edit invalidates the previous check: its result (and any
  // submit warning built on it) belongs to the old URI text.
  useEffect(() => {
    if (checkRef.current.uri !== manualUri.trim() && checkRef.current.status !== "idle") {
      reportCheck(IDLE_PROXY_CHECK);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [manualUri]);

  const shownProxies = useMemo(() => {
    const needle = query.trim().toLowerCase();
    if (!needle) return libraryProxies;
    return libraryProxies.filter((proxy) =>
      [
        proxy.displayName,
        proxy.address,
        proxy.host,
        proxy.region ?? "",
        proxy.exitCountry ?? "",
        proxy.exitCity ?? "",
        proxy.protocol,
      ].some((field) => field.toLowerCase().includes(needle)),
    );
  }, [libraryProxies, query]);

  const parts =
    value.kind === "manual" && value.uri.trim()
      ? parseProxyUriParts(value.uri)
      : null;
  const uriInvalid =
    value.kind === "manual" &&
    uriTouched &&
    value.uri.trim() !== "" &&
    !isValidProxy(value.uri.trim());

  const calibration = knownExitCalibration(value, libraryProxies, check);

  const runCheck = async () => {
    if (!adapter.proxyCheckUri || value.kind !== "manual") return;
    const uri = value.uri.trim();
    if (!isValidProxy(uri)) {
      setUriTouched(true);
      return;
    }
    reportCheck({ uri, status: "checking" });
    const result = await adapter.proxyCheckUri(uri);
    reportCheck({ uri, status: result.ok ? "ok" : "failed", result });
  };

  const modes: { id: ProxyPickerValue["kind"]; label: string }[] = [
    ...(libraryAvailable
      ? [{ id: "library" as const, label: t.proxyLibFromLibrary }]
      : []),
    { id: "manual" as const, label: t.proxyPickerPaste },
    { id: "direct" as const, label: t.direct },
  ];

  const switchMode = (kind: ProxyPickerValue["kind"]) => {
    if (kind === value.kind) return;
    if (kind === "library") onChange({ kind: "library", proxyId: null });
    else if (kind === "manual")
      onChange({ kind: "manual", uri: "", saveToLibrary: false });
    else onChange({ kind: "direct" });
  };

  return (
    <div className="space-y-3">
      <Tabs
        value={value.kind}
        onValueChange={(next) => switchMode(next as ProxyPickerValue["kind"])}
      >
        <TabsList aria-label={t.proxy} className="w-full">
          {modes.map((mode) => (
            <TabsTrigger
              key={mode.id}
              value={mode.id}
              disabled={disabled}
              className="flex-1"
            >
              {mode.label}
            </TabsTrigger>
          ))}
        </TabsList>
      </Tabs>

      {value.kind === "library" && (
        <div className="space-y-2">
          {libraryProxies.length === 0 ? (
            <p className="text-xs text-muted-foreground">{t.proxyPickerEmpty}</p>
          ) : (
            <>
              <InputGroup className="h-9">
                <InputGroupAddon align="inline-start">
                  <Search aria-hidden className="size-4" />
                </InputGroupAddon>
                <InputGroupInput
                  aria-label={t.proxyLibSearch}
                  placeholder={t.proxyLibSearch}
                  value={query}
                  disabled={disabled}
                  onChange={(e) => setQuery(e.target.value)}
                />
              </InputGroup>
              <div
                role="radiogroup"
                aria-label={t.proxyLibFromLibrary}
                className="max-h-44 space-y-1 overflow-y-auto pr-0.5"
              >
                {shownProxies.length === 0 && (
                  <p className="py-2 text-xs text-muted-foreground">
                    {t.proxyLibNoMatch}
                  </p>
                )}
                {shownProxies.map((proxy) => {
                  const selected = value.proxyId === proxy.id;
                  const place = proxyExitPlace(proxy);
                  return (
                    <button
                      key={proxy.id}
                      type="button"
                      role="radio"
                      aria-checked={selected}
                      disabled={disabled}
                      onClick={() => onChange({ kind: "library", proxyId: proxy.id })}
                      className={cn(
                        "flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left transition-colors",
                        selected
                          ? "bg-muted text-foreground"
                          : "hover:bg-muted/50",
                      )}
                    >
                      <span
                        aria-hidden
                        className={cn(
                          "size-1.5 shrink-0 rounded-full",
                          statusDotClass(proxy.status),
                        )}
                      />
                      <span className="grid min-w-0 flex-1 gap-0.5">
                        <span className="flex items-baseline gap-2">
                          <span className="truncate text-[13px] font-medium">
                            {proxy.displayName}
                          </span>
                          <span className="shrink-0 font-mono text-[11px] text-muted-foreground">
                            {proxy.protocol}://{proxy.address}
                          </span>
                        </span>
                        <span className="truncate text-[11px] text-muted-foreground">
                          {place ?? t.proxyLibStatusUnknown}
                          {proxy.exitIp ? ` · ${proxy.exitIp}` : ""}
                        </span>
                      </span>
                      {proxy.status === "ok" && proxy.latencyMs != null && (
                        <span className="shrink-0 font-mono text-[11px] text-muted-foreground tabular-nums">
                          {proxy.latencyMs} ms
                        </span>
                      )}
                      {selected && (
                        <Check aria-hidden className="size-4 shrink-0" />
                      )}
                    </button>
                  );
                })}
              </div>
            </>
          )}
        </div>
      )}

      {value.kind === "manual" && (
        <div className="space-y-2.5">
          <Field data-invalid={uriInvalid || undefined} className="gap-1.5">
            <FieldLabel htmlFor="proxy-picker-uri">{t.proxyLibUri}</FieldLabel>
            <InputGroup className="h-9">
              <InputGroupInput
                id="proxy-picker-uri"
                className="font-mono text-xs"
                value={value.uri}
                placeholder="socks5://user:pass@host:1080"
                aria-invalid={uriInvalid}
                disabled={disabled}
                onBlur={() => setUriTouched(true)}
                onChange={(e) =>
                  onChange({ ...value, uri: e.target.value })
                }
              />
              {parts && (
                <InputGroupAddon align="inline-end">
                  <Check aria-hidden className="size-4" />
                </InputGroupAddon>
              )}
            </InputGroup>
            {uriInvalid && (
              <FieldError className="text-xs">{t.proxyInvalid}</FieldError>
            )}
          </Field>

          {parts && (
            <div className="flex flex-wrap gap-1.5" aria-label={t.proxyLibUri}>
              <Badge variant="secondary" className="font-mono text-[10px]">
                {parts.protocol}
              </Badge>
              <Badge variant="secondary" className="font-mono text-[10px]">
                {parts.host}
                {parts.port ? `:${parts.port}` : ""}
              </Badge>
              {(parts.username || parts.password) && (
                <Badge variant="secondary" className="font-mono text-[10px]">
                  {t.proxyLibUsername} · ••••••
                </Badge>
              )}
            </div>
          )}

          {canCheckUri ? (
            <div className="flex items-center gap-2.5">
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={disabled || check.status === "checking" || !parts}
                onClick={() => void runCheck()}
              >
                {check.status === "checking" ? (
                  <Loader2 className="animate-spin" />
                ) : null}
                {check.status === "checking" ? t.proxyLibTesting : t.proxyLibTest}
              </Button>
              {check.status === "ok" && check.result && (
                <p className="min-w-0 truncate font-mono text-[11px] text-muted-foreground">
                  {[
                    check.result.geo?.ip,
                    [check.result.geo?.country, check.result.geo?.city]
                      .filter(Boolean)
                      .join(" · "),
                    check.result.geo?.timezone,
                    check.result.geo?.lang,
                    check.result.latencyMs !== undefined
                      ? `${check.result.latencyMs} ms`
                      : null,
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                </p>
              )}
              {check.status === "failed" && (
                <p className="min-w-0 truncate text-[11px] text-destructive">
                  {check.result?.error ?? t.proxyPickerCheckFailed}
                </p>
              )}
            </div>
          ) : (
            // No pre-check in this edition: the auto-detect note is
            // a property of the mode, not of the typed URI, so it
            // shows even before anything is pasted.
            <p className="text-[11px] text-muted-foreground">
              {t.proxyPickerAutoNote}
            </p>
          )}

          {canSaveToLibrary && (
            <label
              htmlFor="proxy-picker-save"
              className="flex cursor-pointer items-center justify-between gap-3"
            >
              <span className="text-[13px]">{t.proxyPickerSaveToLibrary}</span>
              <Switch
                id="proxy-picker-save"
                checked={value.saveToLibrary}
                disabled={disabled}
                onCheckedChange={(next) =>
                  onChange({ ...value, saveToLibrary: next })
                }
              />
            </label>
          )}
        </div>
      )}

      {value.kind === "direct" && (
        <p className="text-xs text-muted-foreground">{t.proxyPickerDirectNote}</p>
      )}

      {calibration && (
        <p className="text-[11px] text-muted-foreground">
          {t.proxyPickerConsequence(
            calibration.timezone ?? t.regionAuto,
            calibration.language ?? t.regionAuto,
          )}
        </p>
      )}
    </div>
  );
}
