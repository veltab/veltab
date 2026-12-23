/**
 * Account event hub: the self-hosted counterpart of the cloud's
 * AccountEventHub Durable Object. It subscribes to the service
 * EventBus once and broadcasts the console sync layer's wire
 * messages — {type:"profile-upsert", profile} /
 * {type:"profile-removed", profileId} — to every connected
 * console socket on GET /v1/account/events. The payload is the
 * full profile resource, built by the injected loader (the same
 * toResource mapping the REST routes use), so consumers merge by
 * id exactly like they do against the cloud.
 *
 * Clients send nothing but an application-level "ping", answered
 * with "pong" (the cloud answers the same pair at the platform
 * level). Sockets are removed on close/error; a half-dead socket
 * never fails the broadcast for the remaining tabs.
 */

import type { WebSocket } from "ws";
import type { DomainEvent, EventBus } from "@veltab/browser";
import type { ProfileResource } from "@veltab/contract";

export interface AccountEventHubDeps {
  events: EventBus;
  /** Full wire resource for one profile, or null when it is gone. */
  loadProfile(profileId: string): Promise<ProfileResource | null>;
}

export class AccountEventHub {
  private readonly sockets = new Set<WebSocket>();
  private readonly unsubscribe: () => void;

  constructor(private readonly deps: AccountEventHubDeps) {
    this.unsubscribe = deps.events.subscribe((event) => {
      void this.onDomainEvent(event);
    });
  }

  /** Number of live console sockets (tests + diagnostics). */
  get size(): number {
    return this.sockets.size;
  }

  /** Register one upgraded console socket until it closes. */
  attach(socket: WebSocket): void {
    this.sockets.add(socket);
    socket.on("message", (data) => {
      if (data.toString() === "ping") {
        try {
          socket.send("pong");
        } catch {
          // Socket already gone; the close handler reaps it.
        }
      }
    });
    const drop = () => {
      this.sockets.delete(socket);
    };
    socket.on("close", drop);
    socket.on("error", drop);
  }

  /** Publish an upsert for a change the EventBus cannot see (lease writes). */
  async publishProfileChanged(profileId: string): Promise<void> {
    await this.broadcastUpsert(profileId);
  }

  close(): void {
    this.unsubscribe();
    for (const socket of this.sockets) {
      try {
        socket.close();
      } catch {
        // Already closed by the peer.
      }
    }
    this.sockets.clear();
  }

  private async onDomainEvent(event: DomainEvent): Promise<void> {
    if (event.type === "profile-removed") {
      this.broadcast(JSON.stringify({ type: "profile-removed", profileId: event.profileId }));
      return;
    }
    await this.broadcastUpsert(event.profileId);
  }

  private async broadcastUpsert(profileId: string): Promise<void> {
    try {
      const profile = await this.deps.loadProfile(profileId);
      if (!profile) return;
      this.broadcast(JSON.stringify({ type: "profile-upsert", profile }));
    } catch (error) {
      // A lost event is covered by the console's fallback poll;
      // publishing must never fail the write that caused it.
      console.error("account event publish (upsert) failed", error);
    }
  }

  private broadcast(message: string): void {
    for (const socket of this.sockets) {
      try {
        socket.send(message);
      } catch {
        this.sockets.delete(socket);
      }
    }
  }
}
