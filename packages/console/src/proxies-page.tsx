/**
 * Shared proxies page (@veltab/console): the proxy library —
 * create/edit/delete, real connectivity + latency tests, and
 * browser bindings — over the adapter's optional proxy methods
 * (capability: proxies). The wire shape is the same one the hosted
 * edition serves, so this page runs unchanged against both.
 * Credentials are never rendered: rows show hasAuth only, and the
 * edit form leaves username/password blank to keep stored values.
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
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@veltab/ui/components/ui/select";
import { Skeleton } from "@veltab/ui/components/ui/skeleton";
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
import { Activity, Copy, Loader2, Pencil, Plus, RefreshCw, Search, Trash2 } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import type { BrowserAdapter, ProxyInfo, ProxyProtocol } from "./adapter";
import { apiErrorText } from "./api-error";
import { ErrorRetry } from "./browser-shared";
import { messages, type Locale } from "./i18n/index";
import { PageHeader } from "./page-header";
import { defaultProxyPort, parseProxyUriParts } from "./proxy-uri";
import type { ToastFn } from "./toast";

const PROTOCOLS: ProxyProtocol[] = ["http", "https", "socks4", "socks5", "socks5h"];

type StatusFilter = "all" | "ok" | "failed";

interface ProxyForm {
  displayName: string;
  /** Paste-a-link field; parsed into the fields below, never submitted. */
  uri: string;
  protocol: ProxyProtocol;
  host: string;
  port: string;
  username: string;
  password: string;
  note: string;
}

interface ProxyFormErrors {
  name?: string;
  host?: string;
  port?: string;
}

const EMPTY_FORM: ProxyForm = {
  displayName: "",
  uri: "",
  protocol: "socks5",
  host: "",
  port: "1080",
  username: "",
  password: "",
  note: "",
};

export function ProxiesPage({
  adapter,
  locale,
  toast,
  canOperate = true,
  onBindingsChange,
  onCreateWithProxy,
}: {
  adapter: BrowserAdapter;
  locale: Locale;
  toast?: ToastFn;
  canOperate?: boolean;
  /** Called after bind/unbind/delete so hosts can refresh their browser list. */
  onBindingsChange?: () => void;
  /** Opens the create-browser flow with this proxy preselected. */
  onCreateWithProxy?: (proxy: ProxyInfo) => void;
}) {
  const t = messages(locale);
  const [proxies, setProxies] = useState<ProxyInfo[] | null>(null);
  const [error, setError] = useState("");
  const [query, setQuery] = useState("");
  const [protocol, setProtocol] = useState<string>("all");
  const [statusFilter, setStatusFilter] = useState<StatusFilter>("all");
  const [busy, setBusy] = useState(false);
  const [testingIds, setTestingIds] = useState<Record<string, true>>({});
  const [batchBusy, setBatchBusy] = useState(false);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [editing, setEditing] = useState<ProxyInfo | null>(null);
  const [clearAuth, setClearAuth] = useState(false);
  const [form, setForm] = useState<ProxyForm>(EMPTY_FORM);
  const [formErrors, setFormErrors] = useState<ProxyFormErrors>({});
  const [uriInvalid, setUriInvalid] = useState(false);
  const tRef = useRef(t);
  useEffect(() => {
    tRef.current = t;
  }, [t]);

  const load = useCallback(async () => {
    if (!adapter.listProxies) return;
    try {
      const rows = await adapter.listProxies();
      setProxies(rows);
      setError("");
    } catch (e) {
      setProxies((current) => current ?? []);
      setError(apiErrorText(e, tRef.current, tRef.current.proxyLibLoadFailed));
    }
  }, [adapter]);

  useEffect(() => {
    void load();
  }, [load]);

  const all = proxies ?? [];
  const counts = {
    all: all.length,
    ok: all.filter((item) => item.status === "ok").length,
    failed: all.filter((item) => item.status === "failed").length,
  };
  const needle = query.trim().toLowerCase();
  const shown = all.filter((item) => {
    if (protocol !== "all" && item.protocol !== protocol) return false;
    if (statusFilter === "ok" && item.status !== "ok") return false;
    if (statusFilter === "failed" && item.status !== "failed") return false;
    if (!needle) return true;
    return [
      item.displayName,
      item.address,
      item.host,
      item.region ?? "",
      item.exitIp ?? "",
      item.exitCountry ?? "",
      item.exitCity ?? "",
      item.exitTimezone ?? "",
      item.note,
      item.protocol,
      ...item.profiles.map((profile) => profile.displayName),
    ].some((value) => value.toLowerCase().includes(needle));
  });

  const openCreate = () => {
    setEditing(null);
    setForm(EMPTY_FORM);
    setClearAuth(false);
    setFormErrors({});
    setUriInvalid(false);
    setDialogOpen(true);
  };

  const openEdit = (item: ProxyInfo) => {
    setEditing(item);
    setClearAuth(false);
    setFormErrors({});
    setUriInvalid(false);
    setForm({
      displayName: item.displayName,
      uri: "",
      protocol: item.protocol,
      host: item.host,
      port: String(item.port),
      username: "",
      password: "",
      note: item.note,
    });
    setDialogOpen(true);
  };

  /** Paste-a-link: a full proxy URI fills every connection field. */
  const onUriChange = (value: string) => {
    const parts = value.trim() ? parseProxyUriParts(value) : null;
    setUriInvalid(value.includes("://") && !parts);
    if (parts) {
      setClearAuth(false);
      setFormErrors((current) => ({ ...current, host: undefined, port: undefined }));
    }
    setForm((current) =>
      parts
        ? {
            ...current,
            uri: value,
            protocol: parts.protocol,
            host: parts.host,
            port: String(parts.port ?? defaultProxyPort(parts.protocol)),
            username: parts.username,
            password: parts.password,
          }
        : { ...current, uri: value },
    );
  };

  const copyAddress = async (item: ProxyInfo) => {
    try {
      await navigator.clipboard.writeText(item.address);
      toast?.(t.copied, "success");
    } catch (e) {
      toast?.(apiErrorText(e, t, t.error), "error");
    }
  };

  const testOne = async (item: ProxyInfo) => {
    if (!adapter.testProxy) return;
    setTestingIds((current) => ({ ...current, [item.id]: true }));
    try {
      const updated = await adapter.testProxy(item.id);
      setProxies((current) =>
        (current ?? []).map((row) => (row.id === updated.id ? updated : row)),
      );
      if (updated.status === "ok") {
        toast?.(
          `${t.proxyLibTestOk}${updated.latencyMs != null ? ` · ${updated.latencyMs} ms` : ""}`,
          "success",
        );
      } else {
        toast?.(t.proxyLibTestFailed, "error");
      }
    } catch (e) {
      toast?.(apiErrorText(e, t, t.error), "error");
    } finally {
      setTestingIds((current) => {
        const next = { ...current };
        delete next[item.id];
        return next;
      });
    }
  };

  const testAll = async () => {
    if (!adapter.batchTestProxies || batchBusy || all.length === 0) return;
    setBatchBusy(true);
    try {
      const merged: ProxyInfo[] = [];
      for (let offset = 0; offset < all.length; offset += 50) {
        const ids = all.slice(offset, offset + 50).map((item) => item.id);
        // eslint-disable-next-line no-await-in-loop
        const results = await adapter.batchTestProxies(ids);
        merged.push(...results);
      }
      setProxies(merged);
      toast?.(t.proxyLibBatchDone(merged.length), "success");
    } catch (e) {
      toast?.(apiErrorText(e, t, t.error), "error");
      await load();
    } finally {
      setBatchBusy(false);
    }
  };

  const submit = async () => {
    if (!adapter.createProxy || !adapter.updateProxy) return;
    const port = Number(form.port);
    const nextErrors: ProxyFormErrors = {};
    if (!form.displayName.trim()) nextErrors.name = t.proxyLibNameRequired;
    if (!form.host.trim()) nextErrors.host = t.proxyLibHostRequired;
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      nextErrors.port = t.proxyLibPortInvalid;
    }
    setFormErrors(nextErrors);
    if (Object.keys(nextErrors).length > 0) return;
    setBusy(true);
    let serverMutated = false;
    try {
      if (editing) {
        await adapter.updateProxy(editing.id, {
          displayName: form.displayName.trim(),
          protocol: form.protocol,
          host: form.host.trim(),
          port,
          ...(clearAuth
            ? { username: "", password: "" }
            : {
                ...(form.username ? { username: form.username } : {}),
                ...(form.password ? { password: form.password } : {}),
              }),
          note: form.note,
        });
        serverMutated = true;
      } else {
        await adapter.createProxy({
          displayName: form.displayName.trim(),
          protocol: form.protocol,
          host: form.host.trim(),
          port,
          ...(form.username ? { username: form.username } : {}),
          ...(form.password ? { password: form.password } : {}),
          note: form.note,
        });
        serverMutated = true;
      }
      setDialogOpen(false);
      toast?.(t.saved, "success");
      await load();
    } catch (e) {
      toast?.(apiErrorText(e, t, t.error), "error");
      if (serverMutated) {
        setDialogOpen(false);
        await load();
      }
    } finally {
      setBusy(false);
    }
  };

  const remove = async (item: ProxyInfo) => {
    if (!adapter.deleteProxy) return;
    setBusy(true);
    try {
      await adapter.deleteProxy(item.id);
      await load();
      onBindingsChange?.();
    } catch (e) {
      toast?.(apiErrorText(e, t, t.error), "error");
    } finally {
      setBusy(false);
    }
  };

  const statusTabs: readonly (readonly [StatusFilter, string, number])[] = [
    ["all", t.all, counts.all],
    ["ok", t.proxyLibStatusOk, counts.ok],
    ["failed", t.proxyLibStatusFailed, counts.failed],
  ];

  return (
    <TooltipProvider>
      <section className="w-full">
        <PageHeader
          title={<span className="flex items-center gap-2">{t.proxies}</span>}
          sub={
            <div
              role="group"
              aria-label={t.statusInfo}
              className="inline-flex h-8 items-center gap-0.5 rounded-md border border-border bg-muted p-0.5"
            >
              {statusTabs.map(([value, label, count]) => (
                <Button
                  key={value}
                  type="button"
                  variant="ghost"
                  aria-pressed={statusFilter === value}
                  className={cn(
                    "h-6 rounded-sm px-2.5 text-[11px] font-medium",
                    statusFilter === value
                      ? "bg-popover text-foreground shadow-sm hover:bg-popover"
                      : "text-muted-foreground",
                  )}
                  onClick={() => setStatusFilter(value)}
                >
                  {label} {count}
                </Button>
              ))}
            </div>
          }
        >
          {canOperate && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-8 gap-1 rounded-md border-border bg-card px-3 text-[12px] font-medium"
              disabled={batchBusy || all.length === 0}
              onClick={() => void testAll()}
            >
              {batchBusy ? (
                <Loader2 className="size-3.5 animate-spin" />
              ) : (
                <Activity className="size-3.5" />
              )}
              {batchBusy ? t.proxyLibTesting : t.proxyLibBatchTest}
            </Button>
          )}
          {canOperate && (
            <Button
              type="button"
              size="sm"
              className="h-8 gap-1 rounded-md px-3 text-[12px] font-medium"
              onClick={openCreate}
            >
              <Plus className="size-3.5" /> {t.proxyLibAdd}
            </Button>
          )}
        </PageHeader>

        <div className="mb-4 flex flex-wrap items-center gap-2">
          <InputGroup className="h-8 w-full rounded-md border-border bg-sidebar sm:w-64">
            <InputGroupAddon>
              <Search />
            </InputGroupAddon>
            <InputGroupInput
              type="search"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder={t.proxyLibSearch}
              aria-label={t.proxyLibSearch}
              className="text-[12px]"
            />
          </InputGroup>
          <Select value={protocol} onValueChange={setProtocol}>
            <SelectTrigger
              aria-label={t.protocol}
              className="h-8 w-36 rounded-md border-border bg-sidebar px-2.5 text-[12px]"
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">{t.proxyLibAllProtocols}</SelectItem>
              {PROTOCOLS.map((value) => (
                <SelectItem key={value} value={value}>
                  {value.toUpperCase()}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>

        {error && (
          <div className="mb-4">
            <ErrorRetry message={error} retryLabel={t.retry} onRetry={() => void load()} />
          </div>
        )}

        {proxies === null && !error ? (
          <div className="space-y-2" aria-hidden>
            {Array.from({ length: 4 }, (_, i) => (
              <Skeleton key={i} className="h-14 w-full rounded-lg" />
            ))}
          </div>
        ) : all.length === 0 && !error ? (
          <div className="rounded-lg border border-dashed border-border bg-card py-16 text-center">
            <p className="text-sm text-muted-foreground">{t.proxyLibEmpty}</p>
            <p className="mt-1 text-[11px] text-muted-foreground">{t.proxyLibEmptyHint}</p>
          </div>
        ) : all.length === 0 ? null : (
          <Card className="gap-0 overflow-hidden py-0">
            <CardContent className="p-0">
              <Table className="min-w-[920px] text-[13px]">
                <TableHeader>
                  <TableRow className="border-border bg-sidebar hover:bg-sidebar">
                    {[
                      t.name,
                      t.protocol,
                      t.proxyLibAddress,
                      t.proxyLibRegion,
                      t.proxyLibLatency,
                      t.proxyLibBoundBrowsers,
                      t.statusInfo,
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
                  {!shown.length && (
                    <TableRow>
                      <TableCell
                        colSpan={8}
                        className="py-10 text-center text-sm text-muted-foreground"
                      >
                        {t.proxyLibNoMatch}
                      </TableCell>
                    </TableRow>
                  )}
                  {shown.map((item) => {
                    const isTesting = Boolean(testingIds[item.id]);
                    const visibleProfiles = item.profiles.slice(0, 2);
                    const extra = item.profiles.slice(2);
                    return (
                      <TableRow key={item.id} className="border-border">
                        <TableCell className="px-3 py-2.5">
                          <span className="block text-[13px] leading-[18px] font-medium">
                            {item.displayName}
                          </span>
                          <span className="mt-0.5 block max-w-52 truncate text-[11px] leading-4 text-muted-foreground">
                            {item.note || "—"}
                          </span>
                        </TableCell>
                        <TableCell className="px-3 py-2.5">
                          <Badge
                            variant="secondary"
                            className="h-5 rounded-sm bg-muted px-2 font-mono text-[10px] font-medium text-foreground uppercase"
                          >
                            {item.protocol}
                          </Badge>
                        </TableCell>
                        <TableCell className="px-3 py-2.5">
                          <span className="flex items-center gap-1.5">
                            <span className="font-mono text-[12px]">{item.address}</span>
                            <Button
                              type="button"
                              variant="ghost"
                              size="icon-xs"
                              aria-label={t.copy}
                              title={t.copy}
                              className="text-muted-foreground"
                              onClick={() => void copyAddress(item)}
                            >
                              <Copy className="size-3" />
                            </Button>
                          </span>
                          {item.hasAuth && (
                            <span className="mt-0.5 block text-[10px] text-muted-foreground">
                              {t.proxyLibUsername} · ••••••
                            </span>
                          )}
                        </TableCell>
                        <TableCell className="px-3 py-2.5 text-[12px] text-muted-foreground">
                          {[item.exitCountry, item.exitCity].filter(Boolean).join(" · ") ||
                            item.region ||
                            "—"}
                          {item.exitIp && (
                            <span className="mt-0.5 block font-mono text-[11px] tabular-nums">
                              {item.exitIp}
                              {item.exitTimezone ? ` · ${item.exitTimezone}` : ""}
                            </span>
                          )}
                        </TableCell>
                        <TableCell className="px-3 py-2.5 font-mono text-[12px] tabular-nums">
                          {item.status === "ok" && item.latencyMs != null ? (
                            <span className="text-success-muted-foreground">
                              {item.latencyMs} ms
                            </span>
                          ) : item.status === "failed" ? (
                            <span className="text-destructive">{t.proxyLibStatusFailed}</span>
                          ) : (
                            <span className="text-muted-foreground">—</span>
                          )}
                        </TableCell>
                        <TableCell className="px-3 py-2.5">
                          {item.profiles.length === 0 ? (
                            <span className="text-[11px] text-muted-foreground">
                              {t.proxyLibUnbound}
                            </span>
                          ) : (
                            <span className="flex max-w-64 flex-wrap items-center gap-1">
                              {visibleProfiles.map((profile) => (
                                <Badge
                                  key={profile.id}
                                  variant="secondary"
                                  className="max-w-32 rounded-sm bg-muted px-1.5 font-mono text-[10px] font-normal"
                                >
                                  <span className="truncate">{profile.displayName}</span>
                                </Badge>
                              ))}
                              {extra.length > 0 && (
                                <Tooltip>
                                  <TooltipTrigger asChild>
                                    <Badge
                                      variant="secondary"
                                      className="rounded-sm bg-muted px-1.5 font-mono text-[10px] font-normal text-muted-foreground"
                                    >
                                      +{extra.length}
                                    </Badge>
                                  </TooltipTrigger>
                                  <TooltipContent>
                                    {extra.map((profile) => profile.displayName).join(", ")}
                                  </TooltipContent>
                                </Tooltip>
                              )}
                            </span>
                          )}
                        </TableCell>
                        <TableCell className="px-3 py-2.5">
                          <Badge
                            variant="secondary"
                            className={cn(
                              "h-5 gap-1.5 rounded-full px-2 text-[10px] font-medium",
                              item.status === "ok"
                                ? "bg-success-muted text-success-muted-foreground"
                                : item.status === "failed"
                                  ? "bg-destructive-muted text-destructive-muted-foreground"
                                  : "bg-muted text-muted-foreground",
                            )}
                          >
                            <span
                              aria-hidden
                              className={cn(
                                "size-1.5 rounded-full",
                                item.status === "ok"
                                  ? "bg-success"
                                  : item.status === "failed"
                                    ? "bg-destructive"
                                    : "bg-muted-foreground",
                              )}
                            />
                            {item.status === "ok"
                              ? t.proxyLibStatusOk
                              : item.status === "failed"
                                ? t.proxyLibStatusFailed
                                : t.proxyLibStatusUnknown}
                          </Badge>
                        </TableCell>
                        <TableCell className="px-3 py-2.5 text-right">
                          {canOperate && (
                            <span className="inline-flex items-center gap-1">
                              {onCreateWithProxy && (
                                <Tooltip>
                                  <TooltipTrigger asChild>
                                    <Button
                                      type="button"
                                      variant="outline"
                                      size="icon-sm"
                                      aria-label={t.proxyLibCreateBrowser}
                                      className="size-7 rounded-md border-border bg-card"
                                      onClick={() => onCreateWithProxy(item)}
                                    >
                                      <Plus className="size-3.5" />
                                    </Button>
                                  </TooltipTrigger>
                                  <TooltipContent>{t.proxyLibCreateBrowser}</TooltipContent>
                                </Tooltip>
                              )}
                              <Tooltip>
                                <TooltipTrigger asChild>
                                  <Button
                                    type="button"
                                    variant="outline"
                                    size="icon-sm"
                                    aria-label={t.proxyLibTest}
                                    disabled={isTesting || batchBusy}
                                    className="size-7 rounded-md border-border bg-card"
                                    onClick={() => void testOne(item)}
                                  >
                                    {isTesting ? (
                                      <Loader2 className="size-3.5 animate-spin" />
                                    ) : item.status === "failed" ? (
                                      <RefreshCw className="size-3.5" />
                                    ) : (
                                      <Activity className="size-3.5" />
                                    )}
                                  </Button>
                                </TooltipTrigger>
                                <TooltipContent>{t.proxyLibTest}</TooltipContent>
                              </Tooltip>
                              <Tooltip>
                                <TooltipTrigger asChild>
                                  <Button
                                    type="button"
                                    variant="outline"
                                    size="icon-sm"
                                    aria-label={t.proxyLibEdit}
                                    className="size-7 rounded-md border-border bg-card"
                                    onClick={() => openEdit(item)}
                                  >
                                    <Pencil className="size-3.5" />
                                  </Button>
                                </TooltipTrigger>
                                <TooltipContent>{t.proxyLibEdit}</TooltipContent>
                              </Tooltip>
                              <AlertDialog>
                                <AlertDialogTrigger asChild>
                                  <Button
                                    type="button"
                                    variant="outline"
                                    size="icon-sm"
                                    aria-label={t.proxyLibDelete}
                                    className="size-7 rounded-md border-border bg-card text-destructive hover:bg-destructive-muted/40 hover:text-destructive"
                                  >
                                    <Trash2 className="size-3.5" />
                                  </Button>
                                </AlertDialogTrigger>
                                <AlertDialogContent>
                                  <AlertDialogHeader>
                                    <AlertDialogTitle>{t.proxyLibDelete}</AlertDialogTitle>
                                    <AlertDialogDescription>
                                      {item.displayName} · {item.address}. {t.proxyLibDeleteBody}
                                    </AlertDialogDescription>
                                  </AlertDialogHeader>
                                  <AlertDialogFooter>
                                    <AlertDialogCancel>{t.cancel}</AlertDialogCancel>
                                    <AlertDialogAction
                                      variant="destructive"
                                      onClick={() => void remove(item)}
                                    >
                                      {t.proxyLibDelete}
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

        <Dialog open={dialogOpen} onOpenChange={setDialogOpen}>
          <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-lg">
            <DialogHeader>
              <DialogTitle>{editing ? t.proxyLibEdit : t.proxyLibAdd}</DialogTitle>
            </DialogHeader>
            <div className="grid gap-3.5">
              <div className="grid gap-3 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <Label htmlFor="proxy-name">{t.name}</Label>
                  <Input
                    id="proxy-name"
                    value={form.displayName}
                    placeholder={t.proxyLibNamePlaceholder}
                    autoFocus
                    aria-invalid={!!formErrors.name}
                    onChange={(e) => {
                      setFormErrors((current) => ({ ...current, name: undefined }));
                      setForm((current) => ({
                        ...current,
                        displayName: e.target.value,
                      }));
                    }}
                  />
                  {formErrors.name && (
                    <p className="text-[11px] text-destructive">{formErrors.name}</p>
                  )}
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="proxy-protocol">{t.protocol}</Label>
                  <Select
                    value={form.protocol}
                    onValueChange={(value) =>
                      setForm((current) => ({
                        ...current,
                        protocol: value as ProxyProtocol,
                      }))
                    }
                  >
                    <SelectTrigger id="proxy-protocol" className="h-9 w-full">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {PROTOCOLS.map((value) => (
                        <SelectItem key={value} value={value}>
                          {value.toUpperCase()}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="proxy-uri">{t.proxyLibUri}</Label>
                <Input
                  id="proxy-uri"
                  value={form.uri}
                  placeholder={t.proxyLibUriPlaceholder}
                  autoComplete="off"
                  spellCheck={false}
                  aria-invalid={uriInvalid}
                  onChange={(e) => onUriChange(e.target.value)}
                />
                {uriInvalid && (
                  <p className="text-[11px] text-destructive">{t.proxyLibUriInvalid}</p>
                )}
              </div>
              <div className="grid gap-3 sm:grid-cols-[1fr_110px]">
                <div className="space-y-1.5">
                  <Label htmlFor="proxy-host">{t.proxyLibHost}</Label>
                  <Input
                    id="proxy-host"
                    value={form.host}
                    placeholder={t.proxyLibHostPlaceholder}
                    aria-invalid={!!formErrors.host}
                    onChange={(e) => {
                      setFormErrors((current) => ({ ...current, host: undefined }));
                      setForm((current) => ({
                        ...current,
                        host: e.target.value,
                      }));
                    }}
                  />
                  {formErrors.host && (
                    <p className="text-[11px] text-destructive">{formErrors.host}</p>
                  )}
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="proxy-port">{t.proxyLibPort}</Label>
                  <Input
                    id="proxy-port"
                    inputMode="numeric"
                    value={form.port}
                    aria-invalid={!!formErrors.port}
                    onChange={(e) => {
                      setFormErrors((current) => ({ ...current, port: undefined }));
                      setForm((current) => ({
                        ...current,
                        port: e.target.value,
                      }));
                    }}
                  />
                  {formErrors.port && (
                    <p className="text-[11px] text-destructive">{formErrors.port}</p>
                  )}
                </div>
              </div>
              <div className="grid gap-3 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <Label htmlFor="proxy-username">{t.proxyLibUsername}</Label>
                  <Input
                    id="proxy-username"
                    autoComplete="off"
                    value={form.username}
                    disabled={clearAuth}
                    placeholder={editing ? t.proxyLibPasswordKeep : t.proxyLibUsernameOptional}
                    onChange={(e) =>
                      setForm((current) => ({
                        ...current,
                        username: e.target.value,
                      }))
                    }
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="proxy-password">{t.password}</Label>
                  <Input
                    id="proxy-password"
                    type="password"
                    autoComplete="new-password"
                    value={form.password}
                    disabled={clearAuth}
                    placeholder={editing ? t.proxyLibPasswordKeep : t.proxyLibPasswordOptional}
                    onChange={(e) =>
                      setForm((current) => ({
                        ...current,
                        password: e.target.value,
                      }))
                    }
                  />
                </div>
              </div>
              {editing?.hasAuth && (
                <div className="flex items-start gap-2 rounded-md border border-border p-2.5">
                  <Checkbox
                    id="proxy-clear-auth"
                    checked={clearAuth}
                    onCheckedChange={(value) => setClearAuth(value === true)}
                  />
                  <div className="grid gap-0.5">
                    <Label htmlFor="proxy-clear-auth">{t.proxyLibClearAuth}</Label>
                    <p className="text-[11px] text-muted-foreground">{t.proxyLibClearAuthHint}</p>
                  </div>
                </div>
              )}
              <div className="space-y-1.5">
                <Label htmlFor="proxy-note">{t.proxyLibNote}</Label>
                <Input
                  id="proxy-note"
                  value={form.note}
                  placeholder={t.proxyLibNotePlaceholder}
                  onChange={(e) =>
                    setForm((current) => ({
                      ...current,
                      note: e.target.value,
                    }))
                  }
                />
              </div>
            </div>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setDialogOpen(false)}>
                {t.cancel}
              </Button>
              <Button type="button" disabled={busy} onClick={() => void submit()}>
                {t.save}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      </section>
    </TooltipProvider>
  );
}
