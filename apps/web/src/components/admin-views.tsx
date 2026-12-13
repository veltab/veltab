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
import { useCallback, useEffect, useState } from "react";
import { api, type AuditEntry } from "@/lib/api";
import { PageHeader } from "@veltab/console/page-header";
import { messages, type Locale } from "@veltab/console/i18n";
import type { ToastFn } from "@veltab/console/toast";

export function AuditView({ locale, toast }: { locale: Locale; toast: ToastFn }) {
  const t = messages(locale);
  const [entries, setEntries] = useState<AuditEntry[]>([]);

  const load = useCallback(async () => {
    try {
      const res = await api.audit();
      setEntries(res.entries ?? []);
    } catch (err) {
      toast(err instanceof Error ? err.message : t.loadFailed, "error");
    }
  }, [toast, t]);

  useEffect(() => {
    void load();
  }, [load]);

  return (
    <section>
      <PageHeader
        title={
          <span className="flex items-center gap-2">
            <Shield className="size-5 text-primary" />
            {t.auditLog}
          </span>
        }
      >
        <Button type="button" variant="outline" size="sm" onClick={load}>
          <RefreshCw /> {t.refresh}
        </Button>
      </PageHeader>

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
            {entries.map((entry, idx) => {
              const { at, actor, action, ...rest } = entry;
              return (
                <TableRow key={`${at}-${idx}`}>
                  <TableCell className="whitespace-nowrap text-muted-foreground">
                    {String(at ?? "").slice(0, 19).replace("T", " ")}
                  </TableCell>
                  <TableCell>{actor}</TableCell>
                  <TableCell>
                    <Badge variant="outline">{action}</Badge>
                  </TableCell>
                  <TableCell className="max-w-md truncate text-muted-foreground">
                    {Object.keys(rest).length ? JSON.stringify(rest) : "—"}
                  </TableCell>
                </TableRow>
              );
            })}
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
    </section>
  );
}
