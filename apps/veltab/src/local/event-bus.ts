/**
 * In-memory EventBus: the BrowserService events port for the
 * self-hosted server. The service publishes profile-upserted /
 * profile-removed domain events; the account event hub subscribes
 * and fans them out to console WebSockets. A throwing listener
 * never breaks the publisher or the remaining listeners.
 */

import type { DomainEvent, EventBus } from "@veltab/browser";

export class LocalEventBus implements EventBus {
  private readonly listeners = new Set<(event: DomainEvent) => void>();

  publish(event: DomainEvent): void {
    for (const listener of [...this.listeners]) {
      try {
        listener(event);
      } catch (error) {
        console.error("event bus listener failed", error);
      }
    }
  }

  subscribe(listener: (event: DomainEvent) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }
}
