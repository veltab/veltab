/**
 * Shared API keys page (@veltab/console): managed key list with
 * scope editing, expiry, browser scope, 24h usage stats, and
 * quick-start snippets. Driven by the adapter's apiKeys client;
 * hosts gate visibility on capabilities.apiKeys. Ported from the
 * cloud edition page so both editions share one surface.
 */
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@veltab/ui/components/ui/alert-dialog";
import { Badge } from "@veltab/ui/components/ui/badge";
import { Button } from "@veltab/ui/components/ui/button";
import { Card, CardContent } from "@veltab/ui/components/ui/card";
import { Checkbox } from "@veltab/ui/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@veltab/ui/components/ui/dialog";
import { Input } from "@veltab/ui/components/ui/input";
import { InputGroup, InputGroupAddon, InputGroupInput } from "@veltab/ui/components/ui/input-group";
import { Label } from "@veltab/ui/components/ui/label";
import { RadioGroup, RadioGroupItem } from "@veltab/ui/components/ui/radio-group";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@veltab/ui/components/ui/select";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@veltab/ui/components/ui/table";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@veltab/ui/components/ui/tooltip";
import { cn } from "@veltab/ui/lib/utils";
import { Plus, Search, X } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type {
  ApiKeyInfo,
  ApiKeyScope,
  ApiKeyStats,
  BrowserAdapter,
  BrowserProfile,
} from "./adapter";
import { apiErrorText } from "./api-error";
import { CopyButton, ErrorRetry, ListSkeleton } from "./browser-shared";
import { messages, type Locale } from "./i18n/index";
import { PageHeader } from "./page-header";
import type { ToastFn } from "./toast";

const SOON_MS = 7 * 24 * 60 * 60 * 1000;
const PROTOCOLS = ["mcp", "pw-js", "pw-py", "cdp"] as const;
type SnippetTab = (typeof PROTOCOLS)[number];
type ExpiryValue = "never" | "30" | "90" | "180" | "365";

function formatDay(value: string | null | undefined): string {
  if (!value) return "—";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "—" : date.toLocaleDateString();
}

/** Relative timestamp localized via Intl; falls back to the date. */
function formatRelative(locale: string, value: string | null | undefined): string {
  if (!value) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "—";
  try {
    const rtf = new Intl.RelativeTimeFormat(locale, { numeric: "auto" });
    const diffMs = date.getTime() - Date.now();
    const abs = Math.abs(diffMs);
    if (abs < 60_000) return rtf.format(Math.round(diffMs / 1000), "second");
    if (abs < 3_600_000) return rtf.format(Math.round(diffMs / 60_000), "minute");
    if (abs < 86_400_000) return rtf.format(Math.round(diffMs / 3_600_000), "hour");
    if (abs < 30 * 86_400_000) return rtf.format(Math.round(diffMs / 86_400_000), "day");
    return formatDay(value);
  } catch {
    return formatDay(value);
  }
}

function mcpConfigJson(mcpUrl: string, key?: string): string {
  return JSON.stringify(
    {
      mcpServers: {
        veltab: {
          type: "http",
          url: mcpUrl,
          headers: { Authorization: `Bearer ${key || "<API_KEY>"}` },
        },
      },
    },
    null,
    2,
  );
}

function scopeBadge(scope: ApiKeyScope | undefined): ApiKeyScope {
  return scope ?? "write";
}

export function ApiKeysPage({
  adapter,
  locale,
  toast,
}: {
  adapter: BrowserAdapter;
  locale: Locale;
  toast?: ToastFn;
}) {
  const t = messages(locale);
  const client = adapter.apiKeys;
  const [keys, setKeys] = useState<ApiKeyInfo[] | null>(null);
  const [stats, setStats] = useState<ApiKeyStats | null>(null);
  const [profiles, setProfiles] = useState<BrowserProfile[]>([]);
  const [query, setQuery] = useState("");
  const [snippetTab, setSnippetTab] = useState<SnippetTab>("mcp");
  const [name, setName] = useState("");
  const [scope, setScope] = useState<ApiKeyScope>("write");
  const [expiresInDays, setExpiresInDays] = useState<ExpiryValue | "keep">("never");
  const [selectedProfiles, setSelectedProfiles] = useState<string[]>([]);
  const [editing, setEditing] = useState<ApiKeyInfo | null>(null);
  const [fresh, setFresh] = useState("");
  const [error, setError] = useState("");
  const [dialogError, setDialogError] = useState("");
  const [busy, setBusy] = useState(false);
  const [showDialog, setShowDialog] = useState(false);
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(timer);
  }, []);

  const tRef = useRef(t);
  useEffect(() => {
    tRef.current = t;
  }, [t]);

  const load = useCallback(async () => {
    if (!client) return;
    try {
      const result = await client.list({ includeRevoked: true });
      setKeys(result.apiKeys);
      setStats(result.stats ?? null);
      setError("");
      setNow(Date.now());
    } catch (e) {
      setKeys([]);
      setStats(null);
      setError(apiErrorText(e, tRef.current, tRef.current.loadFailed));
    }
  }, [client]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    let cancelled = false;
    void adapter
      .list()
      .then((result) => {
        if (!cancelled) setProfiles(result.profiles);
      })
      .catch(() => {
        // The scope picker degrades to "all instances" without a list.
      });
    return () => {
      cancelled = true;
    };
  }, [adapter]);

  const origin = typeof window !== "undefined" ? window.location.origin : "";
  const keyValue = fresh || "<API_KEY>";
  const mcpConfig = mcpConfigJson(`${origin}/mcp`, fresh || undefined);
  const cdpUrl = `${origin}/cdp/<profile-id>`;
  const snippets: Record<SnippetTab, string> = {
    mcp: mcpConfig,
    "pw-js": `import { chromium } from "playwright";\n\nconst browser = await chromium.connectOverCDP(\n  "${cdpUrl}",\n  { headers: { Authorization: "Bearer ${keyValue}" } },\n);\nconst context = browser.contexts()[0];`,
    "pw-py": `from playwright.sync_api import sync_playwright\n\nwith sync_playwright() as p:\n    browser = p.chromium.connect_over_cdp(\n        "${cdpUrl}",\n        headers={"Authorization": "Bearer ${keyValue}"},\n    )\n    context = browser.contexts()[0]`,
    cdp: `curl "${cdpUrl}/json/version" \\\n  -H "Authorization: Bearer ${keyValue}"`,
  };
  const snippetLabels: Record<SnippetTab, string> = {
    mcp: "MCP (HTTP)",
    "pw-js": "Playwright (JS)",
    "pw-py": "Playwright (Py)",
    cdp: "CDP",
  };

  const openCreate = () => {
    setEditing(null);
    setName("");
    setScope("write");
    setExpiresInDays("never");
    setSelectedProfiles([]);
    setDialogError("");
    setShowDialog(true);
  };

  const openEdit = (key: ApiKeyInfo) => {
    setEditing(key);
    setName(key.displayName);
    setScope(scopeBadge(key.scope));
    setExpiresInDays("keep");
    setSelectedProfiles(key.profileIds ?? []);
    setDialogError("");
    setShowDialog(true);
  };

  const submit = async () => {
    if (!client) return;
    setBusy(true);
    setDialogError("");
    try {
      if (editing) {
        const id = editing.name.split("/").pop()!;
        await client.update(id, {
          displayName: name.trim(),
          scope,
          ...(expiresInDays !== "keep"
            ? {
                expiresInDays: expiresInDays === "never" ? null : Number(expiresInDays),
              }
            : {}),
          profileIds: selectedProfiles,
        });
        setShowDialog(false);
        toast?.(t.saved);
        await load();
      } else {
        const result = await client.create({
          displayName: name.trim(),
          scope,
          ...(expiresInDays === "never" || expiresInDays === "keep"
            ? {}
            : { expiresInDays: Number(expiresInDays) }),
          profileIds: selectedProfiles,
        });
        setFresh(result.key);
        setShowDialog(false);
        await load();
      }
    } catch (e) {
      setDialogError(apiErrorText(e, t, t.loadFailed));
    } finally {
      setBusy(false);
    }
  };

  const revokeKey = async (keyName: string) => {
    if (!client) return;
    setBusy(true);
    try {
      await client.remove(keyName.split("/").pop()!);
      await load();
    } catch (e) {
      setError(apiErrorText(e, t, t.loadFailed));
    } finally {
      setBusy(false);
    }
  };

  const purgeKey = async (keyName: string) => {
    if (!client) return;
    setBusy(true);
    try {
      await client.remove(keyName.split("/").pop()!, true);
      await load();
    } catch (e) {
      setError(apiErrorText(e, t, t.loadFailed));
    } finally {
      setBusy(false);
    }
  };

  const allKeys = keys ?? [];
  const isExpired = (key: ApiKeyInfo) =>
    key.state === "expired" || Boolean(key.expiresAt && new Date(key.expiresAt).getTime() <= now);
  const activeKeys = allKeys.filter(
    (key) => !isExpired(key) && !key.revokeTime && key.state !== "revoked",
  );
  const expiringKeys = activeKeys.filter((key) => {
    if (!key.expiresAt) return false;
    const diff = new Date(key.expiresAt).getTime() - now;
    return diff > 0 && diff <= SOON_MS;
  });
  const expiringSoonest = [...expiringKeys].sort(
    (a, b) => new Date(a.expiresAt!).getTime() - new Date(b.expiresAt!).getTime(),
  )[0];
  const expiringDays = expiringSoonest?.expiresAt
    ? Math.max(1, Math.ceil((new Date(expiringSoonest.expiresAt).getTime() - now) / 86_400_000))
    : 0;
  const activeCount = stats?.activeKeys ?? activeKeys.length;
  const totalCount = stats?.totalKeys ?? allKeys.length;
  const calls24h = stats?.calls24h ?? 0;
  const successRate = stats?.successRate ?? null;
  const recentSource = stats?.recentSource ?? null;
  const recentAt = stats?.recentSourceAt ?? null;
  const needle = query.trim().toLowerCase();
  const shownKeys = allKeys.filter(
    (key) =>
      !needle ||
      key.displayName.toLowerCase().includes(needle) ||
      key.prefix.toLowerCase().includes(needle),
  );
  const instanceCount = profiles.length;
  const profileName = (id: string) =>
    profiles.find((profile) => profile.id === id)?.displayName ?? null;

  const scopeSummary = useMemo(() => {
    const render = (key: ApiKeyInfo) => {
      const ids = key.profileIds ?? [];
      if (key.revokeTime || key.state === "revoked") return t.apiKeyUnlinked;
      if (ids.length === 0) return t.allInstances(instanceCount);
      return t.selectedCount(ids.length);
    };
    return render;
  }, [t, instanceCount]);

  if (!client) return null;

  return (
    <TooltipProvider>
      <section className="w-full">
        <PageHeader
          title={t.apiKeys}
          sub={
            <Badge
              variant="secondary"
              className="h-5 rounded-sm bg-muted px-2 text-[10px] font-medium text-muted-foreground"
            >
              {t.apiKeyChip}
            </Badge>
          }
        >
          <Button
            className="h-8 gap-1 rounded-md px-4 text-[13px] font-medium"
            onClick={openCreate}
          >
            <Plus className="size-4" /> {t.createKey}
          </Button>
        </PageHeader>

        <Dialog
          open={showDialog}
          onOpenChange={(open) => {
            setShowDialog(open);
            if (!open) setDialogError("");
          }}
        >
          <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-lg">
            <DialogHeader>
              <DialogTitle>{editing ? t.apiKeyEditTitle : t.createKey}</DialogTitle>
            </DialogHeader>
            <div className="grid gap-3.5">
              <div className="grid gap-3 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <Label htmlFor="key-name">{t.keyName}</Label>
                  <Input
                    id="key-name"
                    placeholder={t.keyName}
                    value={name}
                    autoFocus
                    onChange={(e) => setName(e.target.value)}
                    onKeyDown={(e) => e.key === "Enter" && !busy && name.trim() && void submit()}
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="key-expires">{t.apiKeyExpires}</Label>
                  <Select
                    value={expiresInDays}
                    onValueChange={(value) => setExpiresInDays(value as ExpiryValue | "keep")}
                  >
                    <SelectTrigger id="key-expires" className="h-9 w-full">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {editing && (
                        <SelectItem value="keep">
                          {editing.expiresAt
                            ? `${t.apiKeyExpiresKeep} · ${formatDay(editing.expiresAt)}`
                            : t.apiKeyExpiresKeep}
                        </SelectItem>
                      )}
                      <SelectItem value="never">{t.expiresNever}</SelectItem>
                      {[30, 90, 180, 365].map((days) => (
                        <SelectItem key={days} value={String(days)}>
                          {t.expiresDays(days)}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              </div>
              <div className="space-y-1.5">
                <Label>{t.apiKeyPermission}</Label>
                <RadioGroup
                  aria-label={t.apiKeyPermission}
                  value={scope}
                  onValueChange={(value) => setScope(value as ApiKeyScope)}
                  className="grid gap-2 sm:grid-cols-3"
                >
                  {(
                    [
                      ["manage", t.apiKeyManage, t.apiKeyManageDesc],
                      ["write", t.scopeWrite, t.apiKeyScopeWriteDesc],
                      ["read", t.scopeRead, t.apiKeyScopeReadDesc],
                    ] as const
                  ).map(([value, label, description]) => (
                    <label
                      key={value}
                      className={cn(
                        "flex cursor-pointer items-start gap-2 rounded-lg border p-2.5 transition-colors",
                        scope === value
                          ? "border-primary bg-muted/40"
                          : "border-border hover:border-input",
                      )}
                    >
                      <RadioGroupItem value={value} className="mt-0.5" />
                      <span className="grid gap-0.5">
                        <span className="text-[12px] leading-[18px] font-medium">{label}</span>
                        <span className="text-[10px] leading-4 text-muted-foreground">
                          {description}
                        </span>
                      </span>
                    </label>
                  ))}
                </RadioGroup>
              </div>
              <div className="space-y-2">
                <Label>{t.apiKeyChooseInstances}</Label>
                {profiles.length === 0 ? (
                  <p className="text-[12px] text-muted-foreground">{t.apiKeyInstanceAll}</p>
                ) : (
                  <div className="grid max-h-36 gap-1 overflow-y-auto rounded-md border border-border p-2 sm:grid-cols-2">
                    {profiles.map((profile) => {
                      const checked = selectedProfiles.includes(profile.id);
                      return (
                        <label
                          key={profile.id}
                          className="flex cursor-pointer items-center gap-2 rounded-sm px-1.5 py-1 text-[12px] hover:bg-muted"
                        >
                          <Checkbox
                            checked={checked}
                            onCheckedChange={(value) =>
                              setSelectedProfiles((current) =>
                                value === true
                                  ? [...current, profile.id]
                                  : current.filter((id) => id !== profile.id),
                              )
                            }
                          />
                          <span className="truncate">{profile.displayName}</span>
                        </label>
                      );
                    })}
                  </div>
                )}
                {selectedProfiles.length > 0 && (
                  <Button
                    type="button"
                    variant="link"
                    size="xs"
                    className="h-auto px-0 text-[11px] text-muted-foreground"
                    onClick={() => setSelectedProfiles([])}
                  >
                    {t.apiKeyInstanceAll} ({instanceCount})
                  </Button>
                )}
              </div>
            </div>
            {dialogError && <p className="text-[12px] text-destructive">{dialogError}</p>}
            <DialogFooter>
              <Button variant="outline" onClick={() => setShowDialog(false)}>
                {t.cancel}
              </Button>
              <Button
                className="gap-1 px-4"
                disabled={busy || !name.trim()}
                onClick={() => void submit()}
              >
                {editing ? (
                  t.save
                ) : (
                  <>
                    <Plus className="size-4" /> {t.apiKeyGenerate}
                  </>
                )}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>

        {fresh && (
          <div className="mb-4 rounded-lg border border-success/40 bg-success-muted p-4 text-success-muted-foreground">
            <div className="mb-2 flex items-start justify-between gap-3">
              <p className="text-[12px] leading-[18px] font-medium">{t.keyOnce}</p>
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                aria-label={t.dismiss}
                className="text-success-muted-foreground hover:bg-success/10 hover:text-success-muted-foreground"
                onClick={() => setFresh("")}
              >
                <X />
              </Button>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <code className="min-w-0 flex-1 overflow-x-auto rounded-md border border-success/30 bg-card px-3 py-1.5 font-mono text-[12px] whitespace-nowrap text-foreground">
                {fresh}
              </code>
              <CopyButton t={t} value={fresh} />
            </div>
          </div>
        )}
        {error && (
          <div className="mb-4">
            <ErrorRetry message={error} retryLabel={t.retry} onRetry={load} />
          </div>
        )}

        {(!error || allKeys.length > 0) && (
          <div className="mb-4 grid gap-4 sm:grid-cols-3">
            <Card className="gap-0 py-0">
              <CardContent className="p-4">
                <p className="text-[11px] leading-4 text-muted-foreground">{t.activeKeys}</p>
                <div className="mt-1.5 flex items-end justify-between gap-2">
                  <p className="font-mono text-xl leading-tight font-semibold tabular-nums">
                    {activeCount}
                    <span className="text-[13px] font-normal text-muted-foreground">
                      {" "}
                      / {totalCount}
                    </span>
                  </p>
                  {expiringKeys.length > 0 && (
                    <p className="text-[11px] font-medium text-warning">
                      {t.expiringSoon(expiringDays)}
                    </p>
                  )}
                </div>
              </CardContent>
            </Card>
            <Card className="gap-0 py-0">
              <CardContent className="p-4">
                <p className="text-[11px] leading-4 text-muted-foreground">{t.apiKeyCalls24h}</p>
                <div className="mt-1.5 flex items-end justify-between gap-2">
                  <p className="font-mono text-xl leading-tight font-semibold tabular-nums">
                    {calls24h.toLocaleString(locale)}
                  </p>
                  <p className="text-[11px] font-medium text-success-muted-foreground">
                    {successRate === null
                      ? t.apiKeyNoCalls
                      : `${successRate.toFixed(1)}% ${t.apiKeySuccessRate}`}
                  </p>
                </div>
              </CardContent>
            </Card>
            <Card className="gap-0 py-0">
              <CardContent className="p-4">
                <p className="text-[11px] leading-4 text-muted-foreground">
                  {t.apiKeyRecentSource}
                </p>
                <div className="mt-1.5 flex items-end justify-between gap-2">
                  <p className="min-w-0 truncate text-[15px] leading-tight font-semibold">
                    {recentSource || "—"}
                  </p>
                  {recentAt && (
                    <p className="shrink-0 text-[11px] text-muted-foreground">
                      {formatRelative(locale, recentAt)}
                    </p>
                  )}
                </div>
              </CardContent>
            </Card>
          </div>
        )}

        {keys === null && !error ? (
          <ListSkeleton rows={3} />
        ) : error && allKeys.length === 0 ? null : (
          <Card className="gap-0 overflow-hidden py-0">
            <CardContent className="p-0">
              <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border px-4 py-3">
                <div className="flex items-center gap-2">
                  <h2 className="text-[15px] leading-[22px] font-semibold tracking-tight">
                    {t.apiKeys}
                  </h2>
                  <span className="rounded-sm bg-muted px-1.5 py-0.5 font-mono text-[11px] tabular-nums text-muted-foreground">
                    {allKeys.length}
                  </span>
                </div>
                <InputGroup className="h-8 w-full rounded-md border-border bg-sidebar sm:w-64">
                  <InputGroupAddon>
                    <Search />
                  </InputGroupAddon>
                  <InputGroupInput
                    type="search"
                    value={query}
                    onChange={(event) => setQuery(event.target.value)}
                    placeholder={t.apiKeySearch}
                    aria-label={t.apiKeySearch}
                    className="text-[12px]"
                  />
                </InputGroup>
              </div>
              <Table className="min-w-[960px] text-[13px]">
                <TableHeader>
                  <TableRow className="border-border bg-sidebar hover:bg-sidebar">
                    {[
                      t.apiKeyNameAndPrefix,
                      t.apiKeyPermission,
                      t.apiKeyInstanceScope,
                      t.lastUsed,
                      t.apiKeyStatus,
                    ].map((label) => (
                      <TableHead
                        key={label}
                        className="h-10 px-3 text-[11px] font-medium text-muted-foreground"
                      >
                        {label}
                      </TableHead>
                    ))}
                    <TableHead className="h-10 px-3 text-right text-[11px] font-medium text-muted-foreground">
                      {t.action}
                    </TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {!shownKeys.length && (
                    <TableRow>
                      <TableCell
                        colSpan={6}
                        className="py-10 text-center text-sm text-muted-foreground"
                      >
                        {allKeys.length ? t.apiKeyNoMatch : t.noKeys}
                      </TableCell>
                    </TableRow>
                  )}
                  {shownKeys.map((key) => {
                    const expired = isExpired(key);
                    const revoked = Boolean(key.revokeTime || key.state === "revoked");
                    const daysLeft = key.expiresAt
                      ? Math.ceil((new Date(key.expiresAt).getTime() - now) / 86_400_000)
                      : null;
                    const expiring =
                      !expired &&
                      daysLeft !== null &&
                      daysLeft <= 7 &&
                      new Date(key.expiresAt!).getTime() > now;
                    const keyScope = scopeBadge(key.scope);
                    const ids = key.profileIds ?? [];
                    return (
                      <TableRow key={key.name} className="border-border">
                        <TableCell className="px-3 py-2.5">
                          <span className="block text-[13px] leading-[18px] font-medium">
                            {key.displayName}
                          </span>
                          <span className="mt-0.5 block font-mono text-[11px] leading-4 text-muted-foreground">
                            {key.prefix}••••
                          </span>
                        </TableCell>
                        <TableCell className="px-3 py-2.5">
                          <Badge
                            variant="secondary"
                            className={cn(
                              "h-5 rounded-md px-2 text-[10px] font-medium",
                              keyScope === "manage"
                                ? "bg-brand-muted text-brand-muted-foreground"
                                : keyScope === "read"
                                  ? "bg-muted text-muted-foreground"
                                  : "bg-info-muted text-info-muted-foreground",
                            )}
                          >
                            {keyScope === "manage"
                              ? t.apiKeyManage
                              : keyScope === "read"
                                ? t.apiKeyRead
                                : t.apiKeyWrite}
                          </Badge>
                        </TableCell>
                        <TableCell className="px-3 py-2.5 text-[12px]">
                          {ids.length > 0 && !revoked ? (
                            <span className="flex max-w-64 flex-wrap items-center gap-1">
                              {ids.slice(0, 2).map((id) => (
                                <Badge
                                  key={id}
                                  variant="secondary"
                                  className="max-w-36 rounded-sm bg-muted px-1.5 text-[10px] font-normal"
                                >
                                  <span className="truncate">{profileName(id) ?? "—"}</span>
                                </Badge>
                              ))}
                              {ids.length > 2 && (
                                <Tooltip>
                                  <TooltipTrigger asChild>
                                    <Badge
                                      variant="secondary"
                                      className="rounded-sm bg-muted px-1.5 font-mono text-[10px] font-normal text-muted-foreground"
                                    >
                                      +{ids.length - 2}
                                    </Badge>
                                  </TooltipTrigger>
                                  <TooltipContent>
                                    {ids
                                      .slice(2)
                                      .map((id) => profileName(id) ?? "—")
                                      .join(", ")}
                                  </TooltipContent>
                                </Tooltip>
                              )}
                            </span>
                          ) : (
                            <span className="text-muted-foreground">
                              {revoked ? t.apiKeyUnlinked : scopeSummary(key)}
                            </span>
                          )}
                        </TableCell>
                        <TableCell className="px-3 py-2.5 text-[12px] text-muted-foreground">
                          {key.lastUsedAt ? formatRelative(locale, key.lastUsedAt) : t.neverUsed}
                        </TableCell>
                        <TableCell className="px-3 py-2.5">
                          {revoked ? (
                            <Badge
                              variant="secondary"
                              className="h-5 rounded-full bg-muted px-2 text-[10px] font-medium text-muted-foreground"
                            >
                              {t.revoked}
                            </Badge>
                          ) : expired ? (
                            <Badge
                              variant="secondary"
                              className="h-5 rounded-full bg-muted px-2 text-[10px] font-medium text-muted-foreground"
                            >
                              {t.expired}
                            </Badge>
                          ) : expiring && daysLeft !== null ? (
                            <Badge
                              variant="secondary"
                              className="h-5 rounded-full bg-warning-muted px-2 text-[10px] font-medium text-warning-muted-foreground"
                            >
                              {t.expiringSoon(Math.max(0, daysLeft))}
                            </Badge>
                          ) : (
                            <Badge
                              variant="secondary"
                              className="h-5 rounded-full bg-success-muted px-2 text-[10px] font-medium text-success-muted-foreground"
                            >
                              {t.keyValid}
                            </Badge>
                          )}
                        </TableCell>
                        <TableCell className="px-3 py-2.5 text-right">
                          {revoked ? (
                            <Button
                              size="sm"
                              variant="outline"
                              className="h-7 rounded-md border-border bg-card px-2.5 text-[11px] font-medium text-destructive hover:bg-destructive-muted/40 hover:text-destructive"
                              disabled={busy}
                              onClick={() => void purgeKey(key.name)}
                            >
                              {t.apiKeyDelete}
                            </Button>
                          ) : (
                            <span className="inline-flex items-center gap-1.5">
                              <Button
                                size="sm"
                                variant="outline"
                                className="h-7 rounded-md border-border bg-card px-2.5 text-[11px] font-medium"
                                disabled={busy}
                                onClick={() => openEdit(key)}
                              >
                                {t.apiKeyEdit}
                              </Button>
                              <AlertDialog>
                                <AlertDialogTrigger asChild>
                                  <Button
                                    size="sm"
                                    variant="outline"
                                    className="h-7 rounded-md border-border bg-card px-2.5 text-[11px] font-medium text-destructive hover:bg-destructive-muted/40 hover:text-destructive"
                                    disabled={busy}
                                  >
                                    {t.revoke}
                                  </Button>
                                </AlertDialogTrigger>
                                <AlertDialogContent>
                                  <AlertDialogHeader>
                                    <AlertDialogTitle>{t.revoke}</AlertDialogTitle>
                                    <AlertDialogDescription>
                                      {key.displayName} · {key.prefix}…
                                    </AlertDialogDescription>
                                  </AlertDialogHeader>
                                  <AlertDialogFooter>
                                    <AlertDialogCancel>{t.cancel}</AlertDialogCancel>
                                    <AlertDialogAction
                                      variant="destructive"
                                      onClick={() => void revokeKey(key.name)}
                                    >
                                      {t.revoke}
                                    </AlertDialogAction>
                                  </AlertDialogFooter>
                                </AlertDialogContent>
                              </AlertDialog>
                            </span>
                          )}
                        </TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            </CardContent>
          </Card>
        )}

        <Card className="mt-4 gap-0 py-0">
          <CardContent className="p-4">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-[15px] leading-[22px] font-semibold tracking-tight">
                {t.apiKeyQuickStart}
              </h2>
              <Badge
                variant="secondary"
                className="h-5 rounded-sm bg-muted px-2 text-[10px] font-medium text-muted-foreground"
              >
                {t.apiKeyQuickStartChip}
              </Badge>
            </div>
            <p className="mt-1 text-[11px] leading-4 text-muted-foreground">
              {t.apiKeyQuickStartHint}
            </p>
            <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
              <div
                role="group"
                aria-label={t.apiKeyQuickStart}
                className="inline-flex flex-wrap items-center gap-0.5 rounded-md border border-border bg-muted p-0.5"
              >
                {PROTOCOLS.map((value) => (
                  <Button
                    key={value}
                    type="button"
                    variant="ghost"
                    aria-pressed={snippetTab === value}
                    className={cn(
                      "h-6 rounded-sm px-2.5 text-[11px] font-medium",
                      snippetTab === value
                        ? "bg-popover text-foreground shadow-sm hover:bg-popover"
                        : "text-muted-foreground",
                    )}
                    onClick={() => setSnippetTab(value)}
                  >
                    {snippetLabels[value]}
                  </Button>
                ))}
              </div>
              <CopyButton t={t} value={snippets[snippetTab]} />
            </div>
            <code className="mt-3 block overflow-x-auto rounded-md border border-border bg-sidebar p-4 font-mono text-[11px] leading-relaxed whitespace-pre text-foreground">
              {snippets[snippetTab]}
            </code>
          </CardContent>
        </Card>
      </section>
    </TooltipProvider>
  );
}
