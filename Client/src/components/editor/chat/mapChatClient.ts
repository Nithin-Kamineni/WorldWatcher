/** The map chat's WebSocket (Plan/11 UI9, §5.10): `/ws/map-chat/{projectId}`, speaking
 * mapChatProtocol.ts. One per open dock - ChatSession opens it when the dock mounts and closes it
 * when the dock closes, so a closed chat costs nothing.
 *
 * Reconnects with backoff (0.5 s doubling to 15 s) while wanted; every (re)open sends `hello` for
 * the open chat, so a dropped socket comes back on the same conversation. Messages sent while the
 * socket is down are dropped with `false` - the caller says so (nothing is queued behind the DM's
 * back). No editor knowledge here: queries and validation are answered by the session. */
import { WS_BASE_URL } from '../../../api/ws';
import { mapChatWsPath, type ClientMessage, type ServerMessage } from './mapChatProtocol';

export const RECONNECT_MIN_MS = 500;
export const RECONNECT_MAX_MS = 15_000;

/** The wait before reconnect attempt `n` (0-based). Pure. */
export function reconnectDelay(attempt: number): number {
  return Math.min(RECONNECT_MAX_MS, RECONNECT_MIN_MS * 2 ** Math.max(0, Math.min(attempt, 16)));
}

export function mapChatUrl(projectId: string): string {
  return `${WS_BASE_URL}${mapChatWsPath(projectId)}`;
}

export interface MapChatClientOptions {
  url: string;
  onMessage(msg: ServerMessage): void;
  /** Each successful open (first and every reconnect) - send `hello` here. */
  onOpen(): void;
  onClose(): void;
  onConnecting?(): void;
  /** Tests: a fake socket. */
  createSocket?: (url: string) => WebSocket;
}

export class MapChatClient {
  private socket: WebSocket | null = null;
  private wanted = false;
  private attempt = 0;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private readonly opts: MapChatClientOptions;

  constructor(opts: MapChatClientOptions) {
    this.opts = opts;
  }

  get open(): boolean {
    return !!this.socket && this.socket.readyState === 1;
  }

  start(): void {
    if (this.wanted) return;
    this.wanted = true;
    this.attempt = 0;
    this.connect();
  }

  stop(): void {
    this.wanted = false;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    const s = this.socket;
    this.socket = null;
    if (s) {
      s.onopen = s.onmessage = s.onclose = s.onerror = null;
      try {
        s.close();
      } catch {
        /* already closed */
      }
    }
  }

  /** Reconnect now (Retry while the backend was unreachable). */
  retryNow(): void {
    if (!this.wanted || this.open) return;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.attempt = 0;
    this.connect();
  }

  send(msg: ClientMessage): boolean {
    if (!this.open) return false;
    try {
      this.socket!.send(JSON.stringify(msg));
      return true;
    } catch {
      return false;
    }
  }

  private connect(): void {
    if (!this.wanted) return;
    this.opts.onConnecting?.();
    let s: WebSocket;
    try {
      s = this.opts.createSocket ? this.opts.createSocket(this.opts.url) : new WebSocket(this.opts.url);
    } catch {
      this.schedule();
      return;
    }
    this.socket = s;
    s.onopen = () => {
      this.attempt = 0;
      this.opts.onOpen();
    };
    s.onmessage = (ev) => {
      let msg: ServerMessage;
      try {
        msg = JSON.parse(typeof ev.data === 'string' ? ev.data : '') as ServerMessage;
      } catch {
        return; // a malformed frame is not worth tearing the chat down for
      }
      if (msg && typeof msg.type === 'string') this.opts.onMessage(msg);
    };
    s.onerror = () => {
      try {
        s.close();
      } catch {
        /* closing anyway */
      }
    };
    s.onclose = () => {
      if (this.socket !== s) return;
      this.socket = null;
      this.opts.onClose();
      this.schedule();
    };
  }

  private schedule(): void {
    if (!this.wanted || this.timer) return;
    const wait = reconnectDelay(this.attempt++);
    this.timer = setTimeout(() => {
      this.timer = null;
      this.connect();
    }, wait);
  }
}
