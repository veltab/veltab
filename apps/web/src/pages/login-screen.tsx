import { Button } from "@veltab/ui/components/ui/button";
import { Card, CardContent } from "@veltab/ui/components/ui/card";
import { Input } from "@veltab/ui/components/ui/input";
import { Label } from "@veltab/ui/components/ui/label";
import { Loader2 } from "lucide-react";
import { useState } from "react";
import { BrandMark } from "@/components/brand";
import { api } from "@/lib/api";
import { messages, type Locale } from "@veltab/console/i18n";
import { LocaleSwitcher } from "@veltab/console/locale-select";

export function LoginScreen({
  locale,
  onLocaleChange,
  onLoggedIn,
}: {
  locale: Locale;
  onLocaleChange: (next: Locale) => void;
  onLoggedIn: () => Promise<void>;
}) {
  const t = messages(locale);
  const [username, setUsername] = useState("admin");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError("");
    try {
      await api.login(username.trim() || "admin", password);
      await onLoggedIn();
    } catch (err) {
      setError(err instanceof Error ? err.message : t.signInFailed);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="relative flex min-h-dvh items-center justify-center bg-background px-4">
      <div className="absolute top-4 right-4">
        <LocaleSwitcher locale={locale} onChange={onLocaleChange} />
      </div>
      <Card className="w-full max-w-sm">
        <CardContent>
          <form onSubmit={submit} className="space-y-5">
            <div className="flex items-center gap-2.5">
              <BrandMark size={28} />
              <div>
                <p className="text-base font-semibold tracking-tight">
                  Veltab
                </p>
                <p className="text-xs text-muted-foreground">{t.tagline}</p>
              </div>
            </div>
            {error && (
              <p className="rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive">
                {error}
              </p>
            )}
            <div className="space-y-3">
              <div className="space-y-1.5">
                <Label htmlFor="login-username">{t.username}</Label>
                <Input
                  id="login-username"
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                  autoComplete="username"
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="login-password">{t.password}</Label>
                <Input
                  id="login-password"
                  type="password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  autoComplete="current-password"
                />
              </div>
            </div>
            <Button
              type="submit"
              className="h-10 w-full"
              disabled={busy || !password}
            >
              {busy && <Loader2 className="animate-spin" />}
              {t.signIn}
            </Button>
          </form>
        </CardContent>
      </Card>
    </div>
  );
}
