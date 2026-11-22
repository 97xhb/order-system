import { ConflictException } from '@nestjs/common';
import {
  DispatchStatus,
  Prisma,
  ReviewStatus,
  SettlementStatus,
  ShipmentStatus,
} from '@prisma/client';
import type { AuthenticatedAdmin } from '../auth/auth.types';
import type { PrismaService } from '../prisma/prisma.service';
import { createAdminEventsStub } from '../realtime/admin-events.stub';
import type { CreateAdminOrderDto } from './dto/create-admin-order.dto';
import { OrdersService } from './orders.service';

describe('OrdersService batch creation', () => {
  const admin: AuthenticatedAdmin = {
    id: 'admin-id',
    username: 'admin',
    displayName: '管理员',
  };

  it('keeps processing later rows when one order fails', async () => {
    const service = new OrdersService({} as PrismaService, createAdminEventsStub());
    const createSpy = jest.spyOn(service, 'create');
    createSpy
      .mockResolvedValueOnce({ id: 'order-1', serialNo: 101 } as never)
      .mockRejectedValueOnce(new ConflictException('该平台订单号已经存在'))
      .mockResolvedValueOnce({ id: 'order-3', serialNo: 103 } as never);

    const orders = [{}, {}, {}] as CreateAdminOrderDto[];
    const result = await service.createBatch({ orders }, admin);

    expect(createSpy).toHaveBeenCalledTimes(3);
    expect(result).toEqual({
      total: 3,
      successCount: 2,
      failureCount: 1,
      results: [
        { index: 0, success: true, id: 'order-1', serialNo: 101 },
        { index: 1, success: false, message: '该平台订单号已经存在' },
        { index: 2, success: true, id: 'order-3', serialNo: 103 },
      ],
    });
  });
});

describe('OrdersService progress linkage', () => {
  const admin: AuthenticatedAdmin = {
    id: 'admin-id',
    username: 'admin',
    displayName: '管理员',
  };

  it('keeps a partially received amount in the unpaid status until fully received', () => {
    const service = new OrdersService({} as PrismaService, createAdminEventsStub());
    const deriveSettlementStatus = (
      service as unknown as {
        deriveSettlementStatus(
          target: Prisma.Decimal,
          paid: Prisma.Decimal,
        ): SettlementStatus;
      }
    ).deriveSettlementStatus.bind(service);

    expect(
      deriveSettlementStatus(new Prisma.Decimal(100), new Prisma.Decimal(40)),
    ).toBe(SettlementStatus.UNPAID);
    expect(
      deriveSettlementStatus(new Prisma.Decimal(100), new Prisma.Decimal(100)),
    ).toBe(SettlementStatus.PAID);
  });

  it('rejects text color updates before an order is approved', async () => {
    const existing = {
      id: 'order-pending',
      reviewStatus: ReviewStatus.PENDING,
      textColor: null,
    };
    const prisma = {
      order: { findFirst: jest.fn(async () => existing) },
      $transaction: jest.fn(),
    } as unknown as PrismaService;
    const service = new OrdersService(prisma, createAdminEventsStub());

    await expect(
      service.updateProgress(
        existing.id,
        {
          textColor: '#2563eb',
          reason: '订单列表修改文本颜色',
        },
        admin,
      ),
    ).rejects.toThrow('订单审核确认后才能修改颜色');
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('updates only the text color without recalculating approved order progress', async () => {
    const existing = {
      id: 'order-approved',
      reviewStatus: ReviewStatus.APPROVED,
      textColor: null,
    };
    const orderUpdate = jest.fn(
      async ({ data }: { data: Record<string, unknown> }) => ({
        ...existing,
        ...data,
      }),
    );
    const auditCreate = jest.fn(async () => ({}));
    const transaction = {
      order: { update: orderUpdate },
      auditLog: { create: auditCreate },
    };
    const prisma = {
      order: { findFirst: jest.fn(async () => existing) },
      $transaction: jest.fn(
        async (callback: (client: typeof transaction) => Promise<unknown>) =>
          callback(transaction),
      ),
    } as unknown as PrismaService;
    const service = new OrdersService(prisma, createAdminEventsStub());

    const result = await service.updateProgress(
      existing.id,
      {
        textColor: '#2563eb',
        reason: '订单列表修改文本颜色',
      },
      admin,
    );

    expect(orderUpdate).toHaveBeenCalledWith({
      where: { id: existing.id },
      data: { textColor: '#2563EB' },
    });
    expect(auditCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          action: 'ORDER_TEXT_COLOR_UPDATED',
          beforeData: { textColor: null },
          afterData: {
            textColor: '#2563EB',
            reason: '订单列表修改文本颜色',
          },
        }),
      }),
    );
    expect(result.textColor).toBe('#2563EB');
  });

  it('marks the shipment as delivered when customer payment is completed', async () => {
    const decimal = (value: number) => new Prisma.Decimal(value);
    const existing = {
      id: 'order-1',
      reviewStatus: ReviewStatus.APPROVED,
      shipmentStatus: ShipmentStatus.NOT_SHIPPED,
      receivableStatus: SettlementStatus.UNPAID,
      submitterSettlementStatus: SettlementStatus.UNPAID,
      saleAmount: decimal(100),
      customerReceivedAmount: decimal(0),
      orderAmount: decimal(80),
      submitterSettlementAmount: decimal(70),
      submitterPaidAmount: decimal(0),
      paymentDiscountAmount: decimal(0),
      platformRebateAmount: decimal(0),
      shippingCostAmount: decimal(0),
      serviceFeeAmount: decimal(0),
      otherIncomeAmount: decimal(0),
      otherCostAmount: decimal(0),
      profitAdjustment: decimal(0),
      expectedProfit: decimal(0),
      settledProfit: decimal(0),
      profitRuleSnapshot: null,
      shipmentLink: null,
    };
    const orderUpdate = jest.fn(
      async ({ data }: { data: Record<string, unknown> }) => ({
        ...existing,
        ...data,
      }),
    );
    const transaction = {
      order: { update: orderUpdate },
      shipment: { update: jest.fn() },
      auditLog: { create: jest.fn(async () => ({})) },
    };
    const prisma = {
      order: { findFirst: jest.fn(async () => existing) },
      $transaction: jest.fn(
        async (callback: (client: typeof transaction) => Promise<unknown>) =>
          callback(transaction),
      ),
    } as unknown as PrismaService;
    const service = new OrdersService(prisma, createAdminEventsStub());

    await service.updateProgress(
      'order-1',
      { receivableStatus: SettlementStatus.PAID },
      admin,
    );

    expect(orderUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          shipmentStatus: ShipmentStatus.DELIVERED,
          receivableStatus: SettlementStatus.PAID,
        }),
      }),
    );
  });

  it('keeps the customer receivable unpaid when only submitter settlement is completed', async () => {
    const decimal = (value: number) => new Prisma.Decimal(value);
    const existing = {
      id: 'order-settlement-only',
      reviewStatus: ReviewStatus.APPROVED,
      shipmentStatus: ShipmentStatus.NOT_SHIPPED,
      receivableStatus: SettlementStatus.UNPAID,
      submitterSettlementStatus: SettlementStatus.UNPAID,
      saleAmount: decimal(0),
      customerReceivedAmount: decimal(0),
      orderAmount: decimal(100),
      submitterSettlementAmount: decimal(80),
      submitterPaidAmount: decimal(0),
      paymentDiscountAmount: decimal(0),
      platformRebateAmount: decimal(0),
      shippingCostAmount: decimal(0),
      serviceFeeAmount: decimal(0),
      otherIncomeAmount: decimal(0),
      otherCostAmount: decimal(0),
      profitAdjustment: decimal(0),
      expectedProfit: decimal(0),
      settledProfit: decimal(0),
      profitRuleSnapshot: null,
      shipmentLink: null,
    };
    const orderUpdate = jest.fn(
      async ({ data }: { data: Record<string, unknown> }) => ({
        ...existing,
        ...data,
      }),
    );
    const transaction = {
      order: { update: orderUpdate },
      shipment: { update: jest.fn() },
      auditLog: { create: jest.fn(async () => ({})) },
    };
    const prisma = {
      order: { findFirst: jest.fn(async () => existing) },
      $transaction: jest.fn(
        async (callback: (client: typeof transaction) => Promise<unknown>) =>
          callback(transaction),
      ),
    } as unknown as PrismaService;
    const service = new OrdersService(prisma, createAdminEventsStub());

    await service.updateProgress(
      existing.id,
      {
        submitterPaidAmount: 80,
        submitterSettlementStatus: SettlementStatus.PAID,
      },
      admin,
    );

    expect(orderUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          shipmentStatus: undefined,
          receivableStatus: SettlementStatus.UNPAID,
          submitterSettlementStatus: SettlementStatus.PAID,
        }),
      }),
    );
  });

  it('keeps submitter settlement unpaid when only customer receivable is completed', async () => {
    const decimal = (value: number) => new Prisma.Decimal(value);
    const existing = {
      id: 'order-receivable-only',
      reviewStatus: ReviewStatus.APPROVED,
      shipmentStatus: ShipmentStatus.SHIPPED,
      receivableStatus: SettlementStatus.UNPAID,
      submitterSettlementStatus: SettlementStatus.UNPAID,
      saleAmount: decimal(100),
      customerReceivedAmount: decimal(0),
      orderAmount: decimal(100),
      submitterSettlementAmount: decimal(0),
      submitterPaidAmount: decimal(0),
      paymentDiscountAmount: decimal(0),
      platformRebateAmount: decimal(0),
      shippingCostAmount: decimal(0),
      serviceFeeAmount: decimal(0),
      otherIncomeAmount: decimal(0),
      otherCostAmount: decimal(0),
      profitAdjustment: decimal(0),
      expectedProfit: decimal(0),
      settledProfit: decimal(0),
      profitRuleSnapshot: null,
      shipmentLink: null,
    };
    const orderUpdate = jest.fn(
      async ({ data }: { data: Record<string, unknown> }) => ({
        ...existing,
        ...data,
      }),
    );
    const transaction = {
      order: { update: orderUpdate },
      shipment: { update: jest.fn() },
      auditLog: { create: jest.fn(async () => ({})) },
    };
    const prisma = {
      order: { findFirst: jest.fn(async () => existing) },
      $transaction: jest.fn(
        async (callback: (client: typeof transaction) => Promise<unknown>) =>
          callback(transaction),
      ),
    } as unknown as PrismaService;
    const service = new OrdersService(prisma, createAdminEventsStub());

    await service.updateProgress(
      existing.id,
      {
        customerReceivedAmount: 100,
        receivableStatus: SettlementStatus.PAID,
      },
      admin,
    );

    expect(orderUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          shipmentStatus: ShipmentStatus.DELIVERED,
          receivableStatus: SettlementStatus.PAID,
          submitterSettlementStatus: SettlementStatus.UNPAID,
        }),
      }),
    );
  });

  it('recalculates paid profit on every batch amount update', async () => {
    const decimal = (value: number) => new Prisma.Decimal(value);
    let existing = {
      id: 'order-repeat-profit',
      reviewStatus: ReviewStatus.APPROVED,
      shipmentStatus: ShipmentStatus.DELIVERED,
      dispatchStatus: DispatchStatus.SHIPPED,
      receivableStatus: SettlementStatus.PAID,
      submitterSettlementStatus: SettlementStatus.PAID,
      saleAmount: decimal(6330),
      customerReceivedAmount: decimal(6330),
      orderAmount: decimal(6000),
      submitterSettlementAmount: decimal(3139),
      submitterPaidAmount: decimal(3139),
      paymentDiscountAmount: decimal(0),
      platformRebateAmount: decimal(100),
      shippingCostAmount: decimal(0),
      serviceFeeAmount: decimal(0),
      otherIncomeAmount: decimal(0),
      otherCostAmount: decimal(0),
      profitAdjustment: decimal(0),
      expectedProfit: decimal(9291),
      settledProfit: decimal(9291),
      profitRuleSnapshot: {
        definition: {
          schemaVersion: 1,
          roundingScale: 2,
          terms: [
            { field: 'CUSTOMER_RECEIVED_AMOUNT', operation: 'ADD' },
            { field: 'SUBMITTER_SETTLEMENT_AMOUNT', operation: 'SUBTRACT' },
            { field: 'ORDER_AMOUNT', operation: 'ADD' },
            { field: 'PLATFORM_REBATE_AMOUNT', operation: 'ADD' },
          ],
        },
        requiresFullCustomerPayment: true,
      },
      inboundTrackingNo: null,
      purchaseAddress: null,
      receiverName: null,
      textColor: null,
      customData: null,
      shipmentLink: null,
    };
    const orderUpdate = jest.fn(
      async ({ data }: { data: Record<string, unknown> }) => {
        existing = { ...existing, ...data };
        return existing;
      },
    );
    const transaction = {
      order: { update: orderUpdate },
      shipment: { update: jest.fn() },
      auditLog: { create: jest.fn(async () => ({})) },
    };
    const prisma = {
      order: { findFirst: jest.fn(async () => existing) },
      $transaction: jest.fn(
        async (callback: (client: typeof transaction) => Promise<unknown>) =>
          callback(transaction),
      ),
    } as unknown as PrismaService;
    const service = new OrdersService(prisma, createAdminEventsStub());
    const amountFormulas = {
      orderAmount: '',
      submitterSettlementAmount: '',
      saleAmount: '',
    };

    await service.updateProgress(
      existing.id,
      {
        saleAmount: 3165,
        submitterSettlementAmount: 3000,
        orderAmount: 3500,
        amountFormulas,
        reason: '订单列表批量修改字段',
      },
      admin,
    );
    await service.updateProgress(
      existing.id,
      {
        saleAmount: 2000,
        submitterSettlementAmount: 2500,
        orderAmount: 2200,
        amountFormulas,
        reason: '订单列表批量修改字段',
      },
      admin,
    );

    const firstUpdate = orderUpdate.mock.calls[0][0].data as {
      customerReceivedAmount: Prisma.Decimal;
      submitterPaidAmount: Prisma.Decimal;
      expectedProfit: Prisma.Decimal;
      settledProfit: Prisma.Decimal;
    };
    expect(firstUpdate.customerReceivedAmount.toNumber()).toBe(3165);
    expect(firstUpdate.submitterPaidAmount.toNumber()).toBe(3000);
    expect(firstUpdate.expectedProfit.toNumber()).toBe(3765);
    expect(firstUpdate.settledProfit.toNumber()).toBe(3765);

    const secondUpdate = orderUpdate.mock.calls[1][0].data as {
      customerReceivedAmount: Prisma.Decimal;
      submitterPaidAmount: Prisma.Decimal;
      expectedProfit: Prisma.Decimal;
      settledProfit: Prisma.Decimal;
    };
    expect(secondUpdate.customerReceivedAmount.toNumber()).toBe(2000);
    expect(secondUpdate.submitterPaidAmount.toNumber()).toBe(2500);
    expect(secondUpdate.expectedProfit.toNumber()).toBe(1800);
    expect(secondUpdate.settledProfit.toNumber()).toBe(1800);
  });
});

describe('OrdersService deletion and ordering', () => {
  const admin: AuthenticatedAdmin = {
    id: 'admin-id',
    username: 'admin',
    displayName: '管理员',
  };

  it('soft deletes an order and writes an audit record', async () => {
    const existing = {
      id: 'order-1',
      serialNo: 12,
      reviewStatus: ReviewStatus.APPROVED,
      platformOrderNo: 'JD-12',
      productNameSnapshot: '测试商品',
      deletedAt: null,
    };
    const orderUpdate = jest.fn(
      async ({ data }: { data: { deletedAt: Date } }) => ({
        id: existing.id,
        serialNo: existing.serialNo,
        deletedAt: data.deletedAt,
      }),
    );
    const auditCreate = jest.fn(async () => ({}));
    const transaction = {
      order: { update: orderUpdate },
      auditLog: { create: auditCreate },
    };
    const prisma = {
      order: { findFirst: jest.fn(async () => existing) },
      $transaction: jest.fn(
        async (callback: (client: typeof transaction) => Promise<unknown>) =>
          callback(transaction),
      ),
    } as unknown as PrismaService;
    const service = new OrdersService(prisma, createAdminEventsStub());

    const result = await service.remove(existing.id, admin);

    expect(orderUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: existing.id },
        data: { deletedAt: expect.any(Date) },
      }),
    );
    expect(auditCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ action: 'ORDER_DELETED' }),
      }),
    );
    expect(result.deletedAt).toBeInstanceOf(Date);
  });

  it('clears every visible edit reason without deleting the order audit records', async () => {
    const auditUpdate = jest.fn(async ({ data }: { data: unknown }) => data);
    const auditCreate = jest.fn(async ({ data }: { data: unknown }) => data);
    const transaction = {
      auditLog: {
        findMany: jest.fn(async () => [
          { id: 'log-1', afterData: { reason: '第一次修改', status: 'PAID' } },
          { id: 'log-2', afterData: { reason: '管理员完整编辑订单' } },
          { id: 'log-3', afterData: { reason: '第二次修改' } },
        ]),
        update: auditUpdate,
        create: auditCreate,
      },
    };
    const prisma = {
      order: {
        findFirst: jest.fn(async () => ({ id: 'order-1', serialNo: 18 })),
      },
      $transaction: jest.fn(
        async (callback: (client: typeof transaction) => Promise<unknown>) =>
          callback(transaction),
      ),
    } as unknown as PrismaService;
    const service = new OrdersService(prisma, createAdminEventsStub());

    const result = await service.clearEditReasons('order-1', admin);

    expect(auditUpdate).toHaveBeenCalledTimes(2);
    expect(auditUpdate).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        where: { id: 'log-1' },
        data: { afterData: { status: 'PAID' } },
      }),
    );
    expect(auditCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          action: 'ORDER_EDIT_REASONS_CLEARED',
          afterData: { clearedCount: 2 },
        }),
      }),
    );
    expect(result).toEqual({ id: 'order-1', serialNo: 18, clearedCount: 2 });
  });

  it('sorts serial numbers ascending by default and supports descending order', async () => {
    const orderFindMany = jest.fn(async () => []);
    const prisma = {
      order: {
        findMany: orderFindMany,
        count: jest.fn(async () => 0),
        aggregate: jest.fn(async () => ({
          _count: { _all: 0 },
          _sum: {
            submitterSettlementAmount: null,
            settledProfit: null,
            saleAmount: null,
          },
        })),
      },
      platform: { findMany: jest.fn(async () => []) },
      category: { findMany: jest.fn(async () => []) },
      orderScheme: { findMany: jest.fn(async () => []) },
      submitter: { findMany: jest.fn(async () => []) },
      fundingMethod: { findMany: jest.fn(async () => []) },
      customFieldDefinition: { findMany: jest.fn(async () => []) },
    } as unknown as PrismaService;
    const service = new OrdersService(prisma, createAdminEventsStub());

    await service.list({});

    expect(orderFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        orderBy: [{ serialNo: 'asc' }, { createdAt: 'asc' }],
      }),
    );

    orderFindMany.mockClear();
    await service.list({ serialSort: 'desc' });

    expect(orderFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        orderBy: [{ serialNo: 'desc' }, { createdAt: 'desc' }],
      }),
    );
  });

  it('sorts orders by each submitter order count within the current filter', async () => {
    const decimal = (value: number) => new Prisma.Decimal(value);
    const makeOrder = (
      id: string,
      submitterId: string,
      submitterName: string,
    ) => ({
      id,
      serialNo: Number(id.replace(/\D/g, '')),
      saleAmount: decimal(100),
      customerReceivedAmount: decimal(0),
      submitterSettlementAmount: decimal(80),
      submitterPaidAmount: decimal(0),
      submitter: { id: submitterId, name: submitterName, code: submitterId },
    });
    const orderFindMany = jest.fn(
      async ({
        where,
      }: {
        where: { AND: Array<{ submitterId?: string }> };
      }) => {
        const submitterId = where.AND.at(-1)?.submitterId;
        if (submitterId === 'submitter-large') {
          return [
            makeOrder('order-1', submitterId, '大客户'),
            makeOrder('order-2', submitterId, '大客户'),
            makeOrder('order-3', submitterId, '大客户'),
          ];
        }
        if (submitterId === 'submitter-small') {
          return [makeOrder('order-4', submitterId, '小客户')];
        }
        return [];
      },
    );
    const prisma = {
      order: {
        findMany: orderFindMany,
        groupBy: jest.fn(async () => [
          { submitterId: 'submitter-small', _count: { _all: 1 } },
          { submitterId: 'submitter-large', _count: { _all: 3 } },
        ]),
        count: jest.fn(async () => 4),
        aggregate: jest.fn(),
      },
      auditLog: { findMany: jest.fn(async () => []) },
    } as unknown as PrismaService;
    const service = new OrdersService(prisma, createAdminEventsStub());

    const result = await service.list({
      page: 1,
      pageSize: 4,
      includeOptions: false,
      includeSummary: false,
      submitterOrderCountSort: 'desc',
    });

    expect(result.items).toEqual([
      expect.objectContaining({
        id: 'order-1',
        submitterOrderCount: 3,
      }),
      expect.objectContaining({
        id: 'order-2',
        submitterOrderCount: 3,
      }),
      expect.objectContaining({
        id: 'order-3',
        submitterOrderCount: 3,
      }),
      expect.objectContaining({
        id: 'order-4',
        submitterOrderCount: 1,
      }),
    ]);
    expect(orderFindMany).toHaveBeenLastCalledWith(
      expect.objectContaining({
        where: {
          AND: [expect.anything(), { submitterId: 'submitter-small' }],
        },
        skip: 0,
        take: 1,
      }),
    );
  });

  it('requires independent order filters to match together', async () => {
    const orderFindMany = jest.fn(async () => []);
    const prisma = {
      order: {
        findMany: orderFindMany,
        count: jest.fn(async () => 0),
        aggregate: jest.fn(async () => ({
          _count: { _all: 0 },
          _sum: {
            submitterSettlementAmount: null,
            settledProfit: null,
            saleAmount: null,
          },
        })),
      },
      platform: { findMany: jest.fn(async () => []) },
      category: { findMany: jest.fn(async () => []) },
      orderScheme: { findMany: jest.fn(async () => []) },
      submitter: { findMany: jest.fn(async () => []) },
      fundingMethod: { findMany: jest.fn(async () => []) },
      customFieldDefinition: { findMany: jest.fn(async () => []) },
    } as unknown as PrismaService;
    const service = new OrdersService(prisma, createAdminEventsStub());

    await service.list({
      platformIds: 'platform-vip',
      submitterIds: 'submitter-7727',
      categoryIds: 'category-beauty',
      textColor: 'NONE',
      receivableStatus: SettlementStatus.UNPAID,
      submitterSettlementStatus: SettlementStatus.PAID,
    });

    expect(orderFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          AND: expect.arrayContaining([
            { deletedAt: null },
            { platformId: { in: ['platform-vip'] } },
            { submitterId: { in: ['submitter-7727'] } },
            { categoryId: { in: ['category-beauty'] } },
            { textColor: null },
            { receivableStatus: SettlementStatus.UNPAID },
            { submitterSettlementStatus: SettlementStatus.PAID },
          ]),
        },
      }),
    );
  });

  it('matches rejected, shipment, receivable or settlement exceptions in the exception view', async () => {
    const orderFindMany = jest.fn(async () => []);
    const prisma = {
      order: {
        findMany: orderFindMany,
        count: jest.fn(async () => 0),
        aggregate: jest.fn(async () => ({
          _count: { _all: 0 },
          _sum: {
            submitterSettlementAmount: null,
            settledProfit: null,
            saleAmount: null,
          },
        })),
      },
      platform: { findMany: jest.fn(async () => []) },
      category: { findMany: jest.fn(async () => []) },
      orderScheme: { findMany: jest.fn(async () => []) },
      submitter: { findMany: jest.fn(async () => []) },
      fundingMethod: { findMany: jest.fn(async () => []) },
      customFieldDefinition: { findMany: jest.fn(async () => []) },
    } as unknown as PrismaService;
    const service = new OrdersService(prisma, createAdminEventsStub());

    await service.list({ exceptionOnly: true });

    expect(orderFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          AND: expect.arrayContaining([
            {
              OR: [
                { reviewStatus: ReviewStatus.REJECTED },
                { shipmentStatus: ShipmentStatus.EXCEPTION },
                { receivableStatus: SettlementStatus.EXCEPTION },
                { submitterSettlementStatus: SettlementStatus.EXCEPTION },
              ],
            },
          ]),
        }),
      }),
    );
  });

  it('skips unchanged filter options and summary aggregation for lightweight list reloads', async () => {
    const count = jest.fn(
      async ({ where }: { where: Record<string, unknown> }) =>
        JSON.stringify(where).includes('"reviewStatus":"PENDING"') ? 4 : 3,
    );
    const aggregate = jest.fn();
    const platformFindMany = jest.fn(async () => []);
    const categoryFindMany = jest.fn(async () => []);
    const schemeFindMany = jest.fn(async () => []);
    const submitterFindMany = jest.fn(async () => []);
    const customFieldFindMany = jest.fn(async () => []);
    const prisma = {
      order: {
        findMany: jest.fn(async () => []),
        count,
        aggregate,
      },
      platform: { findMany: platformFindMany },
      category: { findMany: categoryFindMany },
      orderScheme: { findMany: schemeFindMany },
      submitter: { findMany: submitterFindMany },
      customFieldDefinition: { findMany: customFieldFindMany },
    } as unknown as PrismaService;
    const service = new OrdersService(prisma, createAdminEventsStub());

    const result = await service.list({
      includeOptions: false,
      includeSummary: false,
    });

    expect(aggregate).not.toHaveBeenCalled();
    expect(platformFindMany).not.toHaveBeenCalled();
    expect(categoryFindMany).not.toHaveBeenCalled();
    expect(schemeFindMany).not.toHaveBeenCalled();
    expect(submitterFindMany).not.toHaveBeenCalled();
    expect(customFieldFindMany).not.toHaveBeenCalled();
    expect(result.pagination.total).toBe(3);
    expect(result.quickCounts.pendingReview).toBe(4);
    expect(result.summary).toEqual({
      submitterSettlementAmount: '0',
      settledProfit: '0',
      saleAmount: '0',
    });
    expect(result.options).toBeNull();
  });

  it('treats every comma separated keyword as a condition that must all match', async () => {
    const orderFindMany = jest.fn(async (_args: unknown) => []);
    const prisma = {
      order: {
        findMany: orderFindMany,
        count: jest.fn(async () => 0),
        aggregate: jest.fn(async () => ({
          _count: { _all: 0 },
          _sum: {
            submitterSettlementAmount: null,
            settledProfit: null,
            saleAmount: null,
          },
        })),
      },
      platform: { findMany: jest.fn(async () => []) },
      category: { findMany: jest.fn(async () => []) },
      orderScheme: { findMany: jest.fn(async () => []) },
      submitter: { findMany: jest.fn(async () => []) },
      fundingMethod: { findMany: jest.fn(async () => []) },
      customFieldDefinition: { findMany: jest.fn(async () => []) },
    } as unknown as PrismaService;
    const service = new OrdersService(prisma, createAdminEventsStub());

    await service.list({ keyword: '2622200563620517,创维电视,设备7727' });

    const where = (
      orderFindMany.mock.calls[0][0] as {
        where: {
          AND: Array<Record<string, unknown>>;
        };
      }
    ).where;
    // 三个关键词各自成组，组间取 AND，表示同时满足
    const keywordGroups = where.AND.filter((condition) => condition.OR);
    expect(keywordGroups).toHaveLength(3);
    expect(keywordGroups[0].OR).toEqual(
      expect.arrayContaining([
        {
          platformOrderNo: {
            contains: '2622200563620517',
            mode: 'insensitive',
          },
        },
      ]),
    );
    expect(keywordGroups[1].OR).toEqual(
      expect.arrayContaining([
        {
          productNameSnapshot: {
            contains: '创维电视',
            mode: 'insensitive',
          },
        },
      ]),
    );
    expect(keywordGroups[2].OR).toEqual(
      expect.arrayContaining([
        { submitter: { name: { contains: '设备7727', mode: 'insensitive' } } },
      ]),
    );
  });

  it('keeps spaces inside a keyword so product names with spaces still match', async () => {
    const orderFindMany = jest.fn(async (_args: unknown) => []);
    const prisma = {
      order: {
        findMany: orderFindMany,
        count: jest.fn(async () => 0),
        aggregate: jest.fn(async () => ({
          _count: { _all: 0 },
          _sum: {
            submitterSettlementAmount: null,
            settledProfit: null,
            saleAmount: null,
          },
        })),
      },
      platform: { findMany: jest.fn(async () => []) },
      category: { findMany: jest.fn(async () => []) },
      orderScheme: { findMany: jest.fn(async () => []) },
      submitter: { findMany: jest.fn(async () => []) },
      fundingMethod: { findMany: jest.fn(async () => []) },
      customFieldDefinition: { findMany: jest.fn(async () => []) },
    } as unknown as PrismaService;
    const service = new OrdersService(prisma, createAdminEventsStub());

    await service.list({ keyword: '海蓝之谜 精粹乳50ml' });

    const where = (
      orderFindMany.mock.calls[0][0] as {
        where: {
          AND: Array<Record<string, unknown>>;
        };
      }
    ).where;
    const keywordGroups = where.AND.filter((condition) => condition.OR);
    expect(keywordGroups).toHaveLength(1);
    expect(keywordGroups[0].OR).toEqual(
      expect.arrayContaining([
        {
          productNameSnapshot: {
            contains: '海蓝之谜 精粹乳50ml',
            mode: 'insensitive',
          },
        },
      ]),
    );
  });

  it('combines multi keyword terms with the other existing filters', async () => {
    const orderFindMany = jest.fn(async (_args: unknown) => []);
    const prisma = {
      order: {
        findMany: orderFindMany,
        count: jest.fn(async () => 0),
        aggregate: jest.fn(async () => ({
          _count: { _all: 0 },
          _sum: {
            submitterSettlementAmount: null,
            settledProfit: null,
            saleAmount: null,
          },
        })),
      },
      platform: { findMany: jest.fn(async () => []) },
      category: { findMany: jest.fn(async () => []) },
      orderScheme: { findMany: jest.fn(async () => []) },
      submitter: { findMany: jest.fn(async () => []) },
      fundingMethod: { findMany: jest.fn(async () => []) },
      customFieldDefinition: { findMany: jest.fn(async () => []) },
    } as unknown as PrismaService;
    const service = new OrdersService(prisma, createAdminEventsStub());

    await service.list({
      keyword: '创维电视,设备7727',
      submitterIds: 'submitter-1',
    });

    const where = (
      orderFindMany.mock.calls[0][0] as {
        where: {
          AND: Array<Record<string, unknown>>;
        };
      }
    ).where;
    const keywordGroups = where.AND.filter((group) =>
      Array.isArray((group as { OR?: unknown[] }).OR),
    );
    expect(keywordGroups).toHaveLength(2);
    expect(where.AND).toEqual(
      expect.arrayContaining([{ submitterId: { in: ['submitter-1'] } }]),
    );
  });

  it('returns all edit reasons with timestamps and order custom-field metadata', async () => {
    const decimal = (value: number) => new Prisma.Decimal(value);
    const order = {
      id: 'order-1',
      serialNo: 18,
      saleAmount: decimal(100),
      customerReceivedAmount: decimal(40),
      submitterSettlementAmount: decimal(60),
      submitterPaidAmount: decimal(10),
      customValues: [{ definitionId: 'field-1', value: '高优先级' }],
    };
    const customField = {
      id: 'field-1',
      key: 'priority',
      label: '优先级',
      type: 'SINGLE_SELECT',
      showInTable: false,
      filterable: true,
      sortOrder: 1,
    };
    const prisma = {
      order: {
        findMany: jest.fn(async () => [order]),
        count: jest.fn(async () => 1),
        aggregate: jest.fn(async () => ({
          _count: { _all: 1 },
          _sum: {
            submitterSettlementAmount: decimal(60),
            settledProfit: decimal(20),
            saleAmount: decimal(100),
          },
        })),
      },
      platform: { findMany: jest.fn(async () => []) },
      category: { findMany: jest.fn(async () => []) },
      orderScheme: { findMany: jest.fn(async () => []) },
      submitter: { findMany: jest.fn(async () => []) },
      fundingMethod: { findMany: jest.fn(async () => []) },
      customFieldDefinition: {
        findMany: jest.fn(async () => [customField]),
      },
      auditLog: {
        findMany: jest.fn(async () => [
          {
            entityId: order.id,
            afterData: { reason: '管理员完整编辑订单' },
            createdAt: new Date('2026-08-14T03:00:00.000Z'),
          },
          {
            entityId: order.id,
            afterData: { reason: '补录寄件单号' },
            createdAt: new Date('2026-08-14T02:00:00.000Z'),
          },
          {
            entityId: order.id,
            afterData: { reason: '旧说明' },
            createdAt: new Date('2026-08-14T01:00:00.000Z'),
          },
        ]),
      },
    } as unknown as PrismaService;
    const service = new OrdersService(prisma, createAdminEventsStub());

    const result = await service.list({});

    expect(result.items[0]).toEqual(
      expect.objectContaining({
        editReasonHistory: [
          {
            reason: '补录寄件单号',
            createdAt: '2026-08-14T02:00:00.000Z',
          },
          { reason: '旧说明', createdAt: '2026-08-14T01:00:00.000Z' },
        ],
      }),
    );
    expect(result.summary).toEqual({
      submitterSettlementAmount: '60',
      settledProfit: '20',
      saleAmount: '100',
    });
    expect(result.options?.customFields).toEqual([customField]);
  });
});
