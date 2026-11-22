import { getDeviceFingerprint, getDeviceId } from './http';

export interface AdminStreamMessage {
  id: string;
  event: string;
  eventLabel: string;
  title: string;
  content: string;
  read: boolean;
  createdAt: string;
}

export interface AdminStreamEvent {
  type: 'notification' | 'orders-changed' | 'ping';
  message?: AdminStreamMessage;
  orderIds?: string[];
}

type StreamListener = (event: AdminStreamEvent) => void;

const STREAM_URL = '/api/admin/events/stream';
const MAX_RETRY_DELAY = 15_000;

/**
 * 后台实时事件流。
 *
 * 使用 fetch + ReadableStream 而不是 EventSource，是因为后端的会话校验
 * 需要 X-Device-Id / X-Device-Fingerprint 请求头，而原生 EventSource
 * 不支持自定义请求头。
 */
export class AdminEventStream {
  private controller: AbortController | undefined;
  private retryTimer: number | undefined;
  private retryDelay = 1_000;
  private stopped = false;
  private subscriberCount = 0;
  private readonly listeners = new Set<StreamListener>();
  private readonly onStatusChange: ((connected: boolean) => void) | undefined;

  constructor(onStatusChange?: (connected: boolean) => void) {
    this.onStatusChange = onStatusChange;
  }

  subscribe(listener: StreamListener) {
    this.listeners.add(listener);
    this.subscriberCount += 1;
    return () => {
      this.listeners.delete(listener);
      this.subscriberCount = Math.max(0, this.subscriberCount - 1);
      // 最后一个订阅者离开时才真正断开连接
      if (this.subscriberCount === 0) this.stop();
    };
  }

  start() {
    this.stopped = false;
    void this.connect();
  }

  stop() {
    this.stopped = true;
    this.controller?.abort();
    this.controller = undefined;
    if (this.retryTimer !== undefined) window.clearTimeout(this.retryTimer);
    this.retryTimer = undefined;
    this.onStatusChange?.(false);
  }

  private async connect() {
    if (this.stopped) return;
    this.controller = new AbortController();
    try {
      const response = await fetch(STREAM_URL, {
        method: 'GET',
        credentials: 'include',
        headers: {
          Accept: 'text/event-stream',
          'X-Device-Id': getDeviceId(),
          'X-Device-Fingerprint': getDeviceFingerprint(),
        },
        signal: this.controller.signal,
      });

      if (!response.ok || !response.body) {
        throw new Error(`SSE 连接失败：${response.status}`);
      }

      this.retryDelay = 1_000;
      this.onStatusChange?.(true);
      await this.readStream(response.body);
      // 服务端主动结束连接时也要重连
      throw new Error('SSE 连接已关闭');
    } catch (error) {
      if (this.stopped) return;
      this.onStatusChange?.(false);
      this.scheduleRetry();
    }
  }

  private async readStream(body: ReadableStream<Uint8Array>) {
    const reader = body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });

      let boundary = buffer.indexOf('\n\n');
      while (boundary !== -1) {
        const chunk = buffer.slice(0, boundary);
        buffer = buffer.slice(boundary + 2);
        this.handleChunk(chunk);
        boundary = buffer.indexOf('\n\n');
      }
    }
  }

  private handleChunk(chunk: string) {
    const payload = chunk
      .split('\n')
      .filter((line) => line.startsWith('data:'))
      .map((line) => line.slice(5).trim())
      .join('');
    if (!payload) return;

    try {
      const event = JSON.parse(payload) as AdminStreamEvent;
      this.listeners.forEach((listener) => listener(event));
    } catch {
      // 单条事件解析失败不影响后续推送
    }
  }

  private scheduleRetry() {
    if (this.retryTimer !== undefined) window.clearTimeout(this.retryTimer);
    this.retryTimer = window.setTimeout(() => {
      this.retryTimer = undefined;
      void this.connect();
    }, this.retryDelay);
    this.retryDelay = Math.min(this.retryDelay * 2, MAX_RETRY_DELAY);
  }
}

/**
 * 全站共享一条 SSE 连接。
 *
 * 通知中心和订单列表都从这里订阅事件，避免每个页面各开一条长连接。
 */
export const adminEventStream = new AdminEventStream();

export const subscribeAdminEvents = (
  listener: (event: AdminStreamEvent) => void,
) => {
  const unsubscribe = adminEventStream.subscribe(listener);
  adminEventStream.start();
  return unsubscribe;
};
