import type { AdminEventsService } from './admin-events.service';

/** 测试里用的实时事件服务替身：只记录调用，不真的广播。 */
export const createAdminEventsStub = () =>
  ({
    publish: jest.fn(),
    publishNotification: jest.fn(),
    publishOrdersChanged: jest.fn(),
  }) as unknown as AdminEventsService;
