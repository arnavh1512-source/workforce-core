/**
 * TEST INFRASTRUCTURE. A TCP proxy in front of PostgreSQL that injects
 * database faults: pause all traffic (a stall), cut every connection, add
 * latency, or refuse new connections.
 */
import { createServer, connect, type Server, type Socket } from "node:net";
import type { AddressInfo } from "node:net";

export class TcpFaultProxy {
  private server: Server | null = null;
  private readonly pairs = new Set<{ client: Socket; upstream: Socket }>();
  private paused = false;
  private blackholed = false;
  private refusing = false;
  latencyMs = 0;
  port = 0;
  connectionsCut = 0;
  private readonly target: { host: string; port: number };

  constructor(target: { host: string; port: number }) {
    this.target = target;
  }

  async start(): Promise<number> {
    this.server = createServer((client) => {
      if (this.refusing) return client.destroy();
      const upstream = connect(this.target.port, this.target.host);
      const pair = { client, upstream };
      this.pairs.add(pair);
      const forward = (from: Socket, to: Socket) => {
        from.on("data", (chunk) => {
          if (this.blackholed) return; // dropped silently: the socket stays open (half-open)
          const send = () => {
            if (!to.destroyed) to.write(chunk);
          };
          if (this.paused) from.pause();
          if (this.latencyMs) setTimeout(send, this.latencyMs);
          else send();
        });
      };
      forward(client, upstream);
      forward(upstream, client);
      const close = () => {
        client.destroy();
        upstream.destroy();
        this.pairs.delete(pair);
      };
      client.on("error", close).on("close", close);
      upstream.on("error", close).on("close", close);
      if (this.paused) {
        client.pause();
        upstream.pause();
      }
    });
    await new Promise<void>((r) => this.server!.listen(0, "127.0.0.1", r));
    this.port = (this.server.address() as AddressInfo).port;
    return this.port;
  }

  /** Stop moving bytes in both directions; connections stay open (a stall). */
  pause(): void {
    this.paused = true;
    for (const { client, upstream } of this.pairs) {
      client.pause();
      upstream.pause();
    }
  }

  resume(): void {
    this.paused = false;
    for (const { client, upstream } of this.pairs) {
      client.resume();
      upstream.resume();
    }
  }

  /**
   * Silently drop every byte in both directions while keeping sockets open: a
   * half-open connection (partition, dropped NAT entry). Connections that lose
   * bytes this way are broken for good; only client-side deadlines detect it.
   */
  blackhole(on: boolean): void {
    this.blackholed = on;
  }

  /** Cut every open connection. */
  cutAll(): number {
    const n = this.pairs.size;
    for (const { client, upstream } of this.pairs) {
      client.destroy();
      upstream.destroy();
    }
    this.pairs.clear();
    this.connectionsCut += n;
    return n;
  }

  refuseNew(on: boolean): void {
    this.refusing = on;
  }

  async stop(): Promise<void> {
    this.cutAll();
    await new Promise<void>((r) => (this.server ? this.server.close(() => r()) : r()));
  }
}
