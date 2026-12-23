"use client";

/**
 * Secure store page (@veltab/console), shared by both editions:
 * categories, multi-browser authorization, encrypted TOTP 2FA
 * generation, agent auto-fill permission, and audited password
 * reveal. Hosts gate visibility on capabilities.vault; every
 * call goes through the BrowserAdapter vault methods.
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
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@veltab/ui/components/ui/table";
import { Textarea } from "@veltab/ui/components/ui/textarea";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@veltab/ui/components/ui/tooltip";
import { cn } from "@veltab/ui/lib/utils";
import {
  Check,
  Copy,
  Eye,
  EyeOff,
  Globe,
  Lock,
  Pencil,
  Plus,
  Search,
  ShieldCheck,
  Trash2,
} from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import type {
  BrowserAdapter,
  BrowserProfile,
  VaultAgentPermission,
  VaultCategory,
  VaultEntry,
} from "./adapter";
import { apiErrorText } from "./api-error";
import { ErrorRetry, ListSkeleton } from "./browser-shared";
import { messages, type Locale } from "./i18n/index";
import { PageHeader } from "./page-header";
import type { ToastFn } from "./toast";

const REVEAL_HIDE_MS = 20_000;
type CategoryFilter = "all" | VaultCategory;

interface EntryForm {
  displayName: string;
  site: string;
  username: string;
  password: string;
  category: VaultCategory;
  agentPermission: VaultAgentPermission;
  note: string;
  profileIds: string[];
  totpSecret: string;
}

const EMPTY_FORM: EntryForm = {
  displayName: "",
  site: "",
  username: "",
  password: "",
  category: "general",
  agentPermission: "auto",
  note: "",
  profileIds: [],
  totpSecret: "",
};

export function VaultPage({
  adapter,
  locale,
  toast,
}: {
  adapter: BrowserAdapter;
  locale: Locale;
  toast?: ToastFn;
}) {
  const t = messages(locale);
  const [entries, setEntries] = useState<VaultEntry[] | null>(null);
  const [statsEntries, setStatsEntries] = useState<VaultEntry[] | null>(null);
  const [profiles, setProfiles] = useState<BrowserProfile[]>([]);
  const [query, setQuery] = useState("");
  const [categoryFilter, setCategoryFilter] = useState<CategoryFilter>("all");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState<VaultEntry | null>(null);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [form, setForm] = useState<EntryForm>(EMPTY_FORM);
  const [clearTotp, setClearTotp] = useState(false);
  const [revealed, setRevealed] = useState<Record<string, string>>({});
  const [totpCodes, setTotpCodes] = useState<
    Record<string, { code: string; remainingSeconds: number }>
  >({});
  const [totpFailed, setTotpFailed] = useState<Record<string, true>>({});
  const [copiedField, setCopiedField] = useState<string | null>(null);
  const hideTimers = useRef<Record<string, ReturnType<typeof setTimeout>>>({});
  const loadSeqRef = useRef(0);
  const editSeqRef = useRef(0);

  const tRef = useRef(t);
  useEffect(() => {
    tRef.current = t;
  }, [t]);

  const fail = useCallback(
    (e: unknown) => apiErrorText(e, tRef.current, tRef.current.loadFailed),
    [],
  );

  const load = useCallback(
    async (q: string) => {
      const seq = ++loadSeqRef.current;
      try {
        const result = (await adapter.listAllVaultEntries?.(q ? { q } : undefined)) ?? [];
        if (seq !== loadSeqRef.current) return;
        setEntries(result);
        if (!q) setStatsEntries(result);
        setError("");
      } catch (e) {
        if (seq !== loadSeqRef.current) return;
        setEntries([]);
        setError(fail(e));
      }
    },
    [adapter, fail],
  );

  const loadStats = useCallback(async () => {
    try {
      const result = (await adapter.listAllVaultEntries?.()) ?? [];
      setStatsEntries(result);
    } catch {
      // Stats keep the last known totals; table errors show separately.
    }
  }, [adapter]);

  useEffect(() => {
    const timer = setTimeout(() => void load(query.trim()), 250);
    return () => clearTimeout(timer);
  }, [load, query]);

  useEffect(() => {
    void loadStats();
  }, [loadStats]);

  useEffect(() => {
    let cancelled = false;
    adapter
      .list({})
      .then((result) => {
        if (!cancelled) setProfiles(result.profiles);
      })
      .catch(() => {
        // Binding checklist degrades to "global" without the list.
      });
    return () => {
      cancelled = true;
    };
  }, [adapter]);

  // Fetch live TOTP codes for configured entries and schedule the next
  // refresh from the code's real remaining seconds.
  useEffect(() => {
    if (!entries || entries.length === 0) return;
    const configured = entries.filter((entry) => entry.totpConfigured);
    if (configured.length === 0) {
      setTotpCodes({});
      setTotpFailed({});
      return;
    }
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const refresh = async () => {
      const results = await Promise.allSettled(
        configured.map((entry) =>
          (
            adapter.revealVaultTotp?.(entry.id) ?? Promise.reject(new Error("totp unavailable"))
          ).then((data) => ({
            id: entry.id,
            data,
          })),
        ),
      );
      if (cancelled) return;
      let minRemaining = 30;
      const failedIds = new Set<string>();
      const fresh: Record<string, { code: string; remainingSeconds: number }> = {};
      results.forEach((result, index) => {
        const entry = configured[index]!;
        if (result.status === "fulfilled") {
          const { code, remainingSeconds } = result.value.data;
          fresh[entry.id] = { code, remainingSeconds };
          minRemaining = Math.min(minRemaining, remainingSeconds);
        } else {
          failedIds.add(entry.id);
        }
      });
      setTotpCodes(fresh);
      setTotpFailed(
        Object.fromEntries([...failedIds].map((id) => [id, true as const])) as Record<string, true>,
      );
      timer = setTimeout(() => void refresh(), Math.max(1, minRemaining + 0.5) * 1000);
    };
    void refresh();
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [adapter, entries]);

  const hidePassword = useCallback((id: string) => {
    setRevealed((current) => {
      const next = { ...current };
      delete next[id];
      return next;
    });
    const timer = hideTimers.current[id];
    if (timer) clearTimeout(timer);
    delete hideTimers.current[id];
  }, []);

  const toggleReveal = async (entry: VaultEntry) => {
    if (revealed[entry.id]) {
      hidePassword(entry.id);
      return;
    }
    try {
      const revealedPassword = await adapter.revealVaultPassword?.(entry.id);
      if (revealedPassword === undefined) return;
      setRevealed((current) => ({ ...current, [entry.id]: revealedPassword }));
      hideTimers.current[entry.id] = setTimeout(() => hidePassword(entry.id), REVEAL_HIDE_MS);
    } catch (e) {
      toast?.(fail(e), "error");
    }
  };

  const markCopied = (key: string) => {
    setCopiedField(key);
    setTimeout(() => setCopiedField((current) => (current === key ? null : current)), 1500);
  };

  const copyPassword = async (entry: VaultEntry) => {
    try {
      const revealedPassword = await adapter.revealVaultPassword?.(entry.id);
      if (revealedPassword === undefined) return;
      await navigator.clipboard.writeText(revealedPassword);
      toast?.(t.copied);
    } catch (e) {
      toast?.(fail(e), "error");
    }
  };

  const copyUsername = async (entry: VaultEntry) => {
    try {
      await navigator.clipboard.writeText(entry.username);
      markCopied(`user:${entry.id}`);
      toast?.(t.copied);
    } catch (e) {
      toast?.(fail(e), "error");
    }
  };

  const copyTotp = async (entry: VaultEntry) => {
    const current = totpCodes[entry.id];
    if (!current) return;
    try {
      await navigator.clipboard.writeText(current.code);
      markCopied(`totp:${entry.id}`);
      toast?.(t.copied);
    } catch (e) {
      toast?.(fail(e), "error");
    }
  };

  const openCreate = () => {
    editSeqRef.current += 1;
    setEditing(null);
    setForm(EMPTY_FORM);
    setClearTotp(false);
    setDialogOpen(true);
  };

  const openEdit = async (entry: VaultEntry) => {
    const seq = ++editSeqRef.current;
    setBusy(true);
    try {
      const full = await adapter.getVaultEntry?.(entry.id);
      if (!full || seq !== editSeqRef.current) return;
      setEditing(full);
      setForm({
        displayName: full.displayName ?? "",
        site: full.site,
        username: full.username,
        password: "",
        category: full.category ?? "general",
        agentPermission: full.agentPermission,
        note: full.note ?? "",
        profileIds:
          full.profileIds && full.profileIds.length > 0
            ? full.profileIds
            : full.profileId
              ? [full.profileId]
              : [],
        totpSecret: "",
      });
      setClearTotp(false);
      setDialogOpen(true);
    } catch (e) {
      if (seq === editSeqRef.current) {
        toast?.(fail(e), "error");
      }
    } finally {
      if (seq === editSeqRef.current) setBusy(false);
    }
  };

  const submit = async () => {
    setBusy(true);
    try {
      const payload = {
        site: form.site.trim(),
        username: form.username.trim(),
        displayName: form.displayName.trim() || null,
        category: form.category,
        agentPermission: form.agentPermission,
        profileIds: form.profileIds,
        note: form.note,
      };
      if (editing) {
        await adapter.updateVaultEntry?.(editing.id, {
          ...payload,
          ...(form.password ? { password: form.password } : {}),
          ...(clearTotp
            ? { totpSecret: "" }
            : form.totpSecret.trim()
              ? { totpSecret: form.totpSecret.trim() }
              : {}),
        });
      } else {
        await adapter.createVaultEntry?.({
          ...payload,
          password: form.password,
          ...(form.totpSecret.trim() ? { totpSecret: form.totpSecret.trim() } : {}),
        });
      }
      setDialogOpen(false);
      toast?.(t.saved);
      await Promise.all([load(query.trim()), loadStats()]);
    } catch (e) {
      toast?.(fail(e), "error");
    } finally {
      setBusy(false);
    }
  };

  const remove = async (entry: VaultEntry) => {
    setBusy(true);
    try {
      await adapter.deleteVaultEntry?.(entry.id);
      hidePassword(entry.id);
      await Promise.all([load(query.trim()), loadStats()]);
    } catch (e) {
      toast?.(fail(e), "error");
    } finally {
      setBusy(false);
    }
  };

  const allEntries = entries ?? [];
  const entryProfileIds = (entry: VaultEntry): string[] => {
    if (entry.profileIds && entry.profileIds.length > 0) {
      return entry.profileIds;
    }
    return entry.profileId ? [entry.profileId] : [];
  };
  const statsSource = statsEntries ?? allEntries;
  const categoryCounts: Record<CategoryFilter, number> = {
    all: statsSource.length,
    ecommerce: 0,
    payment: 0,
    social: 0,
    general: 0,
  };
  for (const entry of statsSource) {
    const category = entry.category ?? "general";
    categoryCounts[category] += 1;
  }
  const totpCount = statsSource.filter((entry) => entry.totpConfigured).length;
  const scopedCount = statsSource.filter((entry) => entryProfileIds(entry).length > 0).length;
  const globalCount = statsSource.length - scopedCount;
  const shownEntries = allEntries.filter(
    (entry) => categoryFilter === "all" || (entry.category ?? "general") === categoryFilter,
  );

  const filterTabs: readonly (readonly [CategoryFilter, string, number])[] = [
    ["all", t.vaultCatAll, categoryCounts.all],
    ["ecommerce", t.vaultCatEcommerce, categoryCounts.ecommerce],
    ["payment", t.vaultCatPayment, categoryCounts.payment],
    ["social", t.vaultCatSocial, categoryCounts.social],
    ["general", t.vaultCatGeneral, categoryCounts.general],
  ];
  const categoryLabel = (category: VaultCategory): string =>
    category === "ecommerce"
      ? t.vaultCatEcommerce
      : category === "payment"
        ? t.vaultCatPayment
        : category === "social"
          ? t.vaultCatSocial
          : t.vaultCatGeneral;
  const profileName = (id: string) =>
    profiles.find((profile) => profile.id === id)?.displayName ?? "—";

  const canSubmit =
    form.site.trim() && form.username.trim() && (editing ? true : form.password) && !busy;

  return (
    <TooltipProvider>
      <section className="w-full">
        <PageHeader
          title={t.vault}
          sub={
            <Badge
              variant="secondary"
              className="h-5 gap-1 rounded-sm bg-success-muted px-2 text-[10px] font-medium text-success-muted-foreground"
            >
              <Lock className="size-3" /> {t.vaultEncryptedBadge}
            </Badge>
          }
        >
          <Button
            className="h-8 gap-1 rounded-md px-4 text-[13px] font-medium"
            disabled={busy}
            onClick={openCreate}
          >
            <Plus className="size-4" /> {t.vaultAdd}
          </Button>
        </PageHeader>

        <div className="mb-4 grid gap-4 sm:grid-cols-3">
          <Card className="gap-0 py-0">
            <CardContent className="p-4">
              <p className="text-[11px] leading-4 text-muted-foreground">{t.vaultStatsManaged}</p>
              <div className="mt-1.5 flex items-end justify-between gap-2">
                <p className="font-mono text-xl leading-tight font-semibold tabular-nums">
                  {statsSource.length}
                </p>
                <p className="text-[11px] font-medium text-success-muted-foreground">
                  {t.vaultStatsEncrypted}
                </p>
              </div>
            </CardContent>
          </Card>
          <Card className="gap-0 py-0">
            <CardContent className="p-4">
              <p className="text-[11px] leading-4 text-muted-foreground">{t.vaultStatsTotp}</p>
              <div className="mt-1.5 flex items-end justify-between gap-2">
                <p className="font-mono text-xl leading-tight font-semibold tabular-nums">
                  {totpCount}
                </p>
                <p className="text-[11px] font-medium text-info">{t.vaultStatsTotpHint}</p>
              </div>
            </CardContent>
          </Card>
          <Card className="gap-0 py-0">
            <CardContent className="p-4">
              <p className="text-[11px] leading-4 text-muted-foreground">{t.vaultStatsScope}</p>
              <div className="mt-1.5 flex items-end justify-between gap-2">
                <p className="text-[17px] leading-tight font-semibold tracking-tight">
                  {globalCount}{" "}
                  <span className="text-[11px] font-normal text-muted-foreground">
                    {t.vaultStatsGlobal}
                  </span>
                  <span className="mx-1 text-muted-foreground">·</span>
                  {scopedCount}{" "}
                  <span className="text-[11px] font-normal text-muted-foreground">
                    {t.vaultStatsScoped}
                  </span>
                </p>
                <p className="shrink-0 text-[11px] text-muted-foreground">
                  {t.vaultStatsScopeHint}
                </p>
              </div>
            </CardContent>
          </Card>
        </div>

        {error ? (
          <ErrorRetry
            message={error}
            retryLabel={t.retry}
            onRetry={() => void load(query.trim())}
          />
        ) : entries === null ? (
          <ListSkeleton rows={3} />
        ) : (
          <Card className="gap-0 overflow-hidden py-0">
            <CardContent className="p-0">
              <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border px-4 py-2.5">
                <div
                  role="group"
                  aria-label={t.vaultCategory}
                  className="inline-flex min-w-0 items-center gap-0.5 overflow-x-auto rounded-md border border-border bg-muted p-0.5 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
                >
                  {filterTabs.map(([key, label, count]) => (
                    <Button
                      key={key}
                      type="button"
                      variant="ghost"
                      aria-pressed={categoryFilter === key}
                      className={cn(
                        "h-6 shrink-0 gap-1.5 rounded-sm px-2.5 text-[11px] font-medium",
                        categoryFilter === key
                          ? "bg-popover text-foreground shadow-sm hover:bg-popover"
                          : "text-muted-foreground",
                      )}
                      onClick={() => setCategoryFilter(key)}
                    >
                      {label} ({count})
                    </Button>
                  ))}
                </div>
                <InputGroup className="h-8 w-full rounded-md border-border bg-sidebar sm:w-64">
                  <InputGroupAddon>
                    <Search />
                  </InputGroupAddon>
                  <InputGroupInput
                    type="search"
                    placeholder={t.vaultSearch}
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                    aria-label={t.vaultSearch}
                    className="text-[12px]"
                  />
                </InputGroup>
              </div>
              <div className="overflow-x-auto">
                <Table className="w-full min-w-[900px] text-[13px]">
                  <TableHeader>
                    <TableRow className="border-border bg-sidebar hover:bg-sidebar">
                      {[
                        t.vaultPlatform,
                        t.vaultAccount,
                        t.vaultInstances,
                        t.password,
                        t.vaultTotp,
                        t.vaultAutofill,
                      ].map((label) => (
                        <TableHead
                          key={label}
                          className="h-10 px-2 text-[11px] font-medium text-muted-foreground"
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
                    {!shownEntries.length && (
                      <TableRow>
                        <TableCell
                          colSpan={7}
                          className="py-10 text-center text-sm text-muted-foreground"
                        >
                          {allEntries.length ? t.noMatch : t.vaultEmpty}
                        </TableCell>
                      </TableRow>
                    )}
                    {shownEntries.map((entry) => {
                      const ids = entryProfileIds(entry);
                      const visibleIds = ids.slice(0, 2);
                      const extraIds = ids.slice(2);
                      const totp = totpCodes[entry.id];
                      return (
                        <TableRow key={entry.id} className="border-border">
                          <TableCell className="px-2 py-2.5">
                            <span className="block text-[13px] leading-[18px] font-medium">
                              {entry.displayName ?? entry.site}
                            </span>
                            <span className="mt-0.5 flex items-center gap-1.5">
                              <span className="block font-mono text-[11px] leading-4 text-muted-foreground">
                                {entry.site}
                              </span>
                              <Badge
                                variant="secondary"
                                className="h-4 rounded-sm bg-muted px-1.5 text-[9px] font-normal text-muted-foreground"
                              >
                                {categoryLabel(entry.category ?? "general")}
                              </Badge>
                            </span>
                          </TableCell>
                          <TableCell className="px-2 py-2.5">
                            <span className="flex items-center gap-1.5">
                              <span className="max-w-36 truncate font-mono text-[12px]">
                                {entry.username}
                              </span>
                              <Button
                                type="button"
                                variant="ghost"
                                size="icon-xs"
                                aria-label={t.copyUsername}
                                title={t.copyUsername}
                                className="shrink-0 text-muted-foreground"
                                onClick={() => void copyUsername(entry)}
                              >
                                {copiedField === `user:${entry.id}` ? (
                                  <Check className="size-3.5" />
                                ) : (
                                  <Copy className="size-3.5" />
                                )}
                              </Button>
                            </span>
                          </TableCell>
                          <TableCell className="px-2 py-2.5">
                            {ids.length > 0 ? (
                              <span className="flex max-w-64 flex-wrap items-center gap-1">
                                {visibleIds.map((id) => (
                                  <Badge
                                    key={id}
                                    variant="secondary"
                                    className="max-w-36 rounded-sm px-1.5 text-[10px] font-normal"
                                  >
                                    <span className="truncate">{profileName(id)}</span>
                                  </Badge>
                                ))}
                                {extraIds.length > 0 && (
                                  <Tooltip>
                                    <TooltipTrigger asChild>
                                      <Badge
                                        variant="secondary"
                                        className="rounded-sm bg-muted px-1.5 font-mono text-[10px] font-normal text-muted-foreground"
                                      >
                                        +{extraIds.length}
                                      </Badge>
                                    </TooltipTrigger>
                                    <TooltipContent>
                                      {extraIds.map(profileName).join(", ")}
                                    </TooltipContent>
                                  </Tooltip>
                                )}
                              </span>
                            ) : (
                              <Badge
                                variant="secondary"
                                className="gap-1 rounded-full bg-info-muted px-2 text-[11px] font-medium text-info-muted-foreground"
                              >
                                <Globe className="size-3" /> {t.vaultGlobal}
                              </Badge>
                            )}
                          </TableCell>
                          <TableCell className="px-2 py-2.5">
                            <span className="flex items-center gap-1.5">
                              <span className="min-w-14 font-mono text-[12px]">
                                {revealed[entry.id] ?? "••••••••"}
                              </span>
                              <Button
                                type="button"
                                variant="ghost"
                                size="icon-xs"
                                aria-label={revealed[entry.id] ? t.vaultHide : t.vaultShow}
                                title={revealed[entry.id] ? t.vaultHide : t.vaultShow}
                                className="text-muted-foreground"
                                onClick={() => void toggleReveal(entry)}
                              >
                                {revealed[entry.id] ? (
                                  <EyeOff className="size-3.5" />
                                ) : (
                                  <Eye className="size-3.5" />
                                )}
                              </Button>
                              <Button
                                type="button"
                                variant="ghost"
                                size="icon-xs"
                                aria-label={t.copyPassword}
                                title={t.copyPassword}
                                className="text-muted-foreground"
                                onClick={() => void copyPassword(entry)}
                              >
                                <Copy className="size-3.5" />
                              </Button>
                            </span>
                          </TableCell>
                          <TableCell className="px-2 py-2.5">
                            {entry.totpConfigured ? (
                              totp ? (
                                <span className="flex items-center gap-1.5">
                                  <span className="rounded-sm bg-info-muted px-1.5 py-0.5 font-mono text-[11px] font-medium tracking-wider text-info-muted-foreground tabular-nums">
                                    {totp.code.slice(0, 3)} {totp.code.slice(3)}
                                  </span>
                                  <Button
                                    type="button"
                                    variant="ghost"
                                    size="icon-xs"
                                    aria-label={t.vaultTotpCopy}
                                    title={t.vaultTotpCopy}
                                    className="text-muted-foreground"
                                    onClick={() => void copyTotp(entry)}
                                  >
                                    {copiedField === `totp:${entry.id}` ? (
                                      <Check className="size-3.5" />
                                    ) : (
                                      <Copy className="size-3.5" />
                                    )}
                                  </Button>
                                </span>
                              ) : totpFailed[entry.id] ? (
                                <span className="text-[11px] text-destructive">
                                  {t.vaultTotpFailed}
                                </span>
                              ) : (
                                <span className="flex items-center gap-1 text-[11px] text-muted-foreground">
                                  <ShieldCheck className="size-3.5" />
                                  {t.vaultTotpConfigured}
                                </span>
                              )
                            ) : (
                              <span className="text-[11px] text-muted-foreground">
                                {t.vaultTotpNotConfigured}
                              </span>
                            )}
                          </TableCell>
                          <TableCell className="px-2 py-2.5">
                            <Badge
                              variant="secondary"
                              className={cn(
                                "h-5 rounded-full px-2 text-[10px] font-medium",
                                entry.agentPermission === "auto"
                                  ? "bg-success-muted text-success-muted-foreground"
                                  : "bg-muted text-muted-foreground",
                              )}
                            >
                              {entry.agentPermission === "auto"
                                ? t.vaultAutofillOn
                                : t.vaultAutofillAsk}
                            </Badge>
                          </TableCell>
                          <TableCell className="px-2 py-2.5 text-right">
                            <span className="inline-flex items-center gap-1.5">
                              <Button
                                type="button"
                                variant="outline"
                                size="sm"
                                disabled={busy}
                                className="h-7 gap-1 rounded-md border-border bg-card px-2 text-[11px] font-medium"
                                onClick={() => void openEdit(entry)}
                              >
                                <Pencil className="size-3" /> {t.vaultEditAction}
                              </Button>
                              <AlertDialog>
                                <AlertDialogTrigger asChild>
                                  <Button
                                    type="button"
                                    variant="outline"
                                    size="sm"
                                    disabled={busy}
                                    className="h-7 gap-1 rounded-md border-border bg-card px-2.5 text-[11px] font-medium text-destructive hover:bg-destructive-muted/40 hover:text-destructive"
                                  >
                                    <Trash2 className="size-3" /> {t.delete}
                                  </Button>
                                </AlertDialogTrigger>
                                <AlertDialogContent>
                                  <AlertDialogHeader>
                                    <AlertDialogTitle>{t.delete}</AlertDialogTitle>
                                    <AlertDialogDescription>
                                      {t.vaultDeleteBody}
                                    </AlertDialogDescription>
                                  </AlertDialogHeader>
                                  <AlertDialogFooter>
                                    <AlertDialogCancel>{t.cancel}</AlertDialogCancel>
                                    <AlertDialogAction
                                      variant="destructive"
                                      onClick={() => void remove(entry)}
                                    >
                                      {t.delete}
                                    </AlertDialogAction>
                                  </AlertDialogFooter>
                                </AlertDialogContent>
                              </AlertDialog>
                            </span>
                          </TableCell>
                        </TableRow>
                      );
                    })}
                  </TableBody>
                </Table>
              </div>
            </CardContent>
          </Card>
        )}

        <Dialog open={dialogOpen} onOpenChange={setDialogOpen}>
          <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-lg">
            <DialogHeader>
              <DialogTitle>{editing ? t.vaultEdit : t.vaultAdd}</DialogTitle>
            </DialogHeader>
            <div className="grid gap-3.5">
              <div className="grid gap-3 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <Label htmlFor="vault-name">{t.vaultName}</Label>
                  <Input
                    id="vault-name"
                    value={form.displayName}
                    autoFocus
                    onChange={(e) =>
                      setForm((current) => ({
                        ...current,
                        displayName: e.target.value,
                      }))
                    }
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="vault-site">{t.vaultSite}</Label>
                  <Input
                    id="vault-site"
                    value={form.site}
                    onChange={(e) =>
                      setForm((current) => ({
                        ...current,
                        site: e.target.value,
                      }))
                    }
                  />
                </div>
              </div>
              <div className="grid gap-3 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <Label htmlFor="vault-username">{t.username}</Label>
                  <Input
                    id="vault-username"
                    value={form.username}
                    onChange={(e) =>
                      setForm((current) => ({
                        ...current,
                        username: e.target.value,
                      }))
                    }
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="vault-password">{t.password}</Label>
                  <Input
                    id="vault-password"
                    type="password"
                    value={form.password}
                    placeholder={editing ? t.vaultKeepPassword : undefined}
                    autoComplete="new-password"
                    onChange={(e) =>
                      setForm((current) => ({
                        ...current,
                        password: e.target.value,
                      }))
                    }
                  />
                </div>
              </div>
              <div className="grid gap-3 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <Label htmlFor="vault-category">{t.vaultCategory}</Label>
                  <Select
                    value={form.category}
                    onValueChange={(value) =>
                      setForm((current) => ({
                        ...current,
                        category: value as VaultCategory,
                      }))
                    }
                  >
                    <SelectTrigger id="vault-category" className="h-9 w-full">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="ecommerce">{t.vaultCatEcommerce}</SelectItem>
                      <SelectItem value="payment">{t.vaultCatPayment}</SelectItem>
                      <SelectItem value="social">{t.vaultCatSocial}</SelectItem>
                      <SelectItem value="general">{t.vaultCatGeneral}</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="vault-agent-access">{t.vaultAgentAccess}</Label>
                  <Select
                    value={form.agentPermission}
                    onValueChange={(value) =>
                      setForm((current) => ({
                        ...current,
                        agentPermission: value as VaultAgentPermission,
                      }))
                    }
                  >
                    <SelectTrigger id="vault-agent-access" className="h-9 w-full">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="auto">{t.vaultUseAutomatically}</SelectItem>
                      <SelectItem value="ask">{t.vaultAskFirst}</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="vault-totp">{t.vaultTotpSecret}</Label>
                <Input
                  id="vault-totp"
                  value={form.totpSecret}
                  autoComplete="off"
                  placeholder={
                    editing && editing.totpConfigured
                      ? t.vaultTotpKeep
                      : t.vaultTotpSecretPlaceholder
                  }
                  onChange={(e) => {
                    setClearTotp(false);
                    setForm((current) => ({
                      ...current,
                      totpSecret: e.target.value,
                    }));
                  }}
                />
                <p className="text-[11px] text-muted-foreground">{t.vaultTotpHint}</p>
                {editing?.totpConfigured && (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="h-7 border-border bg-card px-2.5 text-[11px]"
                    onClick={() => {
                      setClearTotp((current) => !current);
                      setForm((current) => ({ ...current, totpSecret: "" }));
                    }}
                  >
                    {clearTotp ? t.vaultTotpKeepExisting : t.vaultTotpRemove}
                  </Button>
                )}
              </div>
              <div className="space-y-2">
                <Label>{t.vaultChooseInstances}</Label>
                <p className="text-[11px] text-muted-foreground">{t.vaultInstancesHint}</p>
                {profiles.length === 0 ? (
                  <p className="text-[12px] text-muted-foreground">{t.vaultGlobal}</p>
                ) : (
                  <div className="grid max-h-36 gap-1 overflow-y-auto rounded-md border border-border p-2 sm:grid-cols-2">
                    {profiles.map((profile) => {
                      const checked = form.profileIds.includes(profile.id);
                      return (
                        <label
                          key={profile.id}
                          className="flex cursor-pointer items-center gap-2 rounded-sm px-1.5 py-1 text-[12px] hover:bg-muted"
                        >
                          <Checkbox
                            checked={checked}
                            onCheckedChange={(value) =>
                              setForm((current) => ({
                                ...current,
                                profileIds:
                                  value === true
                                    ? [...current.profileIds, profile.id]
                                    : current.profileIds.filter((id) => id !== profile.id),
                              }))
                            }
                          />
                          <span className="truncate">{profile.displayName}</span>
                        </label>
                      );
                    })}
                  </div>
                )}
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="vault-note">{t.vaultNote}</Label>
                <Textarea
                  id="vault-note"
                  value={form.note}
                  rows={2}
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
              <Button type="button" disabled={!canSubmit} onClick={() => void submit()}>
                {t.save}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      </section>
    </TooltipProvider>
  );
}
