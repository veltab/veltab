import { Plus, RefreshCw, Shield, Trash2, Users } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { api, type AuditEntry } from "@/lib/api";
import { messages, type Locale } from "@/lib/i18n";
import type { ToastFn } from "@/components/browser-detail";

export function UsersView({ locale, toast }: { locale: Locale; toast: ToastFn }) {
  const t = messages(locale);
  const [users, setUsers] = useState<{ username: string; role: string; profiles: string[] }[]>([]);
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [role, setRole] = useState("operator");
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const res = await api.users();
      setUsers(res.users ?? []);
    } catch (err) {
      toast(err instanceof Error ? err.message : "Failed to load users", "error");
    }
  }, [toast]);

  useEffect(() => {
    void load();
  }, [load]);

  const create = async () => {
    setBusy(true);
    try {
      await api.createUser({ username: username.trim(), password, role, profiles: ["*"] });
      setUsername("");
      setPassword("");
      await load();
      toast(t.userCreated, "success");
    } catch (err) {
      toast(err instanceof Error ? err.message : t.createFailed, "error");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="mx-auto max-w-4xl space-y-5">
      <div className="flex items-center gap-2">
        <Users className="h-5 w-5 text-[var(--vt-brand)]" />
        <h1 className="text-lg font-semibold">{t.usersRoles}</h1>
      </div>

      <div className="vt-card p-5 space-y-3">
        <p className="text-sm font-medium">{t.createUser}</p>
        <div className="grid gap-3 sm:grid-cols-4">
          <input
            className="vt-input text-xs"
            placeholder={t.username}
            value={username}
            onChange={(e) => setUsername(e.target.value)}
          />
          <input
            className="vt-input text-xs"
            type="password"
            placeholder={t.passwordMin10}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
          <select className="vt-input text-xs" value={role} onChange={(e) => setRole(e.target.value)}>
            <option value="admin">admin</option>
            <option value="operator">operator</option>
            <option value="viewer">viewer</option>
          </select>
          <button
            type="button"
            className="vt-btn vt-btn-primary h-10"
            disabled={busy || !username.trim() || password.length < 10}
            onClick={create}
          >
            <Plus className="h-4 w-4" /> {t.add}
          </button>
        </div>
      </div>

      <div className="vt-card overflow-hidden">
        {!users.length ? (
          <p className="p-8 text-center text-xs text-[var(--vt-text-3)]">
            {t.noUsersHint}
          </p>
        ) : (
          <div className="divide-y divide-[var(--vt-border)]">
            {users.map((u) => (
              <div key={u.username} className="flex flex-wrap items-center gap-3 px-4 py-3 text-sm">
                <span className="font-mono font-medium">{u.username}</span>
                <span className="vt-pill">{u.role}</span>
                <span className="flex-1" />
                <button
                  type="button"
                  className="vt-btn vt-btn-danger h-8 px-2.5 text-xs"
                  onClick={async () => {
                    try {
                      await api.deleteUser(u.username);
                      await load();
                    } catch (err) {
                      toast(err instanceof Error ? err.message : "Delete failed", "error");
                    }
                  }}
                >
                  <Trash2 className="h-3.5 w-3.5" /> {t.delete}
                </button>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

export function AuditView({ locale, toast }: { locale: Locale; toast: ToastFn }) {
  const t = messages(locale);
  const [entries, setEntries] = useState<AuditEntry[]>([]);

  const load = useCallback(async () => {
    try {
      const res = await api.audit();
      setEntries(res.entries ?? []);
    } catch (err) {
      toast(err instanceof Error ? err.message : "Failed to load audit log", "error");
    }
  }, [toast]);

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
            <tr className="border-b border-[var(--vt-border)] text-[var(--vt-text-3)]">
              <th className="px-4 py-2.5 font-medium">{t.time}</th>
              <th className="px-4 py-2.5 font-medium">{t.actor}</th>
              <th className="px-4 py-2.5 font-medium">{t.action}</th>
              <th className="px-4 py-2.5 font-medium">{t.detail}</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-[var(--vt-border)] font-mono">
            {entries.map((entry, idx) => {
              const { at, actor, action, ...rest } = entry;
              return (
                <tr key={`${at}-${idx}`} className="hover:bg-[var(--vt-muted)]/50">
                  <td className="whitespace-nowrap px-4 py-2.5 text-[var(--vt-text-3)]">
                    {String(at ?? "").slice(0, 19).replace("T", " ")}
                  </td>
                  <td className="px-4 py-2.5">{actor}</td>
                  <td className="px-4 py-2.5">
                    <span className="vt-pill">{action}</span>
                  </td>
                  <td className="max-w-md truncate px-4 py-2.5 text-[var(--vt-text-2)]">
                    {Object.keys(rest).length ? JSON.stringify(rest) : "—"}
                  </td>
                </tr>
              );
            })}
            {!entries.length && (
              <tr>
                <td colSpan={4} className="px-4 py-8 text-center text-[var(--vt-text-3)]">
                  {t.noAuditEntries}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
