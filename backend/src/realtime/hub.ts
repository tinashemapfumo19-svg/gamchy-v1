export interface RealtimeEvent {
  seq: string;
  topic: string;
  eventType: string;
  payload: unknown;
  createdAt: Date;
}

export interface Subscriber {
  /** Topics this subscriber receives. Already intersected with what the user may see. */
  topics: Set<string>;
  /** Global users receive every branch topic. */
  all: boolean;
  send(event: RealtimeEvent): void;
}

/** In-process fan-out of outbox events to connected WebSocket clients. */
export class Hub {
  private readonly subscribers = new Set<Subscriber>();

  add(s: Subscriber): () => void {
    this.subscribers.add(s);
    return () => this.subscribers.delete(s);
  }

  get size() {
    return this.subscribers.size;
  }

  publish(event: RealtimeEvent) {
    for (const s of this.subscribers) {
      if (s.all || s.topics.has(event.topic)) {
        try {
          s.send(event);
        } catch {
          // A broken socket must not stop delivery to the others; the socket's own close handler cleans up.
        }
      }
    }
  }
}
