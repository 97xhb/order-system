import { Controller, MessageEvent, Sse, UseGuards } from '@nestjs/common';
import { ApiCookieAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { interval, map, merge, Observable } from 'rxjs';
import { AdminSessionGuard } from '../auth/admin-session.guard';
import { AdminEventsService } from './admin-events.service';

@ApiTags('admin-events')
@ApiCookieAuth()
@UseGuards(AdminSessionGuard)
@Controller('admin/events')
export class AdminEventsController {
  constructor(private readonly events: AdminEventsService) {}

  /**
   * 后台实时事件流（SSE）。
   *
   * 前端使用 fetch + ReadableStream 读取，而不是原生 EventSource，
   * 因为会话校验需要 X-Device-Id / X-Device-Fingerprint 请求头。
   */
  @Sse('stream')
  @ApiOperation({ summary: '后台实时事件流' })
  stream(): Observable<MessageEvent> {
    const keepAlive = interval(25_000).pipe(
      map(() => ({ data: { type: 'ping' } }) as MessageEvent),
    );
    return merge(
      this.events.stream.pipe(map((event) => ({ data: event }) as MessageEvent)),
      keepAlive,
    );
  }
}
