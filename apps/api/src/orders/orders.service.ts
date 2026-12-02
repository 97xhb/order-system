import {
  BadRequestException,
  ConflictException,
  HttpException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  CustomFieldScope,
  DispatchStatus,
  Prisma,
  ProfitRuleScope,
  ProfitRuleStatus,
  ReviewStatus,
  SettlementStatus,
  ShipmentStatus,
} from '@prisma/client';
import type { AuthenticatedAdmin } from '../auth/auth.types';
import { PrismaService } from '../prisma/prisma.service';
import { AdminEventsService } from '../realtime/admin-events.service';
import {
  assertProfitRuleDefinition,
  calculateProfitByRule,
  calculateSettledProfit,
  DEFAULT_PROFIT_RULE_DEFINITION,
  ProfitRuleDefinition,
} from './profit-calculator';
import { CreateAdminOrderDto } from './dto/create-admin-order.dto';
import { CreateAdminOrdersBatchDto } from './dto/create-admin-orders-batch.dto';
import { ListOrdersQueryDto } from './dto/list-orders-query.dto';
import { RevertOrderDto } from './dto/revert-order.dto';
import { ReviewOrderDto } from './dto/review-order.dto';
import { UpdateAdminOrderDto } from './dto/update-admin-order.dto';
import { UpdateOrderProgressDto } from './dto/update-order-progress.dto';
import { normalizeOrderSettlementStatus } from './order-statuses';
import { ORDER_LIST_SELECT } from './order-select';
import {
  calculateScanRebateAmount,
  inferScanAmountFromRebate,
} from './scan-rebate';
import { orderTableFieldOptions } from '../submitters/payout-query-fields';
import { normalizeAmountFormulas } from './amount-formulas';
import {
  FALLBACK_FUNDING_METHOD_CODE,
  normalizeFundingMethodCode,
} from '../catalog/funding-methods';

@Injectable()
export class OrdersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly adminEvents: AdminEventsService,
  ) {}

  /** 通知所有打开的订单页：列表数据已变化，需要静默刷新。 */
  private publishOrdersChanged(orderIds?: string[]) {
    this.adminEvents.publishOrdersChanged(orderIds);
  }

  private clean(value: string | undefined | null) {
    const normalized = value?.trim();
    return normalized ? normalized : null;
  }

  /**
   * 把关键词按逗号拆成多个检索词，词与词之间取「同时满足」。
   * 只用逗号分隔（半角/中文逗号、顿号、分号），不用空格：
   * 商品名本身常带空格（如「海蓝之谜 精粹乳50ml」），按空格拆会搜不到。
   */
  private keywordTerms(keyword: string | null) {
    if (!keyword) return [];
    return keyword
      .split(/[,，、;；]+/)
      .map((term) => term.trim())
      .filter(Boolean)
      .slice(0, 8);
  }

  private auditReason(value: Prisma.JsonValue | null) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      return null;
    }
    const reason = (value as Prisma.JsonObject).reason;
    if (typeof reason !== 'string') return null;
    const normalized = this.clean(reason);
    return normalized === '管理员完整编辑订单' ? null : normalized;
  }

  private changeFieldLabel(key: string) {
    const labels: Record<string, string> = {
      source: '来源',
      serialNo: '序号',
      productName: '商品',
      orderedAt: '下单日期',
      platformOrderNo: '平台订单号',
      inboundTrackingNo: '揽收单号',
      receiverName: '收货人',
      purchaseAddress: '下单地址',
      notes: '备注',
      fundingType: '付款方式',
      fundingTypeOther: '其他付款说明',
      dispatchStatus: '平台发货',
      shipmentStatus: '寄件状态',
      shipmentTrackingNo: '寄件单号',
      orderAmount: '订单金额',
      saleAmount: '销售金额',
      customerReceivedAmount: '客户已回款',
      submitterSettlementAmount: '结算金额',
      submitterPaidAmount: '下单人已回款',
      receivableStatus: '收货佬回款',
      submitterSettlementStatus: '下单人结算',
      settledProfit: '结算利润',
      expectedProfit: '预计利润',
      profitAdjustment: '利润调整',
      profitAdjustmentReason: '调整说明',
      reviewStatus: '审核状态',
      textColor: '标注颜色',
    };
    return labels[key] ?? null;
  }

  private changeValueText(key: string, value: unknown) {
    if (value === null || value === undefined || value === '') return '空';
    const text = String(value);
    const statusLabels: Record<string, string> = {
      UNPAID: '未回款',
      PARTIAL: '部分回款',
      PAID: '已回款',
      EXCEPTION: '异常',
      NOT_SHIPPED: '未寄出',
      SHIPPED: '已寄出',
      DELIVERED: '已送达',
      CANCELLED: '已取消',
      DRAFT: '草稿',
      PENDING: '待确认',
      APPROVED: '已确认',
      REJECTED: '已驳回',
      SELF_PAID: '自己付',
      ADMIN: '后台',
      PUBLIC_FORM: '在线报单',
    };
    if (statusLabels[text]) return statusLabels[text];
    if (/^\d+(\.\d+)?$/.test(text)) return `¥${text}`;
    return text;
  }

  private changeActionLabel(action: string) {
    const labels: Record<string, string> = {
      ORDER_CREATED: '创建订单',
      ORDER_UPDATED: '编辑订单',
      ORDER_PROGRESS_UPDATED: '更新进度',
      ORDER_APPROVED: '审核通过',
      ORDER_REJECTED: '审核驳回',
      ORDER_REVERTED_TO_PENDING: '退回待确认',
      ORDER_TEXT_COLOR_UPDATED: '调整标注',
      ORDER_DELETED: '删除订单',
      ORDER_SUBMITTED: '下单人报单',
      ORDER_DELETED_BY_SUBMITTER: '下单人删除',
    };
    return labels[action] ?? action;
  }

  private changeHistoryFromLogs(
    logs: Array<{
      action: string;
      beforeData: Prisma.JsonValue | null;
      afterData: Prisma.JsonValue | null;
      createdAt: Date;
    }>,
  ) {
    return logs.map((log) => {
      const before =
        log.beforeData && typeof log.beforeData === 'object' && !Array.isArray(log.beforeData)
          ? (log.beforeData as Prisma.JsonObject)
          : {};
      const after =
        log.afterData && typeof log.afterData === 'object' && !Array.isArray(log.afterData)
          ? (log.afterData as Prisma.JsonObject)
          : {};
      const changes: Array<{ field: string; from: string; to: string }> = [];
      for (const key of Object.keys(after)) {
        const label = this.changeFieldLabel(key);
        if (!label) continue;
        const beforeValue = key in before ? before[key] : undefined;
        const afterValue = after[key];
        if (JSON.stringify(beforeValue) === JSON.stringify(afterValue)) continue;
        changes.push({
          field: label,
          from: this.changeValueText(key, beforeValue),
          to: this.changeValueText(key, afterValue),
        });
      }
      return {
        time: log.createdAt.toISOString(),
        action: this.changeActionLabel(log.action),
        reason: this.auditReason(log.afterData),
        changes,
      };
    });
  }

  private date(value: string) {
    const parsed = new Date(`${value.slice(0, 10)}T00:00:00+08:00`);
    if (Number.isNaN(parsed.getTime())) {
      throw new BadRequestException('下单日期格式不正确');
    }
    return parsed;
  }

  private hasBeenShipped(status: ShipmentStatus) {
    return (
      status === ShipmentStatus.SHIPPED || status === ShipmentStatus.DELIVERED
    );
  }

  private isTextColorOnlyUpdate(dto: UpdateOrderProgressDto) {
    return (
      dto.textColor !== undefined &&
      dto.shipmentTrackingNo === undefined &&
      dto.dispatchStatus === undefined &&
      dto.receiverName === undefined &&
      dto.orderAmount === undefined &&
      dto.inboundTrackingNo === undefined &&
      dto.purchaseAddress === undefined &&
      dto.shipmentStatus === undefined &&
      dto.saleAmount === undefined &&
      dto.customerReceivedAmount === undefined &&
      dto.receivableStatus === undefined &&
      dto.submitterSettlementAmount === undefined &&
      dto.submitterPaidAmount === undefined &&
      dto.submitterSettlementStatus === undefined &&
      dto.amountFormulas === undefined
    );
  }

  private ids(value: string | undefined) {
    return value
      ?.split(',')
      .map((item) => item.trim())
      .filter(Boolean);
  }

  private ruleDefinition(value: Prisma.JsonValue): ProfitRuleDefinition {
    assertProfitRuleDefinition(value);
    return value;
  }

  private async resolveProfitRule(
    transaction: Prisma.TransactionClient,
    order: {
      schemeId: string | null;
      categoryId: string | null;
      fundingType: string;
    },
  ) {
    const rules = await transaction.profitRule.findMany({
      where: {
        status: ProfitRuleStatus.ACTIVE,
        OR: [
          ...(order.schemeId
            ? [{ scope: ProfitRuleScope.SCHEME, schemeId: order.schemeId }]
            : []),
          ...(order.categoryId
            ? [
                {
                  scope: ProfitRuleScope.CATEGORY,
                  categoryId: order.categoryId,
                },
              ]
            : []),
          {
            scope: ProfitRuleScope.FUNDING_TYPE,
            fundingType: order.fundingType,
          },
          { scope: ProfitRuleScope.GLOBAL },
        ],
      },
    });
    const priority = [
      ProfitRuleScope.SCHEME,
      ProfitRuleScope.CATEGORY,
      ProfitRuleScope.FUNDING_TYPE,
      ProfitRuleScope.GLOBAL,
    ];
    return rules.sort(
      (left, right) =>
        priority.indexOf(left.scope) - priority.indexOf(right.scope),
    )[0];
  }

  /** 支付方式必须来自基础设置里的目录，避免订单里出现无法归类的自由文本。 */
  private async assertFundingMethod(code: string) {
    const method = await this.prisma.fundingMethod.findUnique({
      where: { code },
      select: { code: true, name: true, enabled: true },
    });
    if (!method) {
      throw new BadRequestException(
        '选择的支付方式不存在，请先在基础设置中新增',
      );
    }
    if (!method.enabled) {
      throw new BadRequestException(`支付方式「${method.name}」已停用`);
    }
  }

  private async profitData(
    transaction: Prisma.TransactionClient,
    order: {
      schemeId: string | null;
      categoryId: string | null;
      fundingType: string;
      receivableStatus: SettlementStatus;
      saleAmount: Prisma.Decimal;
      customerReceivedAmount: Prisma.Decimal;
      orderAmount: Prisma.Decimal;
      submitterSettlementAmount: Prisma.Decimal;
      submitterPaidAmount: Prisma.Decimal;
      paymentDiscountAmount: Prisma.Decimal;
      platformRebateAmount: Prisma.Decimal;
      shippingCostAmount: Prisma.Decimal;
      serviceFeeAmount: Prisma.Decimal;
      otherIncomeAmount: Prisma.Decimal;
      otherCostAmount: Prisma.Decimal;
      profitAdjustment: Prisma.Decimal;
    },
  ) {
    const rule = await this.resolveProfitRule(transaction, order);
    const definition = rule
      ? this.ruleDefinition(rule.definition)
      : DEFAULT_PROFIT_RULE_DEFINITION;
    const requiresFullCustomerPayment =
      rule?.requiresFullCustomerPayment ?? true;
    const input = {
      receivableStatus: order.receivableStatus,
      saleAmount: order.saleAmount,
      customerReceivedAmount: order.customerReceivedAmount,
      orderAmount: order.orderAmount,
      submitterSettlementAmount: order.submitterSettlementAmount,
      submitterPaidAmount: order.submitterPaidAmount,
      paymentDiscountAmount: order.paymentDiscountAmount,
      platformRebateAmount: order.platformRebateAmount,
      shippingCostAmount: order.shippingCostAmount,
      serviceFeeAmount: order.serviceFeeAmount,
      otherIncomeAmount: order.otherIncomeAmount,
      otherCostAmount: order.otherCostAmount,
      profitAdjustment: order.profitAdjustment,
    };
    const expectedProfit = calculateProfitByRule(
      {
        ...input,
        receivableStatus: SettlementStatus.PAID,
        customerReceivedAmount: order.saleAmount,
      },
      definition,
    );
    const settledProfit = calculateSettledProfit(input, {
      definition,
      requiresFullCustomerPayment,
    });

    return {
      profitRuleId: rule?.id ?? null,
      profitRuleVersion: rule?.version ?? null,
      profitRuleSnapshot: {
        source: rule ? 'CONFIGURED' : 'SYSTEM_DEFAULT',
        id: rule?.id ?? null,
        name: rule?.name ?? '系统默认利润规则',
        version: rule?.version ?? 1,
        definition,
        requiresFullCustomerPayment,
      } as unknown as Prisma.InputJsonValue,
      expectedProfit,
      settledProfit,
    };
  }

  private profitDataFromSnapshot(order: {
    profitRuleSnapshot: Prisma.JsonValue | null;
    receivableStatus: SettlementStatus;
    saleAmount: Prisma.Decimal;
    customerReceivedAmount: Prisma.Decimal;
    orderAmount: Prisma.Decimal;
    submitterSettlementAmount: Prisma.Decimal;
    submitterPaidAmount: Prisma.Decimal;
    paymentDiscountAmount: Prisma.Decimal;
    platformRebateAmount: Prisma.Decimal;
    shippingCostAmount: Prisma.Decimal;
    serviceFeeAmount: Prisma.Decimal;
    otherIncomeAmount: Prisma.Decimal;
    otherCostAmount: Prisma.Decimal;
    profitAdjustment: Prisma.Decimal;
  }) {
    const snapshot =
      order.profitRuleSnapshot && typeof order.profitRuleSnapshot === 'object'
        ? (order.profitRuleSnapshot as {
            definition?: unknown;
            requiresFullCustomerPayment?: unknown;
          })
        : null;
    let definition = DEFAULT_PROFIT_RULE_DEFINITION;
    if (snapshot?.definition) {
      definition = this.ruleDefinition(snapshot.definition as Prisma.JsonValue);
    }
    const requiresFullCustomerPayment =
      typeof snapshot?.requiresFullCustomerPayment === 'boolean'
        ? snapshot.requiresFullCustomerPayment
        : true;
    const input = {
      receivableStatus: order.receivableStatus,
      saleAmount: order.saleAmount,
      customerReceivedAmount: order.customerReceivedAmount,
      orderAmount: order.orderAmount,
      submitterSettlementAmount: order.submitterSettlementAmount,
      submitterPaidAmount: order.submitterPaidAmount,
      paymentDiscountAmount: order.paymentDiscountAmount,
      platformRebateAmount: order.platformRebateAmount,
      shippingCostAmount: order.shippingCostAmount,
      serviceFeeAmount: order.serviceFeeAmount,
      otherIncomeAmount: order.otherIncomeAmount,
      otherCostAmount: order.otherCostAmount,
      profitAdjustment: order.profitAdjustment,
    };

    return {
      expectedProfit: calculateProfitByRule(
        {
          ...input,
          receivableStatus: SettlementStatus.PAID,
          customerReceivedAmount: order.saleAmount,
        },
        definition,
      ),
      settledProfit: calculateSettledProfit(input, {
        definition,
        requiresFullCustomerPayment,
      }),
    };
  }

  private deriveSettlementStatus(target: Prisma.Decimal, paid: Prisma.Decimal) {
    if (target.lessThanOrEqualTo(0)) return SettlementStatus.PAID;
    return paid.greaterThanOrEqualTo(target)
      ? SettlementStatus.PAID
      : SettlementStatus.UNPAID;
  }

  private amountForManualStatus(
    status: SettlementStatus | undefined,
    submittedAmount: number | undefined,
    currentAmount: Prisma.Decimal,
    targetAmount: Prisma.Decimal,
    context?: {
      targetChanged?: boolean;
      currentStatus?: SettlementStatus;
    },
  ) {
    if (status === SettlementStatus.PAID) return targetAmount;
    if (status === SettlementStatus.UNPAID) return new Prisma.Decimal(0);
    if (submittedAmount !== undefined) {
      return new Prisma.Decimal(submittedAmount);
    }
    if (
      context?.targetChanged &&
      status === undefined &&
      context.currentStatus === SettlementStatus.PAID
    ) {
      return targetAmount;
    }
    return currentAmount;
  }

  private scanRebateData(
    dto: Pick<
      CreateAdminOrderDto,
      'scanAmount' | 'platformRebateAmount' | 'rebateScanned'
    >,
    existing?: {
      rebateScanned: boolean | null;
      scanAmount: Prisma.Decimal;
      platformRebateAmount: Prisma.Decimal;
    },
  ) {
    const submittedScanAmount =
      dto.scanAmount === undefined ? null : new Prisma.Decimal(dto.scanAmount);
    const legacyRebateAmount = new Prisma.Decimal(
      dto.platformRebateAmount ?? existing?.platformRebateAmount ?? 0,
    );
    const rebateScanned =
      dto.rebateScanned ??
      (submittedScanAmount
        ? submittedScanAmount.greaterThan(0)
        : (existing?.rebateScanned ?? legacyRebateAmount.greaterThan(0)));

    if (!rebateScanned) {
      return {
        rebateScanned: false,
        scanAmount: new Prisma.Decimal(0),
        platformRebateAmount: new Prisma.Decimal(0),
      };
    }

    if (submittedScanAmount) {
      if (submittedScanAmount.lessThanOrEqualTo(0)) {
        throw new BadRequestException('选择扫码后必须填写大于 0 的扫码金额');
      }
      return {
        rebateScanned: true,
        scanAmount: submittedScanAmount,
        platformRebateAmount: calculateScanRebateAmount(submittedScanAmount),
      };
    }

    if (existing?.scanAmount.greaterThan(0)) {
      return {
        rebateScanned: true,
        scanAmount: existing.scanAmount,
        platformRebateAmount: calculateScanRebateAmount(existing.scanAmount),
      };
    }

    if (legacyRebateAmount.greaterThan(0)) {
      return {
        rebateScanned: true,
        scanAmount: inferScanAmountFromRebate(legacyRebateAmount),
        platformRebateAmount: legacyRebateAmount,
      };
    }

    throw new BadRequestException('选择扫码后必须填写扫码金额');
  }

  async create(dto: CreateAdminOrderDto, admin: AuthenticatedAdmin) {
    const accountName = dto.accountName.trim();
    if (!accountName) throw new BadRequestException('下单账号不能为空');
    const platform = await this.prisma.platform.findFirst({
      where: { id: dto.platformId, enabled: true },
    });
    if (!platform) throw new BadRequestException('选择的下单平台不可用');

    const scheme = dto.schemeId
      ? await this.prisma.orderScheme.findUnique({
          where: { id: dto.schemeId },
        })
      : null;
    if (dto.schemeId && !scheme) {
      throw new BadRequestException('选择的下单方案不存在');
    }
    if (
      dto.categoryId &&
      !(await this.prisma.category.findUnique({
        where: { id: dto.categoryId },
      }))
    ) {
      throw new BadRequestException('选择的品类不存在');
    }
    const productName = dto.productName.trim() || scheme?.productName;
    if (!productName) throw new BadRequestException('商品名称不能为空');
    const fundingType = normalizeFundingMethodCode(dto.fundingType);
    await this.assertFundingMethod(fundingType);
    const fundingTypeOther =
      fundingType === FALLBACK_FUNDING_METHOD_CODE
        ? this.clean(dto.fundingTypeOther)
        : null;
    const inboundTrackingNo = this.clean(dto.inboundTrackingNo);
    const dispatchStatus =
      dto.dispatchStatus ??
      (inboundTrackingNo ? DispatchStatus.SHIPPED : DispatchStatus.NOT_SHIPPED);

    try {
      return await this.prisma.$transaction(async (transaction) => {
        let submitter = dto.accountId
          ? await transaction.submitter.findUnique({
              where: { id: dto.accountId },
            })
          : await transaction.submitter.findFirst({
              where: { name: accountName },
              orderBy: { createdAt: 'asc' },
            });

        if (submitter) {
          if (submitter.status !== 'ACTIVE') {
            throw new BadRequestException('选择的下单人已停用');
          }
        } else {
          submitter = await transaction.submitter.create({
            data: {
              name: accountName,
              nickname: accountName,
            },
          });
          await transaction.auditLog.create({
            data: {
              actorAdminId: admin.id,
              source: 'ADMIN_WEB',
              action: 'ORDER_SUBMITTER_AUTO_CREATED',
              entityType: 'Submitter',
              entityId: submitter.id,
              afterData: {
                platformId: dto.platformId,
                accountName,
              },
            },
          });
        }

        const scanRebate = this.scanRebateData(dto);
        const amountData = {
          schemeId: scheme?.id ?? null,
          categoryId: dto.categoryId ?? scheme?.categoryId ?? null,
          fundingType,
          receivableStatus: SettlementStatus.UNPAID,
          saleAmount: new Prisma.Decimal(dto.saleAmount ?? 0),
          customerReceivedAmount: new Prisma.Decimal(0),
          orderAmount: new Prisma.Decimal(dto.orderAmount ?? 0),
          submitterSettlementAmount: new Prisma.Decimal(
            dto.submitterSettlementAmount ?? 0,
          ),
          submitterPaidAmount: new Prisma.Decimal(0),
          paymentDiscountAmount: new Prisma.Decimal(
            dto.paymentDiscountAmount ?? 0,
          ),
          platformRebateAmount: scanRebate.platformRebateAmount,
          shippingCostAmount: new Prisma.Decimal(dto.shippingCostAmount ?? 0),
          serviceFeeAmount: new Prisma.Decimal(dto.serviceFeeAmount ?? 0),
          otherIncomeAmount: new Prisma.Decimal(dto.otherIncomeAmount ?? 0),
          otherCostAmount: new Prisma.Decimal(dto.otherCostAmount ?? 0),
          profitAdjustment: new Prisma.Decimal(dto.profitAdjustment ?? 0),
        };
        const profit = await this.profitData(transaction, amountData);
        const order = await transaction.order.create({
          data: {
            source: 'ADMIN',
            reviewStatus: ReviewStatus.APPROVED,
            submitterId: submitter.id,
            platformId: dto.platformId,
            categoryId: amountData.categoryId,
            schemeId: amountData.schemeId,
            profitRuleId: profit.profitRuleId,
            orderedAt: this.date(dto.orderedAt),
            productNameSnapshot: productName,
            schemeNameSnapshot:
              this.clean(dto.schemeName) ?? scheme?.name ?? null,
            submitterWechatNickname: this.clean(dto.wechatNickname),
            rebateScanned: scanRebate.rebateScanned,
            platformOrderNo: this.clean(dto.platformOrderNo),
            inboundTrackingNo,
            dispatchStatus,
            purchaseAddress: this.clean(dto.purchaseAddress),
            receiverName: this.clean(dto.receiverName),
            textColor: dto.textColor?.toUpperCase() ?? null,
            fundingType,
            orderAmount: amountData.orderAmount,
            paymentDiscountAmount: amountData.paymentDiscountAmount,
            submitterSettlementAmount: amountData.submitterSettlementAmount,
            scanAmount: scanRebate.scanAmount,
            platformRebateAmount: amountData.platformRebateAmount,
            saleAmount: amountData.saleAmount,
            shippingCostAmount: amountData.shippingCostAmount,
            serviceFeeAmount: amountData.serviceFeeAmount,
            otherIncomeAmount: amountData.otherIncomeAmount,
            otherCostAmount: amountData.otherCostAmount,
            expectedProfit: profit.expectedProfit,
            settledProfit: profit.settledProfit,
            profitAdjustment: amountData.profitAdjustment,
            profitAdjustmentReason: this.clean(dto.profitAdjustmentReason),
            profitRuleVersion: profit.profitRuleVersion,
            profitRuleSnapshot: profit.profitRuleSnapshot,
            notes: this.clean(dto.notes),
            customData: (() => {
              const formulas = normalizeAmountFormulas(dto.amountFormulas);
              const savedFormulas = Object.fromEntries(
                Object.entries(formulas ?? {}).filter(([, formula]) => formula),
              );
              const customData = {
                ...(fundingTypeOther ? { fundingTypeOther } : {}),
                ...(Object.keys(savedFormulas).length
                  ? { amountFormulas: savedFormulas }
                  : {}),
              };
              return Object.keys(customData).length
                ? (customData as Prisma.InputJsonValue)
                : undefined;
            })(),
            approvedAt: new Date(),
            approvedById: admin.id,
            createdById: admin.id,
          },
        });
        await transaction.auditLog.create({
          data: {
            actorAdminId: admin.id,
            source: 'ADMIN_WEB',
            action: 'ORDER_CREATED',
            entityType: 'Order',
            entityId: order.id,
            afterData: {
              serialNo: order.serialNo,
              source: order.source,
              platformId: order.platformId,
              platformOrderNo: order.platformOrderNo,
              submitterId: order.submitterId,
              reviewStatus: order.reviewStatus,
              fundingType: order.fundingType,
              fundingTypeOther,
              expectedProfit: order.expectedProfit.toString(),
            },
          },
        });
        this.publishOrdersChanged([order.id]);
        return order;
      });
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      ) {
        throw new ConflictException('该平台订单号已经存在');
      }
      throw error;
    }
  }

  async createBatch(dto: CreateAdminOrdersBatchDto, admin: AuthenticatedAdmin) {
    const results: Array<
      | { index: number; success: true; id: string; serialNo: number }
      | { index: number; success: false; message: string }
    > = [];

    for (const [index, orderDto] of dto.orders.entries()) {
      try {
        const order = await this.create(orderDto, admin);
        results.push({
          index,
          success: true,
          id: order.id,
          serialNo: order.serialNo,
        });
      } catch (error) {
        results.push({
          index,
          success: false,
          message: this.batchErrorMessage(error),
        });
      }
    }

    const successCount = results.filter((item) => item.success).length;
    return {
      total: dto.orders.length,
      successCount,
      failureCount: dto.orders.length - successCount,
      results,
    };
  }

  private batchErrorMessage(error: unknown) {
    if (error instanceof HttpException) {
      const response = error.getResponse();
      if (typeof response === 'string') return response;
      if (response && typeof response === 'object' && 'message' in response) {
        const message = (response as { message?: string | string[] }).message;
        if (Array.isArray(message)) return message.join('；');
        if (message) return message;
      }
    }
    return error instanceof Error ? error.message : '订单保存失败';
  }

  async update(
    id: string,
    dto: UpdateAdminOrderDto,
    admin: AuthenticatedAdmin,
  ) {
    const existing = await this.prisma.order.findFirst({
      where: { id, deletedAt: null },
      include: {
        submitter: { select: { id: true, name: true } },
        shipmentLink: {
          include: {
            shipment: {
              select: { id: true, trackingNo: true, shippedAt: true },
            },
          },
        },
      },
    });
    if (!existing) throw new NotFoundException('订单不存在');

    const platformId = dto.platformId ?? existing.platformId;
    const platform = await this.prisma.platform.findFirst({
      where: {
        id: platformId,
        ...(platformId === existing.platformId ? {} : { enabled: true }),
      },
    });
    if (!platform) throw new BadRequestException('选择的下单平台不可用');

    const schemeId =
      dto.schemeId === undefined ? existing.schemeId : dto.schemeId;
    const scheme = schemeId
      ? await this.prisma.orderScheme.findUnique({ where: { id: schemeId } })
      : null;
    if (schemeId && !scheme)
      throw new BadRequestException('选择的下单方案不存在');

    const categoryId =
      dto.categoryId === undefined ? existing.categoryId : dto.categoryId;
    if (
      categoryId &&
      !(await this.prisma.category.findUnique({ where: { id: categoryId } }))
    ) {
      throw new BadRequestException('选择的品类不存在');
    }

    const accountName = (dto.accountName ?? existing.submitter.name).trim();
    if (!accountName) throw new BadRequestException('下单账号不能为空');
    const productName = (
      dto.productName ?? existing.productNameSnapshot
    ).trim();
    if (!productName) throw new BadRequestException('商品名称不能为空');
    const fundingType = dto.fundingType
      ? normalizeFundingMethodCode(dto.fundingType)
      : existing.fundingType;
    await this.assertFundingMethod(fundingType);
    const requestedShipmentStatus =
      dto.shipmentStatus ?? existing.shipmentStatus;
    const inboundTrackingNo =
      dto.inboundTrackingNo === undefined
        ? existing.inboundTrackingNo
        : this.clean(dto.inboundTrackingNo);
    const dispatchStatus =
      dto.dispatchStatus ??
      (dto.inboundTrackingNo !== undefined && inboundTrackingNo
        ? DispatchStatus.SHIPPED
        : existing.dispatchStatus);
    const shipmentTrackingNo =
      dto.shipmentTrackingNo === undefined
        ? undefined
        : this.clean(dto.shipmentTrackingNo);
    const fundingTypeOther =
      fundingType === FALLBACK_FUNDING_METHOD_CODE
        ? (this.clean(dto.fundingTypeOther) ??
          this.clean(
            existing.customData &&
              typeof existing.customData === 'object' &&
              !Array.isArray(existing.customData)
              ? String(
                  (existing.customData as Record<string, unknown>)
                    .fundingTypeOther ?? '',
                )
              : undefined,
          ))
        : null;

    try {
      return await this.prisma.$transaction(async (transaction) => {
        let submitter = dto.accountId
          ? await transaction.submitter.findUnique({
              where: { id: dto.accountId },
            })
          : await transaction.submitter.findFirst({
              where: { name: accountName },
              orderBy: { createdAt: 'asc' },
            });
        if (submitter) {
          if (submitter.status !== 'ACTIVE') {
            throw new BadRequestException('选择的下单人已停用');
          }
        } else {
          submitter = await transaction.submitter.create({
            data: {
              name: accountName,
              nickname: accountName,
            },
          });
          await transaction.auditLog.create({
            data: {
              actorAdminId: admin.id,
              source: 'ADMIN_WEB',
              action: 'ORDER_SUBMITTER_AUTO_CREATED',
              entityType: 'Submitter',
              entityId: submitter.id,
              afterData: { platformId, accountName },
            },
          });
        }

        const saleAmount = new Prisma.Decimal(
          dto.saleAmount ?? existing.saleAmount,
        );
        const submitterSettlementAmount = new Prisma.Decimal(
          dto.submitterSettlementAmount ?? existing.submitterSettlementAmount,
        );
        const requestedReceivableStatus = normalizeOrderSettlementStatus(
          dto.receivableStatus,
        );
        const requestedSubmitterSettlementStatus =
          normalizeOrderSettlementStatus(dto.submitterSettlementStatus);
        const customerReceivedAmount = this.amountForManualStatus(
          requestedReceivableStatus,
          dto.customerReceivedAmount,
          existing.customerReceivedAmount,
          saleAmount,
          {
            targetChanged: dto.saleAmount !== undefined,
            currentStatus: existing.receivableStatus,
          },
        );
        const submitterPaidAmount = this.amountForManualStatus(
          requestedSubmitterSettlementStatus,
          dto.submitterPaidAmount,
          existing.submitterPaidAmount,
          submitterSettlementAmount,
          {
            targetChanged: dto.submitterSettlementAmount !== undefined,
            currentStatus: existing.submitterSettlementStatus,
          },
        );
        const receivableStatus =
          requestedReceivableStatus ??
          this.deriveSettlementStatus(saleAmount, customerReceivedAmount);
        const shipmentStatus =
          receivableStatus === SettlementStatus.PAID
            ? ShipmentStatus.DELIVERED
            : requestedShipmentStatus;
        const submitterSettlementStatus =
          requestedSubmitterSettlementStatus ??
          this.deriveSettlementStatus(
            submitterSettlementAmount,
            submitterPaidAmount,
          );

        const scanRebate = this.scanRebateData(dto, existing);
        const amountData = {
          ...existing,
          schemeId,
          categoryId,
          fundingType,
          receivableStatus,
          saleAmount,
          customerReceivedAmount,
          orderAmount: new Prisma.Decimal(
            dto.orderAmount ?? existing.orderAmount,
          ),
          submitterSettlementAmount,
          submitterPaidAmount,
          paymentDiscountAmount: new Prisma.Decimal(
            dto.paymentDiscountAmount ?? existing.paymentDiscountAmount,
          ),
          platformRebateAmount: scanRebate.platformRebateAmount,
          shippingCostAmount: new Prisma.Decimal(
            dto.shippingCostAmount ?? existing.shippingCostAmount,
          ),
          serviceFeeAmount: new Prisma.Decimal(
            dto.serviceFeeAmount ?? existing.serviceFeeAmount,
          ),
          otherIncomeAmount: new Prisma.Decimal(
            dto.otherIncomeAmount ?? existing.otherIncomeAmount,
          ),
          otherCostAmount: new Prisma.Decimal(
            dto.otherCostAmount ?? existing.otherCostAmount,
          ),
          profitAdjustment: new Prisma.Decimal(
            dto.profitAdjustment ?? existing.profitAdjustment,
          ),
        };
        const profit = this.profitDataFromSnapshot(amountData);
        const existingCustomData =
          existing.customData &&
          typeof existing.customData === 'object' &&
          !Array.isArray(existing.customData)
            ? { ...(existing.customData as Record<string, unknown>) }
            : {};
        if (fundingTypeOther)
          existingCustomData.fundingTypeOther = fundingTypeOther;
        else delete existingCustomData.fundingTypeOther;
        if (dto.amountFormulas !== undefined) {
          const formulas = normalizeAmountFormulas(dto.amountFormulas);
          const current =
            existingCustomData.amountFormulas &&
            typeof existingCustomData.amountFormulas === 'object' &&
            !Array.isArray(existingCustomData.amountFormulas)
              ? {
                  ...(existingCustomData.amountFormulas as Record<
                    string,
                    string
                  >),
                }
              : {};
          for (const [key, formula] of Object.entries(formulas ?? {})) {
            if (formula) current[key] = formula;
            else delete current[key];
          }
          if (Object.keys(current).length)
            existingCustomData.amountFormulas = current;
          else delete existingCustomData.amountFormulas;
        }

        const order = await transaction.order.update({
          where: { id },
          data: {
            submitterId: submitter.id,
            platformId,
            categoryId,
            schemeId,
            orderedAt: dto.orderedAt ? this.date(dto.orderedAt) : undefined,
            productNameSnapshot: productName,
            schemeNameSnapshot:
              dto.schemeName === undefined
                ? existing.schemeNameSnapshot
                : (this.clean(dto.schemeName) ?? scheme?.name ?? null),
            submitterWechatNickname:
              dto.wechatNickname === undefined
                ? existing.submitterWechatNickname
                : this.clean(dto.wechatNickname),
            rebateScanned: scanRebate.rebateScanned,
            platformOrderNo:
              dto.platformOrderNo === undefined
                ? existing.platformOrderNo
                : this.clean(dto.platformOrderNo),
            inboundTrackingNo,
            dispatchStatus,
            purchaseAddress:
              dto.purchaseAddress === undefined
                ? existing.purchaseAddress
                : this.clean(dto.purchaseAddress),
            receiverName:
              dto.receiverName === undefined
                ? existing.receiverName
                : this.clean(dto.receiverName),
            textColor:
              dto.textColor === undefined
                ? existing.textColor
                : (dto.textColor?.toUpperCase() ?? null),
            fundingType,
            shipmentStatus,
            receivableStatus,
            submitterSettlementStatus,
            orderAmount: amountData.orderAmount,
            paymentDiscountAmount: amountData.paymentDiscountAmount,
            submitterSettlementAmount,
            scanAmount: scanRebate.scanAmount,
            platformRebateAmount: amountData.platformRebateAmount,
            saleAmount,
            customerReceivedAmount,
            submitterPaidAmount,
            shippingCostAmount: amountData.shippingCostAmount,
            serviceFeeAmount: amountData.serviceFeeAmount,
            otherIncomeAmount: amountData.otherIncomeAmount,
            otherCostAmount: amountData.otherCostAmount,
            expectedProfit: profit.expectedProfit,
            settledProfit: profit.settledProfit,
            profitAdjustment: amountData.profitAdjustment,
            profitAdjustmentReason:
              dto.profitAdjustmentReason === undefined
                ? existing.profitAdjustmentReason
                : this.clean(dto.profitAdjustmentReason),
            notes:
              dto.notes === undefined ? existing.notes : this.clean(dto.notes),
            customData: Object.keys(existingCustomData).length
              ? (existingCustomData as Prisma.InputJsonValue)
              : Prisma.JsonNull,
          },
        });

        if (dto.shipmentTrackingNo !== undefined) {
          if (shipmentTrackingNo) {
            const existingShipment = await transaction.shipment.findUnique({
              where: { trackingNo: shipmentTrackingNo },
            });
            const shipment = existingShipment
              ? await transaction.shipment.update({
                  where: { id: existingShipment.id },
                  data: {
                    status: shipmentStatus,
                    shippedAt: this.hasBeenShipped(shipmentStatus)
                      ? (existingShipment.shippedAt ?? new Date())
                      : null,
                  },
                })
              : await transaction.shipment.create({
                  data: {
                    trackingNo: shipmentTrackingNo,
                    status: shipmentStatus,
                    shippedAt: this.hasBeenShipped(shipmentStatus)
                      ? new Date()
                      : null,
                  },
                });
            await transaction.shipmentOrder.upsert({
              where: { orderId: id },
              update: { shipmentId: shipment.id },
              create: { orderId: id, shipmentId: shipment.id },
            });
          } else {
            await transaction.shipmentOrder.deleteMany({
              where: { orderId: id },
            });
          }
        } else if (
          (dto.shipmentStatus !== undefined ||
            receivableStatus === SettlementStatus.PAID) &&
          existing.shipmentLink
        ) {
          await transaction.shipment.update({
            where: { id: existing.shipmentLink.shipment.id },
            data: {
              status: shipmentStatus,
              shippedAt: this.hasBeenShipped(shipmentStatus)
                ? (existing.shipmentLink.shipment.shippedAt ?? new Date())
                : null,
            },
          });
        }

        await transaction.auditLog.create({
          data: {
            actorAdminId: admin.id,
            source: 'ADMIN_WEB',
            action: 'ORDER_UPDATED',
            entityType: 'Order',
            entityId: id,
            beforeData: {
              platformId: existing.platformId,
              submitterId: existing.submitterId,
              categoryId: existing.categoryId,
              orderedAt: existing.orderedAt.toISOString(),
              productName: existing.productNameSnapshot,
              dispatchStatus: existing.dispatchStatus,
              inboundTrackingNo: existing.inboundTrackingNo,
              receiverName: existing.receiverName,
              textColor: existing.textColor,
              shipmentStatus: existing.shipmentStatus,
              shipmentTrackingNo:
                existing.shipmentLink?.shipment.trackingNo ?? null,
              receivableStatus: existing.receivableStatus,
              submitterSettlementStatus: existing.submitterSettlementStatus,
              orderAmount: existing.orderAmount.toString(),
              settledProfit: existing.settledProfit.toString(),
            },
            afterData: {
              platformId: order.platformId,
              submitterId: order.submitterId,
              categoryId: order.categoryId,
              orderedAt: order.orderedAt.toISOString(),
              productName: order.productNameSnapshot,
              dispatchStatus: order.dispatchStatus,
              inboundTrackingNo: order.inboundTrackingNo,
              receiverName: order.receiverName,
              textColor: order.textColor,
              shipmentStatus: order.shipmentStatus,
              shipmentTrackingNo:
                dto.shipmentTrackingNo === undefined
                  ? (existing.shipmentLink?.shipment.trackingNo ?? null)
                  : shipmentTrackingNo,
              receivableStatus: order.receivableStatus,
              submitterSettlementStatus: order.submitterSettlementStatus,
              orderAmount: order.orderAmount.toString(),
              settledProfit: order.settledProfit.toString(),
              reason: this.clean(dto.reason),
            },
          },
        });
        return order;
      });
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      ) {
        throw new ConflictException('该平台订单号已经存在');
      }
      throw error;
    }
  }

  async list(query: ListOrdersQueryDto) {
    const page = query.page ?? 1;
    const pageSize = query.pageSize ?? 50;
    const serialSort = query.serialSort ?? 'asc';
    const submitterOrderCountSort = query.submitterOrderCountSort;
    const includeOptions = query.includeOptions !== false;
    const includeSummary = query.includeSummary !== false;
    const keyword = this.clean(query.keyword);
    const platformIds = this.ids(query.platformIds);
    const submitterIds = this.ids(query.submitterIds);
    const categoryIds = this.ids(query.categoryIds);
    const schemeIds = this.ids(query.schemeIds);
    // 基础筛选（不包含状态类条件）：用于计算各状态快捷视图的数量徽标
    const baseFilters: Prisma.OrderWhereInput[] = [{ deletedAt: null }];
    // 状态类筛选：只影响当前列表结果，不参与状态计数
    const statusFilters: Prisma.OrderWhereInput[] = [];

    if (query.ungroupedOnly) {
      baseFilters.push({ archiveGroupId: null });
    }
    if (query.archiveGroupId) {
      baseFilters.push({ archiveGroupId: query.archiveGroupId });
    }

    // 关键词按空白拆成多个词：每个词内部对可搜索字段取「任一匹配」，
    // 词与词之间取「同时满足」。这样“订单号 商品 账号”可以组合检索，
    // 而单个词仍然保持原来的一次输入搜全部字段的体验。
    const keywordTerms = this.keywordTerms(keyword);
    for (const term of keywordTerms) {
      baseFilters.push({
        OR: [
          { productNameSnapshot: { contains: term, mode: 'insensitive' } },
          { schemeNameSnapshot: { contains: term, mode: 'insensitive' } },
          { platformOrderNo: { contains: term, mode: 'insensitive' } },
          { inboundTrackingNo: { contains: term, mode: 'insensitive' } },
          { purchaseAddress: { contains: term, mode: 'insensitive' } },
          { receiverName: { contains: term, mode: 'insensitive' } },
          { notes: { contains: term, mode: 'insensitive' } },
          { submitter: { name: { contains: term, mode: 'insensitive' } } },
          { submitter: { nickname: { contains: term, mode: 'insensitive' } } },
          { submitter: { code: { contains: term, mode: 'insensitive' } } },
          { customer: { name: { contains: term, mode: 'insensitive' } } },
          { customer: { nickname: { contains: term, mode: 'insensitive' } } },
          {
            shipmentLink: {
              shipment: {
                trackingNo: { contains: term, mode: 'insensitive' },
              },
            },
          },
        ],
      });
    }

    if (query.exceptionOnly) {
      statusFilters.push({
        OR: [
          { reviewStatus: ReviewStatus.REJECTED },
          { shipmentStatus: ShipmentStatus.EXCEPTION },
          { receivableStatus: SettlementStatus.EXCEPTION },
          { submitterSettlementStatus: SettlementStatus.EXCEPTION },
        ],
      });
    }

    if (query.reviewStatus)
      statusFilters.push({ reviewStatus: query.reviewStatus });
    if (query.shipmentStatus)
      statusFilters.push({ shipmentStatus: query.shipmentStatus });
    if (query.dispatchStatus)
      statusFilters.push({ dispatchStatus: query.dispatchStatus });
    if (query.textColor) {
      const textColor = query.textColor.toUpperCase();
      baseFilters.push({ textColor: textColor === 'NONE' ? null : textColor });
    }
    if (query.receivableStatus) {
      statusFilters.push({ receivableStatus: query.receivableStatus });
    }
    if (query.submitterSettlementStatus) {
      statusFilters.push({
        submitterSettlementStatus: query.submitterSettlementStatus,
      });
    }
    if (query.rebateScanned !== undefined) {
      statusFilters.push({ rebateScanned: query.rebateScanned });
    }
    if (platformIds?.length)
      baseFilters.push({ platformId: { in: platformIds } });
    if (submitterIds?.length)
      baseFilters.push({ submitterId: { in: submitterIds } });
    if (categoryIds?.length)
      baseFilters.push({ categoryId: { in: categoryIds } });
    if (schemeIds?.length) {
      baseFilters.push({
        OR: [
          { schemeId: { in: schemeIds } },
          { shareForm: { is: { schemeId: { in: schemeIds } } } },
        ],
      });
    }
    if (query.orderedFrom || query.orderedTo) {
      baseFilters.push({
        orderedAt: {
          gte: query.orderedFrom ? this.date(query.orderedFrom) : undefined,
          lt: query.orderedTo
            ? new Date(
                this.date(query.orderedTo).getTime() + 24 * 60 * 60 * 1000,
              )
            : undefined,
        },
      });
    }

    // 不同筛选字段全部放进同一个 AND 组；同一字段的多选仍通过 in 表示任一选项匹配。
    const where: Prisma.OrderWhereInput = {
      AND: [...baseFilters, ...statusFilters],
    };
    // 状态计数在基础筛选范围内统计，保证标签数字与筛选器联动
    const baseWhere: Prisma.OrderWhereInput = { AND: baseFilters };

    const totalRequest = includeSummary
      ? this.prisma.order.aggregate({
          where,
          _count: { _all: true },
          _sum: {
            submitterSettlementAmount: true,
            settledProfit: true,
            saleAmount: true,
          },
        })
      : this.prisma.order.count({ where });
    const optionsRequest = includeOptions
      ? Promise.all([
          this.prisma.platform.findMany({
            orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
            select: { id: true, name: true },
          }),
          this.prisma.category.findMany({
            orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
            select: { id: true, name: true },
          }),
          this.prisma.orderScheme.findMany({
            orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
            select: { id: true, name: true },
          }),
          this.prisma.submitter.findMany({
            orderBy: { name: 'asc' },
            select: { id: true, code: true, name: true },
          }),
          this.prisma.fundingMethod.findMany({
            orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
            select: { code: true, name: true, enabled: true },
          }),
          this.prisma.customFieldDefinition.findMany({
            where: { scope: CustomFieldScope.ORDER, enabled: true },
            orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
            select: {
              id: true,
              key: true,
              label: true,
              type: true,
              showInTable: true,
              filterable: true,
              sortOrder: true,
            },
          }),
        ]).then(
          ([
            platforms,
            categories,
            schemes,
            submitters,
            fundingMethods,
            customFields,
          ]) => ({
            platforms,
            categories,
            schemes,
            submitters,
            fundingMethods,
            customFields,
            orderTableFields: orderTableFieldOptions(),
          }),
        )
      : Promise.resolve(null);

    const serialItemsRequest = submitterOrderCountSort
      ? Promise.resolve(null)
      : this.prisma.order.findMany({
          where,
          orderBy: [{ serialNo: serialSort }, { createdAt: serialSort }],
          skip: (page - 1) * pageSize,
          take: pageSize,
          select: ORDER_LIST_SELECT,
        });
    const submitterGroupsRequest = submitterOrderCountSort
      ? this.prisma.order.groupBy({
          by: ['submitterId'],
          where,
          _count: { _all: true },
        })
      : Promise.resolve(null);
    const [
      serialItems,
      totalResult,
      pendingReviewCount,
      optionsResult,
      submitterGroups,
    ] = await Promise.all([
      serialItemsRequest,
      totalRequest,
      this.prisma.order.count({
        where: { AND: [baseWhere, { reviewStatus: ReviewStatus.PENDING }] },
      }),
      optionsRequest,
      submitterGroupsRequest,
    ]);
    // 各状态快捷视图的数量：在基础筛选范围内分别统计，供标签徽标展示
    const [
      allCount,
      shippedUnpaidCount,
      receivedNotPaidCount,
      settledCount,
      exceptionCount,
    ] = await Promise.all([
      this.prisma.order.count({ where: baseWhere }),
      this.prisma.order.count({
        where: {
          AND: [
            baseWhere,
            { shipmentStatus: ShipmentStatus.SHIPPED },
            { receivableStatus: SettlementStatus.UNPAID },
          ],
        },
      }),
      this.prisma.order.count({
        where: {
          AND: [
            baseWhere,
            { receivableStatus: SettlementStatus.PAID },
            { submitterSettlementStatus: SettlementStatus.UNPAID },
          ],
        },
      }),
      this.prisma.order.count({
        where: {
          AND: [
            baseWhere,
            { receivableStatus: SettlementStatus.PAID },
            { submitterSettlementStatus: SettlementStatus.PAID },
          ],
        },
      }),
      this.prisma.order.count({
        where: {
          AND: [
            baseWhere,
            {
              OR: [
                { reviewStatus: ReviewStatus.REJECTED },
                { shipmentStatus: ShipmentStatus.EXCEPTION },
                { receivableStatus: SettlementStatus.EXCEPTION },
                { submitterSettlementStatus: SettlementStatus.EXCEPTION },
              ],
            },
          ],
        },
      }),
    ]);
    type OrderListRow = Prisma.OrderGetPayload<{
      select: typeof ORDER_LIST_SELECT;
    }> & { submitterOrderCount?: number };
    let items = (serialItems ?? []) as OrderListRow[];
    if (submitterGroups) {
      const rankedGroups = [...submitterGroups].sort((left, right) => {
        const countDifference = left._count._all - right._count._all;
        if (countDifference !== 0) {
          return submitterOrderCountSort === 'asc'
            ? countDifference
            : -countDifference;
        }
        return left.submitterId.localeCompare(right.submitterId);
      });
      let remainingOffset = (page - 1) * pageSize;
      let remainingTake = pageSize;
      const pageGroups: Array<{
        submitterId: string;
        skip: number;
        take: number;
        count: number;
      }> = [];
      for (const group of rankedGroups) {
        const count = group._count._all;
        if (remainingOffset >= count) {
          remainingOffset -= count;
          continue;
        }
        const take = Math.min(count - remainingOffset, remainingTake);
        pageGroups.push({
          submitterId: group.submitterId,
          skip: remainingOffset,
          take,
          count,
        });
        remainingTake -= take;
        remainingOffset = 0;
        if (remainingTake <= 0) break;
      }
      const groupedItems = await Promise.all(
        pageGroups.map(async (group) => {
          const groupItems = await this.prisma.order.findMany({
            where: {
              AND: [where, { submitterId: group.submitterId }],
            },
            orderBy: [{ serialNo: serialSort }, { createdAt: serialSort }],
            skip: group.skip,
            take: group.take,
            select: ORDER_LIST_SELECT,
          });
          return groupItems.map((order) => ({
            ...order,
            submitterOrderCount: group.count,
          }));
        }),
      );
      items = groupedItems.flat();
    }
    const total =
      typeof totalResult === 'number' ? totalResult : totalResult._count._all;
    const summaryResult =
      typeof totalResult === 'number' ? null : totalResult._sum;

    const editLogs = items.length
      ? await this.prisma.auditLog.findMany({
          where: {
            entityType: 'Order',
            entityId: { in: items.map((order) => order.id) },
            action: 'ORDER_UPDATED',
          },
          orderBy: { createdAt: 'desc' },
          select: { entityId: true, afterData: true, createdAt: true },
        })
      : [];
    const editReasonHistory = new Map<
      string,
      Array<{ reason: string; createdAt: string }>
    >();
    for (const log of editLogs) {
      const reason = this.auditReason(log.afterData);
      if (!reason) continue;
      const history = editReasonHistory.get(log.entityId) ?? [];
      history.push({ reason, createdAt: log.createdAt.toISOString() });
      editReasonHistory.set(log.entityId, history);
    }

    const changeLogs = items.length
      ? await this.prisma.auditLog.findMany({
          where: {
            entityType: 'Order',
            entityId: { in: items.map((order) => order.id) },
            action: {
              in: [
                'ORDER_CREATED',
                'ORDER_UPDATED',
                'ORDER_PROGRESS_UPDATED',
                'ORDER_APPROVED',
                'ORDER_REJECTED',
                'ORDER_REVERTED_TO_PENDING',
                'ORDER_TEXT_COLOR_UPDATED',
                'ORDER_DELETED',
                'ORDER_SUBMITTED',
                'ORDER_DELETED_BY_SUBMITTER',
              ],
            },
          },
          orderBy: { createdAt: 'desc' },
          select: {
            entityId: true,
            action: true,
            beforeData: true,
            afterData: true,
            createdAt: true,
          },
        })
      : [];
    const changeHistoryMap = new Map<
      string,
      Array<{
        time: string;
        action: string;
        reason: string | null;
        changes: Array<{ field: string; from: string; to: string }>;
      }>
    >();
    for (const log of changeLogs) {
      const history = changeHistoryMap.get(log.entityId) ?? [];
      history.push(...this.changeHistoryFromLogs([log]));
      changeHistoryMap.set(log.entityId, history);
    }

    return {
      items: items.map((order) => ({
        ...order,
        editReasonHistory: editReasonHistory.get(order.id) ?? [],
        changeHistory: changeHistoryMap.get(order.id) ?? [],
        customerRemainingAmount: Prisma.Decimal.max(
          0,
          order.saleAmount.minus(order.customerReceivedAmount),
        ),
        submitterRemainingAmount: Prisma.Decimal.max(
          0,
          order.submitterSettlementAmount.minus(order.submitterPaidAmount),
        ),
      })),
      pagination: {
        page,
        pageSize,
        total,
        pageCount: Math.ceil(total / pageSize),
      },
      summary: {
        submitterSettlementAmount:
          summaryResult?.submitterSettlementAmount?.toString() ?? '0',
        settledProfit: summaryResult?.settledProfit?.toString() ?? '0',
        saleAmount: summaryResult?.saleAmount?.toString() ?? '0',
      },
      quickCounts: {
        pendingReview: pendingReviewCount,
        all: allCount,
        shippedUnpaid: shippedUnpaidCount,
        receivedNotPaid: receivedNotPaidCount,
        settled: settledCount,
        exception: exceptionCount,
      },
      options: optionsResult,
    };
  }

  async clearEditReasons(id: string, admin: AuthenticatedAdmin) {
    const existing = await this.prisma.order.findFirst({
      where: { id, deletedAt: null },
      select: { id: true, serialNo: true },
    });
    if (!existing) throw new NotFoundException('订单不存在或已经删除');

    return this.prisma.$transaction(async (transaction) => {
      const logs = await transaction.auditLog.findMany({
        where: {
          entityType: 'Order',
          entityId: id,
          action: 'ORDER_UPDATED',
        },
        select: { id: true, afterData: true },
      });
      let clearedCount = 0;
      for (const log of logs) {
        if (!this.auditReason(log.afterData)) continue;
        const afterData = {
          ...(log.afterData as Prisma.JsonObject),
        } as Record<string, Prisma.JsonValue>;
        delete afterData.reason;
        await transaction.auditLog.update({
          where: { id: log.id },
          data: { afterData: afterData as Prisma.InputJsonValue },
        });
        clearedCount += 1;
      }
      await transaction.auditLog.create({
        data: {
          actorAdminId: admin.id,
          source: 'ADMIN_WEB',
          action: 'ORDER_EDIT_REASONS_CLEARED',
          entityType: 'Order',
          entityId: id,
          afterData: { clearedCount },
        },
      });
      return { id: existing.id, serialNo: existing.serialNo, clearedCount };
    });
  }

  async remove(id: string, admin: AuthenticatedAdmin) {
    const existing = await this.prisma.order.findFirst({
      where: { id, deletedAt: null },
      select: {
        id: true,
        serialNo: true,
        reviewStatus: true,
        platformOrderNo: true,
        productNameSnapshot: true,
        deletedAt: true,
      },
    });
    if (!existing) throw new NotFoundException('订单不存在或已经删除');

    return this.prisma.$transaction(async (transaction) => {
      const deletedAt = new Date();
      const order = await transaction.order.update({
        where: { id },
        data: { deletedAt },
        select: { id: true, serialNo: true, deletedAt: true },
      });
      await transaction.auditLog.create({
        data: {
          actorAdminId: admin.id,
          source: 'ADMIN_WEB',
          action: 'ORDER_DELETED',
          entityType: 'Order',
          entityId: id,
          beforeData: {
            serialNo: existing.serialNo,
            reviewStatus: existing.reviewStatus,
            platformOrderNo: existing.platformOrderNo,
            productName: existing.productNameSnapshot,
            deletedAt: existing.deletedAt,
          },
          afterData: {
            serialNo: order.serialNo,
            deletedAt: order.deletedAt?.toISOString(),
          },
        },
      });
      this.publishOrdersChanged([order.id]);
      return order;
    });
  }

  async review(id: string, dto: ReviewOrderDto, admin: AuthenticatedAdmin) {
    if (
      dto.status !== ReviewStatus.APPROVED &&
      dto.status !== ReviewStatus.REJECTED
    ) {
      throw new BadRequestException('审核状态只能是通过或驳回');
    }
    const existing = await this.prisma.order.findFirst({
      where: { id, deletedAt: null },
    });
    if (!existing) throw new NotFoundException('订单不存在');
    if (existing.reviewStatus === dto.status) return existing;
    if (existing.reviewStatus === ReviewStatus.APPROVED) {
      throw new ConflictException('已确认订单不能重复审核');
    }

    return this.prisma.$transaction(async (transaction) => {
      const profit =
        dto.status === ReviewStatus.APPROVED
          ? await this.profitData(transaction, existing)
          : null;
      const order = await transaction.order.update({
        where: { id },
        data: {
          reviewStatus: dto.status,
          approvedAt: dto.status === ReviewStatus.APPROVED ? new Date() : null,
          approvedById: dto.status === ReviewStatus.APPROVED ? admin.id : null,
          // 重新确认后清除「已退回」标记
          revertedAt: null,
          profitRuleId: profit?.profitRuleId,
          profitRuleVersion: profit?.profitRuleVersion,
          profitRuleSnapshot: profit?.profitRuleSnapshot,
          expectedProfit: profit?.expectedProfit,
          settledProfit: profit?.settledProfit,
          notes: dto.reason
            ? [existing.notes, `审核说明：${dto.reason.trim()}`]
                .filter(Boolean)
                .join('\n')
            : undefined,
        },
      });
      await transaction.auditLog.create({
        data: {
          actorAdminId: admin.id,
          source: 'ADMIN_WEB',
          action:
            dto.status === ReviewStatus.APPROVED
              ? 'ORDER_APPROVED'
              : 'ORDER_REJECTED',
          entityType: 'Order',
          entityId: id,
          beforeData: { reviewStatus: existing.reviewStatus },
          afterData: {
            reviewStatus: order.reviewStatus,
            reason: this.clean(dto.reason),
            profitRuleId: order.profitRuleId,
            profitRuleVersion: order.profitRuleVersion,
            expectedProfit: order.expectedProfit.toString(),
          },
        },
      });
      this.publishOrdersChanged([order.id]);
      return order;
    });
  }

  /**
   * 管理员误点「通过」后，把订单退回待确认，让下单人可以重新修改。
   * 已经发生回款或结算的订单不能退回，否则账目与统计会对不上。
   */
  async revertToPending(
    id: string,
    dto: RevertOrderDto,
    admin: AuthenticatedAdmin,
  ) {
    const existing = await this.prisma.order.findFirst({
      where: { id, deletedAt: null },
    });
    if (!existing) throw new NotFoundException('订单不存在');
    if (existing.reviewStatus !== ReviewStatus.APPROVED) {
      throw new ConflictException('只有已确认的订单才能退回待确认');
    }
    if (
      existing.receivableStatus === SettlementStatus.PAID ||
      existing.submitterSettlementStatus === SettlementStatus.PAID
    ) {
      throw new ConflictException(
        '订单已完成回款或结算，不能退回待确认，请先撤销相关回款与结算',
      );
    }

    return this.prisma.$transaction(async (transaction) => {
      const order = await transaction.order.update({
        where: { id },
        data: {
          reviewStatus: ReviewStatus.PENDING,
          approvedAt: null,
          approvedById: null,
          revertedAt: new Date(),
          // 退回后利润按最新规则重新计算，先清空旧快照与统计值
          profitRuleId: null,
          profitRuleVersion: null,
          profitRuleSnapshot: Prisma.DbNull,
          expectedProfit: new Prisma.Decimal(0),
          settledProfit: new Prisma.Decimal(0),
          notes: dto.reason
            ? [existing.notes, `退回说明：${dto.reason.trim()}`]
                .filter(Boolean)
                .join('\n')
            : undefined,
        },
      });
      await transaction.auditLog.create({
        data: {
          actorAdminId: admin.id,
          source: 'ADMIN_WEB',
          action: 'ORDER_REVERTED_TO_PENDING',
          entityType: 'Order',
          entityId: id,
          beforeData: {
            reviewStatus: existing.reviewStatus,
            approvedAt: existing.approvedAt?.toISOString() ?? null,
            expectedProfit: existing.expectedProfit.toString(),
            settledProfit: existing.settledProfit.toString(),
          },
          afterData: {
            reviewStatus: order.reviewStatus,
            revertedAt: order.revertedAt?.toISOString() ?? null,
            reason: this.clean(dto.reason),
          },
        },
      });
      return order;
    });
  }

  async updateProgress(
    id: string,
    dto: UpdateOrderProgressDto,
    admin: AuthenticatedAdmin,
  ) {
    const existing = await this.prisma.order.findFirst({
      where: { id, deletedAt: null },
      include: {
        shipmentLink: {
          include: {
            shipment: {
              select: { id: true, trackingNo: true, shippedAt: true },
            },
          },
        },
      },
    });
    if (!existing) throw new NotFoundException('订单不存在');
    if (existing.reviewStatus !== ReviewStatus.APPROVED) {
      throw new ConflictException(
        this.isTextColorOnlyUpdate(dto)
          ? '订单审核确认后才能修改颜色'
          : '订单审核确认后才能更新寄件和回款状态',
      );
    }
    if (this.isTextColorOnlyUpdate(dto)) {
      const textColor = dto.textColor?.toUpperCase() ?? null;
      return this.prisma.$transaction(async (transaction) => {
        const order = await transaction.order.update({
          where: { id },
          data: { textColor },
        });
        await transaction.auditLog.create({
          data: {
            actorAdminId: admin.id,
            source: 'ADMIN_WEB',
            action: 'ORDER_TEXT_COLOR_UPDATED',
            entityType: 'Order',
            entityId: id,
            beforeData: { textColor: existing.textColor },
            afterData: {
              textColor: order.textColor,
              reason: this.clean(dto.reason),
            },
          },
        });
        return order;
      });
    }

    const saleAmount = new Prisma.Decimal(
      dto.saleAmount ?? existing.saleAmount,
    );
    const orderAmount = new Prisma.Decimal(
      dto.orderAmount ?? existing.orderAmount,
    );
    const inboundTrackingNo =
      dto.inboundTrackingNo === undefined
        ? undefined
        : this.clean(dto.inboundTrackingNo);
    const savedInboundTrackingNo =
      inboundTrackingNo === undefined
        ? existing.inboundTrackingNo
        : inboundTrackingNo;
    const dispatchStatus =
      dto.dispatchStatus ??
      (dto.inboundTrackingNo !== undefined && savedInboundTrackingNo
        ? DispatchStatus.SHIPPED
        : existing.dispatchStatus);
    const receiverName =
      dto.receiverName === undefined ? undefined : this.clean(dto.receiverName);
    const shipmentTrackingNo =
      dto.shipmentTrackingNo === undefined
        ? undefined
        : this.clean(dto.shipmentTrackingNo);
    const purchaseAddress =
      dto.purchaseAddress === undefined
        ? undefined
        : this.clean(dto.purchaseAddress);
    const textColor =
      dto.textColor === undefined
        ? undefined
        : (dto.textColor?.toUpperCase() ?? null);
    const submitterSettlementAmount = new Prisma.Decimal(
      dto.submitterSettlementAmount ?? existing.submitterSettlementAmount,
    );
    const requestedReceivableStatus = normalizeOrderSettlementStatus(
      dto.receivableStatus,
    );
    const requestedSubmitterSettlementStatus = normalizeOrderSettlementStatus(
      dto.submitterSettlementStatus,
    );
    const receivableChanged =
      dto.saleAmount !== undefined ||
      dto.customerReceivedAmount !== undefined ||
      dto.receivableStatus !== undefined;
    const submitterSettlementChanged =
      dto.submitterSettlementAmount !== undefined ||
      dto.submitterPaidAmount !== undefined ||
      dto.submitterSettlementStatus !== undefined;
    const customerReceivedAmount = this.amountForManualStatus(
      requestedReceivableStatus,
      dto.customerReceivedAmount,
      existing.customerReceivedAmount,
      saleAmount,
      {
        targetChanged: dto.saleAmount !== undefined,
        currentStatus: existing.receivableStatus,
      },
    );
    const submitterPaidAmount = this.amountForManualStatus(
      requestedSubmitterSettlementStatus,
      dto.submitterPaidAmount,
      existing.submitterPaidAmount,
      submitterSettlementAmount,
      {
        targetChanged: dto.submitterSettlementAmount !== undefined,
        currentStatus: existing.submitterSettlementStatus,
      },
    );
    const receivableStatus =
      requestedReceivableStatus ??
      (receivableChanged
        ? this.deriveSettlementStatus(saleAmount, customerReceivedAmount)
        : existing.receivableStatus);
    const shipmentStatus =
      receivableStatus === SettlementStatus.PAID &&
      (receivableChanged || dto.shipmentStatus !== undefined)
        ? ShipmentStatus.DELIVERED
        : dto.shipmentStatus;
    const savedShipmentStatus = shipmentStatus ?? existing.shipmentStatus;
    const submitterSettlementStatus =
      requestedSubmitterSettlementStatus ??
      (submitterSettlementChanged
        ? this.deriveSettlementStatus(
            submitterSettlementAmount,
            submitterPaidAmount,
          )
        : existing.submitterSettlementStatus);
    const profit = this.profitDataFromSnapshot({
      ...existing,
      saleAmount,
      orderAmount,
      customerReceivedAmount,
      submitterSettlementAmount,
      submitterPaidAmount,
      receivableStatus,
    });
    const customData =
      existing.customData &&
      typeof existing.customData === 'object' &&
      !Array.isArray(existing.customData)
        ? { ...(existing.customData as Record<string, unknown>) }
        : {};
    if (dto.amountFormulas !== undefined) {
      const formulas = normalizeAmountFormulas(dto.amountFormulas);
      const current =
        customData.amountFormulas &&
        typeof customData.amountFormulas === 'object' &&
        !Array.isArray(customData.amountFormulas)
          ? { ...(customData.amountFormulas as Record<string, string>) }
          : {};
      for (const [key, formula] of Object.entries(formulas ?? {})) {
        if (formula) current[key] = formula;
        else delete current[key];
      }
      if (Object.keys(current).length) customData.amountFormulas = current;
      else delete customData.amountFormulas;
    }

    return this.prisma.$transaction(async (transaction) => {
      const order = await transaction.order.update({
        where: { id },
        data: {
          shipmentStatus,
          dispatchStatus,
          saleAmount,
          ...(dto.orderAmount !== undefined ? { orderAmount } : {}),
          ...(inboundTrackingNo !== undefined ? { inboundTrackingNo } : {}),
          ...(purchaseAddress !== undefined ? { purchaseAddress } : {}),
          ...(receiverName !== undefined ? { receiverName } : {}),
          ...(textColor !== undefined ? { textColor } : {}),
          customerReceivedAmount,
          receivableStatus,
          submitterSettlementAmount,
          submitterPaidAmount,
          submitterSettlementStatus,
          expectedProfit: profit.expectedProfit,
          settledProfit: profit.settledProfit,
          ...(dto.amountFormulas !== undefined
            ? {
                customData: Object.keys(customData).length
                  ? (customData as Prisma.InputJsonValue)
                  : Prisma.JsonNull,
              }
            : {}),
        },
      });
      if (dto.shipmentTrackingNo !== undefined) {
        if (shipmentTrackingNo) {
          const existingShipment = await transaction.shipment.findUnique({
            where: { trackingNo: shipmentTrackingNo },
          });
          const shipment = existingShipment
            ? await transaction.shipment.update({
                where: { id: existingShipment.id },
                data: {
                  status: savedShipmentStatus,
                  shippedAt: this.hasBeenShipped(savedShipmentStatus)
                    ? (existingShipment.shippedAt ?? new Date())
                    : null,
                },
              })
            : await transaction.shipment.create({
                data: {
                  trackingNo: shipmentTrackingNo,
                  status: savedShipmentStatus,
                  shippedAt: this.hasBeenShipped(savedShipmentStatus)
                    ? new Date()
                    : null,
                },
              });
          await transaction.shipmentOrder.upsert({
            where: { orderId: id },
            update: { shipmentId: shipment.id },
            create: { orderId: id, shipmentId: shipment.id },
          });
        } else {
          await transaction.shipmentOrder.deleteMany({
            where: { orderId: id },
          });
        }
      } else if (shipmentStatus !== undefined && existing.shipmentLink) {
        await transaction.shipment.update({
          where: { id: existing.shipmentLink.shipment.id },
          data: {
            status: shipmentStatus,
            shippedAt: this.hasBeenShipped(shipmentStatus)
              ? (existing.shipmentLink.shipment.shippedAt ?? new Date())
              : null,
          },
        });
      }
      await transaction.auditLog.create({
        data: {
          actorAdminId: admin.id,
          source: 'ADMIN_WEB',
          action: 'ORDER_PROGRESS_UPDATED',
          entityType: 'Order',
          entityId: id,
          beforeData: {
            shipmentStatus: existing.shipmentStatus,
            dispatchStatus: existing.dispatchStatus,
            receiverName: existing.receiverName,
            textColor: existing.textColor,
            shipmentTrackingNo:
              existing.shipmentLink?.shipment.trackingNo ?? null,
            orderAmount: existing.orderAmount.toString(),
            inboundTrackingNo: existing.inboundTrackingNo,
            purchaseAddress: existing.purchaseAddress,
            saleAmount: existing.saleAmount.toString(),
            customerReceivedAmount: existing.customerReceivedAmount.toString(),
            receivableStatus: existing.receivableStatus,
            submitterSettlementAmount:
              existing.submitterSettlementAmount.toString(),
            submitterPaidAmount: existing.submitterPaidAmount.toString(),
            submitterSettlementStatus: existing.submitterSettlementStatus,
            settledProfit: existing.settledProfit.toString(),
          },
          afterData: {
            shipmentStatus: order.shipmentStatus,
            dispatchStatus: order.dispatchStatus,
            receiverName: order.receiverName,
            textColor: order.textColor,
            shipmentTrackingNo:
              dto.shipmentTrackingNo === undefined
                ? (existing.shipmentLink?.shipment.trackingNo ?? null)
                : shipmentTrackingNo,
            orderAmount: order.orderAmount.toString(),
            inboundTrackingNo: order.inboundTrackingNo,
            purchaseAddress: order.purchaseAddress,
            saleAmount: order.saleAmount.toString(),
            customerReceivedAmount: order.customerReceivedAmount.toString(),
            receivableStatus: order.receivableStatus,
            submitterSettlementAmount:
              order.submitterSettlementAmount.toString(),
            submitterPaidAmount: order.submitterPaidAmount.toString(),
            submitterSettlementStatus: order.submitterSettlementStatus,
            settledProfit: order.settledProfit.toString(),
            reason: this.clean(dto.reason),
          },
        },
      });
      this.publishOrdersChanged([order.id]);
      return order;
    });
  }

  async dashboard() {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Shanghai',
      year: 'numeric',
      month: '2-digit',
    }).formatToParts(new Date());
    const year = Number(parts.find((part) => part.type === 'year')?.value);
    const month = Number(parts.find((part) => part.type === 'month')?.value);
    const start = new Date(
      `${year}-${String(month).padStart(2, '0')}-01T00:00:00+08:00`,
    );
    const nextYear = month === 12 ? year + 1 : year;
    const nextMonth = month === 12 ? 1 : month + 1;
    const end = new Date(
      `${nextYear}-${String(nextMonth).padStart(2, '0')}-01T00:00:00+08:00`,
    );
    const activeWhere: Prisma.OrderWhereInput = {
      deletedAt: null,
      reviewStatus: ReviewStatus.APPROVED,
    };

    const [
      monthAggregate,
      totalAggregate,
      pendingReview,
      notShipped,
      unpaidReceipt,
      unpaidPayout,
      receivedNotPaid,
      recent,
    ] = await Promise.all([
      this.prisma.order.aggregate({
        where: { ...activeWhere, orderedAt: { gte: start, lt: end } },
        _sum: { orderAmount: true, settledProfit: true },
      }),
      this.prisma.order.aggregate({
        where: activeWhere,
        _sum: {
          saleAmount: true,
          customerReceivedAmount: true,
          submitterSettlementAmount: true,
          submitterPaidAmount: true,
        },
      }),
      this.prisma.order.count({
        where: { deletedAt: null, reviewStatus: ReviewStatus.PENDING },
      }),
      this.prisma.order.count({
        where: { ...activeWhere, shipmentStatus: 'NOT_SHIPPED' },
      }),
      this.prisma.order.count({
        where: {
          ...activeWhere,
          receivableStatus: {
            in: [SettlementStatus.UNPAID, SettlementStatus.PARTIAL],
          },
        },
      }),
      this.prisma.order.count({
        where: {
          ...activeWhere,
          submitterSettlementStatus: {
            in: [SettlementStatus.UNPAID, SettlementStatus.PARTIAL],
          },
        },
      }),
      this.prisma.order.count({
        where: {
          ...activeWhere,
          receivableStatus: SettlementStatus.PAID,
          submitterSettlementStatus: {
            in: [SettlementStatus.UNPAID, SettlementStatus.PARTIAL],
          },
        },
      }),
      this.prisma.order.findMany({
        where: { deletedAt: null },
        orderBy: { updatedAt: 'desc' },
        take: 8,
        select: {
          id: true,
          serialNo: true,
          orderedAt: true,
          productNameSnapshot: true,
          reviewStatus: true,
          receivableStatus: true,
          submitterSettlementStatus: true,
          settledProfit: true,
          platform: { select: { name: true } },
          submitter: { select: { name: true } },
        },
      }),
    ]);

    return {
      metrics: {
        monthOrderAmount: monthAggregate._sum.orderAmount ?? 0,
        customerOutstandingAmount: Prisma.Decimal.max(
          0,
          (totalAggregate._sum.saleAmount ?? new Prisma.Decimal(0)).minus(
            totalAggregate._sum.customerReceivedAmount ?? 0,
          ),
        ),
        submitterOutstandingAmount: Prisma.Decimal.max(
          0,
          (
            totalAggregate._sum.submitterSettlementAmount ??
            new Prisma.Decimal(0)
          ).minus(totalAggregate._sum.submitterPaidAmount ?? 0),
        ),
        monthSettledProfit: monthAggregate._sum.settledProfit ?? 0,
      },
      queues: {
        pendingReview,
        notShipped,
        unpaidReceipt,
        unpaidPayout,
        receivedNotPaid,
      },
      recent,
    };
  }
}
