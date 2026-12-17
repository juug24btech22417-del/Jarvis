declare module "ws" {
  import type { EventEmitter } from "events";
  import type { IncomingMessage } from "http";

  export class WebSocket extends EventEmitter {
    static readonly OPEN = 1;
    readonly readyState: number;
    readonly bufferedAmount: number;
    constructor(address: string);
    send(data: string | Buffer): void;
    ping(): void;
    close(code?: number, reason?: string): void;
  }

  export class WebSocketServer extends EventEmitter {
    readonly clients: Set<WebSocket>;
    constructor(options: { host?: string; port?: number });
    on(event: "connection", listener: (ws: WebSocket, req: IncomingMessage) => void): this;
    on(event: string, listener: (...args: any[]) => void): this;
    close(cb?: () => void): void;
  }

  export default WebSocket;
}
