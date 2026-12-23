import { describe, expect, test } from "bun:test";
import { EventEmitter } from "node:events";
import type { WebSocket } from "ws";
import type { ProfileResource } from "@veltab/contract";
import { LocalEventBus } from "./event-bus";
import { AccountEventHub } from "./event-hub";

class FakeSocket extends EventEmitter {
  readonly sent: string[] = [];
  closed = false;

  send(data: string): void {
    this.sent.push(data);
  }

  close(): void {
    this.closed = true;
    this.emit("close");
  }

  asWebSocket(): WebSocket {
    return this as unknown as WebSocket;
  }
}

const RESOURCE = {
  id: "p1",
  displayName: "Shop 1",
  state: "running",
} as unknown as ProfileResource;

function makeHub() {
  const bus = new LocalEventBus();
  const hub = new AccountEventHub({
    events: bus,
    loadProfile: async (profileId) => (profileId === "p1" ? RESOURCE : null),
  });
  return { bus, hub };
}

/** Let queued microtasks (the hub's async upsert load) settle. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("AccountEventHub", () => {
  test("profile-upserted broadcasts the full resource; removed broadcasts the id", async () => {
    const { bus, hub } = makeHub();
    const socket = new FakeSocket();
    hub.attach(socket.asWebSocket());
    bus.publish({ type: "profile-upserted", profileId: "p1" });
    await settle();
    expect(socket.sent).toEqual([JSON.stringify({ type: "profile-upsert", profile: RESOURCE })]);
    bus.publish({ type: "profile-removed", profileId: "p1" });
    expect(socket.sent[1]).toBe(JSON.stringify({ type: "profile-removed", profileId: "p1" }));
    hub.close();
  });

  test("an upsert for a vanished profile broadcasts nothing", async () => {
    const { bus, hub } = makeHub();
    const socket = new FakeSocket();
    hub.attach(socket.asWebSocket());
    bus.publish({ type: "profile-upserted", profileId: "gone" });
    await settle();
    expect(socket.sent).toEqual([]);
    hub.close();
  });

  test("ping is answered with pong; other client messages are ignored", () => {
    const { hub } = makeHub();
    const socket = new FakeSocket();
    hub.attach(socket.asWebSocket());
    socket.emit("message", Buffer.from("ping"));
    socket.emit("message", Buffer.from('{"type":"subscribe"}'));
    expect(socket.sent).toEqual(["pong"]);
    hub.close();
  });

  test("closed sockets are dropped and receive nothing further", async () => {
    const { bus, hub } = makeHub();
    const first = new FakeSocket();
    const second = new FakeSocket();
    hub.attach(first.asWebSocket());
    hub.attach(second.asWebSocket());
    expect(hub.size).toBe(2);
    first.close();
    expect(hub.size).toBe(1);
    bus.publish({ type: "profile-removed", profileId: "p1" });
    expect(first.sent).toEqual([]);
    expect(second.sent).toHaveLength(1);
    hub.close();
    expect(hub.size).toBe(0);
  });

  test("publishProfileChanged pushes an upsert (lease writes)", async () => {
    const { hub } = makeHub();
    const socket = new FakeSocket();
    hub.attach(socket.asWebSocket());
    await hub.publishProfileChanged("p1");
    expect(socket.sent).toEqual([JSON.stringify({ type: "profile-upsert", profile: RESOURCE })]);
    hub.close();
  });

  test("close unsubscribes from the bus", async () => {
    const { bus, hub } = makeHub();
    const socket = new FakeSocket();
    hub.attach(socket.asWebSocket());
    hub.close();
    bus.publish({ type: "profile-removed", profileId: "p1" });
    await settle();
    expect(socket.sent).toEqual([]);
  });
});

describe("LocalEventBus", () => {
  test("a throwing listener breaks neither the publisher nor other listeners", () => {
    const bus = new LocalEventBus();
    const seen: string[] = [];
    bus.subscribe(() => {
      throw new Error("boom");
    });
    bus.subscribe((event) => {
      seen.push(event.type);
    });
    const original = console.error;
    console.error = () => {};
    try {
      bus.publish({ type: "profile-removed", profileId: "p1" });
    } finally {
      console.error = original;
    }
    expect(seen).toEqual(["profile-removed"]);
  });

  test("unsubscribe stops delivery", () => {
    const bus = new LocalEventBus();
    const seen: string[] = [];
    const off = bus.subscribe((event) => {
      seen.push(event.type);
    });
    off();
    bus.publish({ type: "profile-removed", profileId: "p1" });
    expect(seen).toEqual([]);
  });
});
