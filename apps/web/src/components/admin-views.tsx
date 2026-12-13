import { RefreshCw, Shield } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { api, type AuditEntry } from "@/lib/api";
import { messages, type Locale } from "@veltab/console/i18n";
import type { ToastFn } from "@/components/browser-detail";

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
    <div className="mx-auto max-w-5xl space-y-5">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2">
          <Shield className="h-5 w-5 text-[var(--vt-brand)]" />
          <h1 className="text-lg font-semibold">{t.auditLog}</h1>
        </div>
        <button type="button" className="vt-btn vt-btn-outline h-8 px-3 text-xs" onClick={load}>
          <RefreshCw className="h-3.5 w-3.5" /> {t.refresh}
        </button>
      </div>

      <div className="vt-card overflow-x-auto">
        <table className="w-full text-left text-xs">
          <thead>
            <tr className="border-b border-[var(--vt-border-default)] text-[var(--vt-text-tertiary)]">
              <th className="px-4 py-2.5 font-medium">{t.time}</th>
              <th className="px-4 py-2.5 font-medium">{t.actor}</th>
              <th className="px-4 py-2.5 font-medium">{t.action}</th>
              <th className="px-4 py-2.5 font-medium">{t.detail}</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-[var(--vt-border-default)] font-mono">
            {entries.map((entry, idx) => {
              const { at, actor, action, ...rest } = entry;
              return (
                <tr key={`${at}-${idx}`} className="hover:bg-[var(--vt-bg-muted)]/50">
                  <td className="whitespace-nowrap px-4 py-2.5 text-[var(--vt-text-tertiary)]">
                    {String(at ?? "").slice(0, 19).replace("T", " ")}
                  </td>
                  <td className="px-4 py-2.5">{actor}</td>
                  <td className="px-4 py-2.5">
                    <span className="vt-pill">{action}</span>
                  </td>
                  <td className="max-w-md truncate px-4 py-2.5 text-[var(--vt-text-secondary)]">
                    {Object.keys(rest).length ? JSON.stringify(rest) : "—"}
                  </td>
                </tr>
              );
            })}
            {!entries.length && (
              <tr>
                <td colSpan={4} className="px-4 py-8 text-center text-[var(--vt-text-tertiary)]">
                  {t.auditEmpty}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
