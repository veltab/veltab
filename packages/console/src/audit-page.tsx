/**
 * Shared audit log page (@veltab/console): time / actor / action /
 * detail table over the adapter's optional listAudit, with refresh,
 * skeleton, error retry and token-based "load more". Hosts gate
 * visibility on capabilities.audit (or their own role check).
 */
import { Badge } from "@veltab/ui/components/ui/badge";
import { Button } from "@veltab/ui/components/ui/button";
import { Card } from "@veltab/ui/components/ui/card";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@veltab/ui/components/ui/table";
import { RefreshCw, Shield } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import type { AuditEntry, BrowserAdapter } from "./adapter";
import { ErrorRetry, ListSkeleton } from "./browser-shared";
import { messages, type Locale } from "./i18n/index";
import { PageHeader } from "./page-header";
import type { ToastFn } from "./toast";

/**
 * Render an audit detail as text. The adapter contract types
 * `detail` as `string | null`, but a backend can return a
 * structured JSON object instead (platform actions carry object
 * payloads); rendering such a value directly as a React child
 * throws "Objects are not valid as a React child" and takes the
 * whole page down, so non-string values are stringified here.
 */
export function formatAuditDetail(detail: unknown): string {
  if (typeof detail === "string") return detail || "—";
  if (detail == null) return "—";
  try {
    return JSON.stringify(detail) ?? String(detail);
  } catch {
    return String(detail);
  }
}

export function AuditPage({
  adapter,
  locale,
  toast,
}: {
  adapter: BrowserAdapter;
  locale: Locale;
  toast?: ToastFn;
}) {
  const t = messages(locale);
  const [entries, setEntries] = useState<AuditEntry[]>([]);
  const [nextPageToken, setNextPageToken] = useState<string | undefined>();
  const [loaded, setLoaded] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState("");
  const seqRef = useRef(0);

  const load = useCallback(async () => {
    if (!adapter.listAudit) return;
    const seq = ++seqRef.current;
    setError("");
    try {
      const res = await adapter.listAudit();
      if (seq !== seqRef.current) return;
      setEntries(res.entries);
      setNextPageToken(res.nextPageToken);
    } catch (err) {
      if (seq !== seqRef.current) return;
      const message = err instanceof Error ? err.message : t.loadFailed;
      setError(message);
      toast?.(message, "error");
    } finally {
      if (seq === seqRef.current) setLoaded(true);
    }
  }, [adapter, toast, t]);

  useEffect(() => {
    void load();
  }, [load]);

  const loadMore = async () => {
    if (!adapter.listAudit || !nextPageToken) return;
    setLoadingMore(true);
    try {
      const res = await adapter.listAudit(nextPageToken);
      setEntries((prev) => [...prev, ...res.entries]);
      setNextPageToken(res.nextPageToken);
    } catch (err) {
      toast?.(err instanceof Error ? err.message : t.loadFailed, "error");
    } finally {
      setLoadingMore(false);
    }
  };

  return (
    <section>
      <PageHeader
        title={
          <span className="flex items-center gap-2">
            <Shield className="size-5 text-link" />
            {t.auditLog}
          </span>
        }
      >
        <Button type="button" variant="outline" size="sm" onClick={load}>
          <RefreshCw /> {t.refresh}
        </Button>
      </PageHeader>

      {error && entries.length === 0 ? (
        <ErrorRetry message={error} retryLabel={t.retry} onRetry={load} />
      ) : !loaded ? (
        <ListSkeleton rows={5} />
      ) : (
        <>
          <Card className="overflow-x-auto p-0">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>{t.time}</TableHead>
                  <TableHead>{t.actor}</TableHead>
                  <TableHead>{t.action}</TableHead>
                  <TableHead>{t.detail}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody className="font-mono text-xs">
                {entries.map((entry, idx) => (
                  <TableRow key={entry.id ?? `${entry.at}-${idx}`}>
                    <TableCell className="whitespace-nowrap text-muted-foreground">
                      {String(entry.at ?? "").slice(0, 19).replace("T", " ")}
                    </TableCell>
                    <TableCell>{entry.actorLabel ?? entry.actor}</TableCell>
                    <TableCell>
                      <Badge variant="outline">{entry.action}</Badge>
                    </TableCell>
                    <TableCell className="max-w-md truncate text-muted-foreground">
                      {formatAuditDetail(entry.detail)}
                    </TableCell>
                  </TableRow>
                ))}
                {!entries.length && (
                  <TableRow>
                    <TableCell
                      colSpan={4}
                      className="py-8 text-center text-muted-foreground"
                    >
                      {t.auditEmpty}
                    </TableCell>
                  </TableRow>
                )}
              </TableBody>
            </Table>
          </Card>
          {nextPageToken && (
            <div className="mt-4 flex justify-center">
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={loadingMore}
                onClick={loadMore}
              >
                {t.loadMore}
              </Button>
            </div>
          )}
        </>
      )}
    </section>
  );
}
