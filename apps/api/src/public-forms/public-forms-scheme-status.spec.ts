import { ConfigService } from '@nestjs/config';
import { ShareFormStatus } from '@prisma/client';
import type { PrismaService } from '../prisma/prisma.service';
import { createAdminEventsStub } from '../realtime/admin-events.stub';
import { DEFAULT_SHARE_FORM_FIELD_CONFIG } from '../schemes/share-form-config';
import { createNotificationsStub } from './notifications.stub';
import { PublicFormsService } from './public-forms.service';

const identity = {
  id: 'identity-1',
  displayCode: 'WX-TEST',
  submitterId: 'submitter-1',
};

const createService = (
  schemeEnabled: boolean,
  shareStatus: ShareFormStatus = ShareFormStatus.ACTIVE,
) => {
  const prisma = {
    shareForm: {
      findUnique: jest.fn(async () => ({
        id: 'form-1',
        title: '测试方案',
        description: null,
        fieldConfig: DEFAULT_SHARE_FORM_FIELD_CONFIG,
        allowEditBeforeApproval: true,
        allowDeleteBeforeApproval: true,
        status: shareStatus,
        startsAt: null,
        expiresAt: null,
        submissionLimit: null,
        scheme: {
          id: 'scheme-1',
          name: '测试方案',
          productName: '测试内容',
          productNameHtml: null,
          description: null,
          defaultValues: null,
          enabled: schemeEnabled,
          category: null,
        },
      })),
    },
    platform: {
      findMany: jest.fn(async () => []),
    },
    category: {
      findMany: jest.fn(async () => []),
    },
    fundingMethod: {
      findMany: jest.fn(async () => []),
      findFirst: jest.fn(async () => null),
    },
    externalIdentity: {
      findUnique: jest.fn(async () => ({
        id: identity.id,
        code: 'WX-TEST',
        name: '测试下单人',
        nickname: '测试下单人',
        payoutMethods: [],
      })),
    },
  };
  return new PublicFormsService(
    prisma as unknown as PrismaService,
    {} as ConfigService,
    createNotificationsStub(),
    createAdminEventsStub(),
  );
};

describe('PublicFormsService scheme status', () => {
  it('opens an active share link when the scheme is disabled', async () => {
    const service = createService(false);

    const result = await service.describe('token-1', identity);

    expect(result.form.canSubmit).toBe(false);
    expect(result.form.scheme.name).toBe('测试方案');
  });

  it('blocks new orders when the scheme is disabled', async () => {
    const service = createService(false);

    await expect(
      service.createOrder('token-1', identity, {} as never, {}),
    ).rejects.toThrow('当前已关闭登记，暂不能提交新报单');
  });

  it('blocks batch orders when the scheme is disabled', async () => {
    const service = createService(false);

    await expect(
      service.createBatch(
        'token-1',
        identity,
        { items: [] } as never,
        {},
      ),
    ).rejects.toThrow('当前已关闭登记，暂不能提交新报单');
  });

  it('blocks opening the link when the share status is not active', async () => {
    const service = createService(true, ShareFormStatus.PAUSED);

    await expect(service.describe('token-1', identity)).rejects.toThrow(
      '该方案链接当前已关闭',
    );
  });

  it('reopens the same link after the share status returns to active', async () => {
    let currentStatus: ShareFormStatus = ShareFormStatus.PAUSED;
    const service = createService(true, currentStatus);
    const prisma = (service as unknown as {
      prisma: {
        shareForm: { findUnique: jest.Mock };
      };
    }).prisma;
    prisma.shareForm.findUnique.mockImplementation(async () => ({
      id: 'form-1',
      title: '测试方案',
      description: null,
      fieldConfig: DEFAULT_SHARE_FORM_FIELD_CONFIG,
      allowEditBeforeApproval: true,
      allowDeleteBeforeApproval: true,
      status: currentStatus,
      startsAt: null,
      expiresAt: null,
      submissionLimit: null,
      scheme: {
        id: 'scheme-1',
        name: '测试方案',
        productName: '测试内容',
        productNameHtml: null,
        description: null,
        defaultValues: null,
        enabled: true,
        category: null,
      },
    }));

    await expect(service.describe('token-1', identity)).rejects.toThrow(
      '该方案链接当前已关闭',
    );

    currentStatus = ShareFormStatus.ACTIVE;
    await expect(service.describe('token-1', identity)).resolves.toMatchObject({
      form: {
        canSubmit: true,
        scheme: { name: '测试方案' },
      },
    });
  });
});
