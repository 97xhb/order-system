import { Global, Injectable } from '@nestjs/common';
import { Observable, Subject } from 'rxjs';

export interface AdminNotificationEvent {
  id: string;
  event: string;
  eventLabel: string;
  title: string;
  content: string;
  read: boolean;
  createdAt: string;
}

export type AdminEventPayload =
  | { type: 'notification'; message: AdminNotificationEvent; orderIds?: string[] }
  | { type: 'orders-changed'; orderIds?: string[] }
  | { type: 'ping' };

/**
 * 后台实时事件总线。
 *
 * 站内通知和订单列表变更都从这里广播，前端通过一条 SSE 连接接收，
 * 从而做到通知即时弹出、订单列表自动刷新。
 */
@Global()
@Injectable()
export class AdminEventsService {
  private readonly subject = new Subject<AdminEventPayload>();

  get stream(): Observable<AdminEventPayload> {
    return this.subject.asObservable();
  }

  publish(event: AdminEventPayload) {
    this.subject.next(event);
  }

  publishNotification(
    message: AdminNotificationEvent,
    orderIds?: string[],
  ) {
    this.publish({ type: 'notification', message, orderIds });
  }

  publishOrdersChanged(orderIds?: string[]) {
    this.publish({ type: 'orders-changed', orderIds });
  }
}
