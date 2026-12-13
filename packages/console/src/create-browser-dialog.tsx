/**
 * Create-browser dialog (@veltab/console): name (required),
 * timezone/language defaulting to auto with the detected value
 * shown, tag chips, advanced proxy/start URL, start-immediately,
 * and capability-gated platform/screen/node placement.
 */
import { Button } from "@veltab/ui/components/ui/button";
import { Checkbox } from "@veltab/ui/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@veltab/ui/components/ui/dialog";
import { Input } from "@veltab/ui/components/ui/input";
import { Label } from "@veltab/ui/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@veltab/ui/components/ui/select";
import { Loader2, Plus } from "lucide-react";
import { useEffect, useState } from "react";
import type { BrowserAdapter, BrowserNode } from "./adapter";
import { SCREEN_OPTIONS, screenLabel } from "./browser-shared";
import { AdvancedSection, TagInput } from "./form-controls";
import { messages, type Locale } from "./i18n/index";
import { LanguageSelect, TimezoneSelect } from "./locale-select";
import type { ToastFn } from "./toast";

export function CreateBrowserDialog({
  adapter,
  locale,
  open,
  toast,
  onClose,
  onCreated,
}: {
  adapter: BrowserAdapter;
  locale: Locale;
  open: boolean;
  toast?: ToastFn;
  onClose: () => void;
  onCreated: () => Promise<void> | void;
}) {
  const t = messages(locale);
  const caps = adapter.capabilities;
  const [busy, setBusy] = useState(false);
  const [displayName, setDisplayName] = useState("");
  const [timezone, setTimezone] = useState("auto");
  const [language, setLanguage] = useState("auto");
  const [nameTouched, setNameTouched] = useState(false);
  const [proxyUri, setProxyUri] = useState("");
  const [startUrl, setStartUrl] = useState("");
  const [tags, setTags] = useState<string[]>([]);
  const [startNow, setStartNow] = useState(true);
  const [error, setError] = useState("");
  const [nodes, setNodes] = useState<BrowserNode[]>([]);
  const [placement, setPlacement] = useState("containers");
  const [platform, setPlatform] = useState("windows");
  const [screen, setScreen] = useState<string>("1920x1080");

  useEffect(() => {
    if (!open || !caps.nodes || !adapter.listNodes) return;
    adapter
      .listNodes()
      .then(setNodes)
      .catch(() => setNodes([]));
  }, [open, caps.nodes, adapter]);

  const submit = async () => {
    setBusy(true);
    setError("");
    try {
      await adapter.create({
        displayName: displayName.trim(),
        timezone,
        language,
        ...(proxyUri.trim() ? { proxyUri: proxyUri.trim() } : {}),
        ...(startUrl.trim() ? { startUrl: startUrl.trim() } : {}),
        ...(caps.nodes
          ? placement.startsWith("node:")
            ? { backend: "node", nodeId: placement.slice(5) }
            : {
                backend: "containers",
                ...(caps.platformScreen ? { platform, screen } : {}),
              }
          : caps.platformScreen
            ? { platform, screen }
            : {}),
        tags,
        startImmediately: startNow,
      });
      setDisplayName("");
      setProxyUri("");
      setStartUrl("");
      setTags([]);
      setNameTouched(false);
      toast?.(t.browserCreated, "success");
      onClose();
      await onCreated();
    } catch (e) {
      setError(e instanceof Error ? e.message : t.createFailed);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(next) => !next && !busy && onClose()}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{t.newBrowser}</DialogTitle>
        </DialogHeader>
        <form
          className="space-y-3.5"
          onSubmit={(e) => {
            e.preventDefault();
            if (displayName.trim() && !busy) void submit();
          }}
        >
          <div className="space-y-1.5">
            <Label htmlFor="create-name">{t.name}</Label>
            <Input
              id="create-name"
              autoFocus
              placeholder="us-shop-01"
              value={displayName}
              aria-invalid={nameTouched && !displayName.trim()}
              onBlur={() => setNameTouched(true)}
              onChange={(e) => setDisplayName(e.target.value)}
            />
            {nameTouched && !displayName.trim() && (
              <p className="text-xs text-destructive">{t.nameRequired}</p>
            )}
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <Label>{t.timezone}</Label>
              <TimezoneSelect
                locale={locale}
                value={timezone}
                onChange={setTimezone}
              />
            </div>
            <div className="space-y-1.5">
              <Label>{t.language}</Label>
              <LanguageSelect
                locale={locale}
                value={language}
                onChange={setLanguage}
              />
            </div>
          </div>
          <div className="space-y-1.5">
            <Label>
              {t.tags} · {t.optional}
            </Label>
            <TagInput
              value={tags}
              onChange={setTags}
              placeholder="amazon"
              locale={locale}
            />
            <p className="text-xs text-muted-foreground">{t.tagsHint}</p>
          </div>
          {caps.platformScreen && (
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <Label>{t.platformLabel}</Label>
                <Select
                  value={platform}
                  disabled={caps.nodes && placement !== "containers"}
                  onValueChange={setPlatform}
                >
                  <SelectTrigger className="w-full">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="windows">Windows</SelectItem>
                    <SelectItem value="macos">macOS</SelectItem>
                    <SelectItem value="linux">Linux</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1.5">
                <Label>{t.screenLabel}</Label>
                <Select
                  value={screen}
                  disabled={caps.nodes && placement !== "containers"}
                  onValueChange={setScreen}
                >
                  <SelectTrigger className="w-full">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {SCREEN_OPTIONS.map((value) => (
                      <SelectItem key={value} value={value}>
                        {screenLabel(value)}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </div>
          )}
          {caps.nodes && (
            <div className="space-y-1.5">
              <Label>{t.backend}</Label>
              <Select value={placement} onValueChange={setPlacement}>
                <SelectTrigger className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="containers">{t.backendCloud}</SelectItem>
                  {nodes.length === 0 ? (
                    <SelectItem value="node" disabled>
                      {t.backendNode} · {t.noNodes}
                    </SelectItem>
                  ) : (
                    nodes.map((node) => {
                      const full =
                        node.runningProfiles >= node.capacityProfiles;
                      const unavailable = !node.healthy || node.disabled || full;
                      return (
                        <SelectItem
                          key={node.id}
                          value={`node:${node.id}`}
                          disabled={unavailable}
                        >
                          {t.backendNode} · {node.displayName} ·{" "}
                          {node.runningProfiles}/{node.capacityProfiles}
                          {unavailable ? ` · ${t.nodeOffline}` : ""}
                        </SelectItem>
                      );
                    })
                  )}
                </SelectContent>
              </Select>
            </div>
          )}
          <AdvancedSection label={t.advancedSettings}>
            <div className="space-y-1.5">
              <Label htmlFor="create-proxy">{t.proxy}</Label>
              <Input
                id="create-proxy"
                className="font-mono text-xs"
                value={proxyUri}
                placeholder="socks5://user:pass@host:1080"
                onChange={(e) => setProxyUri(e.target.value)}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="create-start-url">
                {t.startUrl} · {t.optional}
              </Label>
              <Input
                id="create-start-url"
                className="font-mono text-xs"
                value={startUrl}
                placeholder="https://example.com"
                onChange={(e) => setStartUrl(e.target.value)}
              />
            </div>
          </AdvancedSection>
          <label className="flex min-h-9 cursor-pointer items-center gap-2 text-[13px]">
            <Checkbox
              checked={startNow}
              onCheckedChange={(checked) => setStartNow(checked === true)}
            />
            {t.startImmediately}
          </label>
          {error && <p className="text-[13px] text-destructive">{error}</p>}
          <DialogFooter>
            <Button
              type="button"
              variant="ghost"
              disabled={busy}
              onClick={onClose}
            >
              {t.cancel}
            </Button>
            <Button
              type="submit"
              disabled={busy || !displayName.trim()}
              aria-busy={busy}
            >
              {busy ? <Loader2 className="animate-spin" /> : <Plus />}
              {busy ? t.creating : t.create}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
