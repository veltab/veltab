/**
 * Quota gate contract (@veltab/console): when a user hits the
 * active-hours boundary — starting a browser with zero available
 * hours, or looking at a browser the quota stopped — the console
 * presents the way forward, but the purchase flows themselves
 * belong to the host application (Veltab Cloud web), which
 * provides them via QuotaGateContext:
 *
 * - buyHourPack opens the host's hour-pack purchase confirmation
 *   (the same one the billing page uses);
 * - upgradePlan opens the host's change-plan flow;
 * - enableOverage opens the host's overage opt-in flow, which
 *   itself runs the Spend Cap confirmation. The host provides it
 *   only when the account can enable overage (a card is on file);
 *   the console omits the action entirely when it is absent.
 *
 * When no provider is mounted (the open-source edition, which has
 * no billing), useQuotaGate() returns null and callers fall back
 * to the legacy UpgradeGateContext, then to their existing inline
 * error presentation.
 */
import { Button } from "@veltab/ui/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@veltab/ui/components/ui/dialog";
import { createContext, useContext } from "react";
import type { Messages } from "./i18n/index";
import { useUpgradeGate } from "./upgrade-gate";

export interface QuotaGateActions {
  /** Open the host's hour-pack purchase confirmation. */
  buyHourPack: () => void;
  /** Open the host's plan-upgrade (change-plan) flow. */
  upgradePlan: () => void;
  /**
   * Open the host's overage opt-in flow (Spend Cap confirmation
   * included). Provided only when a card is on file; absent hides
   * the action — overage is never offered without one.
   */
  enableOverage?: () => void;
}

export const QuotaGateContext = createContext<QuotaGateActions | null>(null);

export function useQuotaGate(): QuotaGateActions | null {
  return useContext(QuotaGateContext);
}

/**
 * The single "buy an hour pack" entry point for quota surfaces:
 * the quota gate's purchase confirmation when the host provides
 * one, else the legacy upgrade gate's active-hours flow, else
 * null (no purchase surface exists — render no action).
 */
export function useQuotaBuyAction(): (() => void) | null {
  const quota = useQuotaGate();
  const openUpgrade = useUpgradeGate();
  if (quota) return quota.buyHourPack;
  if (openUpgrade) return () => openUpgrade("active-hours");
  return null;
}

/**
 * Zero-hours start-refusal dialog: states the reason plainly and
 * offers exactly three ways forward — buy an hour pack, upgrade
 * the plan, or turn on overage billing (only when the host offers
 * it, i.e. a card is on file). Rendered by the console so the copy
 * is the catalog's in every locale; the actions themselves are
 * the host's flows from QuotaGateContext. Renders nothing when no
 * quota gate is mounted.
 */
export function QuotaHoursDialog({
  t,
  open,
  onClose,
}: {
  t: Messages;
  open: boolean;
  onClose: () => void;
}) {
  const quota = useQuotaGate();
  if (!quota) return null;
  const act = (action: () => void) => () => {
    onClose();
    action();
  };
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t.quotaDialogTitle}</DialogTitle>
          <DialogDescription>{t.quotaDialogBody}</DialogDescription>
        </DialogHeader>
        <DialogFooter className="flex-col items-stretch gap-2 sm:flex-col">
          <Button type="button" onClick={act(quota.buyHourPack)}>
            {t.billingBuyPackAction}
          </Button>
          <Button
            type="button"
            variant="outline"
            onClick={act(quota.upgradePlan)}
          >
            {t.billingUpgradeAction}
          </Button>
          {quota.enableOverage && (
            <Button
              type="button"
              variant="outline"
              onClick={act(quota.enableOverage)}
            >
              {t.quotaEnableOverage}
            </Button>
          )}
          <Button type="button" variant="ghost" onClick={onClose}>
            {t.cancel}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
