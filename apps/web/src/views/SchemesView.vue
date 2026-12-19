<script setup lang="ts">
import { Link, Plus, Refresh } from '@element-plus/icons-vue';
import { ElMessage, ElMessageBox } from 'element-plus';
import QRCode from 'qrcode';
import { onBeforeUnmount, onMounted, reactive, ref } from 'vue';
import { useRouter } from 'vue-router';
import { getApiErrorMessage } from '../lib/api-error';
import { http } from '../lib/http';
import { isRowCapableField } from '../lib/share-form-fields';
import { resolveThemeColor } from '../lib/theme-color';
import FieldNoteColorPopover from '../components/FieldNoteColorPopover.vue';
import RichTextEditor from '../components/RichTextEditor.vue';

type FieldKey =
  | 'wechatNickname'
  | 'platformId'
  | 'categoryId'
  | 'productName'
  | 'orderedAt'
  | 'platformOrderNo'
  | 'dispatchStatus'
  | 'inboundTrackingNo'
  | 'purchaseAddress'
  | 'receiverName'
  | 'fundingType'
  | 'orderAmount'
  | 'paymentDiscountAmount'
  | 'rebateScanned'
  | 'submitterSettlementAmount'
  | 'notes';

interface FieldConfig {
  schemaVersion: 1;
  fields: Record<
    FieldKey,
    {
      visible: boolean;
      editable: boolean;
      required: boolean;
      batchScope: 'SHARED' | 'ROW';
      note?: string;
      noteColor?: string;
    }
  >;
  settlementAmount: {
    mode: 'FREE' | 'PRESET' | 'FIXED' | 'ADMIN_ONLY';
    fixedAmount?: number;
    options: number[];
  };
}

interface Scheme {
  id: string;
  code: string;
  name: string;
  productName: string;
  productNameHtml: string | null;
  productOptions: string[];
  description: string | null;
  enabled: boolean;
  sortOrder: number;
  createdAt: string;
  _count: { orders: number; profitRules: number };
  shareForm: {
    id: string;
    publicToken: string;
    status: string;
    title: string;
    description: string | null;
    fieldConfig: FieldConfig;
    allowEditBeforeApproval: boolean;
    allowDeleteBeforeApproval: boolean;
    startsAt: string | null;
    expiresAt: string | null;
    submissionLimit: number | null;
    _count: { orders: number };
  } | null;
  pendingOrderCount?: number;
  approvedOrderCount?: number;
}

const fieldLabels: Record<FieldKey, string> = {
  wechatNickname: '下单人',
  platformId: '平台',
  categoryId: '品类',
  productName: '商品/方案*数量',
  orderedAt: '下单日期',
  platformOrderNo: '平台订单号',
  dispatchStatus: '发货状态',
  inboundTrackingNo: '平台运单号',
  purchaseAddress: '下单地址',
  receiverName: '收货佬',
  fundingType: '支付方式',
  orderAmount: '下单金额',
  paymentDiscountAmount: '支付优惠',
  rebateScanned: '扫码返利',
  submitterSettlementAmount: '结算金额',
  notes: '备注',
};

const fieldDescriptions: Record<FieldKey, string> = {
  wechatNickname: '公开页填写微信昵称，对应订单列表“下单人”',
  platformId: '选择本次订单所属平台',
  categoryId: '下单人选择本次实际报单的品类，未填写可由管理员补充',
  productName: '下单人填写本次实际商品、方案和数量，支持多行',
  orderedAt: '订单实际下单日期',
  platformOrderNo: '平台生成的订单编号',
  dispatchStatus: '未发货、已发货、部分发货、已签收或已取消',
  inboundTrackingNo: '平台发货后的物流单号',
  purchaseAddress: '下单时填写的收货地址',
  receiverName: '订单对应的收货佬，默认仅后台可见',
  fundingType: '自己付、代付或其他',
  orderAmount: '订单实际支付金额',
  paymentDiscountAmount: '支付优惠金额',
  rebateScanned: '公开页选择是否扫码，金额由后台核对',
  submitterSettlementAmount: '给下单人的结算金额',
  notes: '下单人补充说明',
};

type FieldMode = 'HIDDEN' | 'READ_ONLY' | 'EDITABLE';
const fieldModes: Array<{ value: FieldMode; label: string }> = [
  { value: 'HIDDEN', label: '隐藏' },
  { value: 'READ_ONLY', label: '只读' },
  { value: 'EDITABLE', label: '可填写' },
];
// 提示颜色必须是后端认可的 #RRGGBB 格式，不能用 CSS 变量。
const DEFAULT_FIELD_NOTE_COLOR = '#667085';
const isValidNoteColor = (value: unknown): value is string =>
  typeof value === 'string' && /^#[0-9a-fA-F]{6}$/.test(value);
const fixedRequiredFields = new Set<FieldKey>(['wechatNickname', 'platformId']);
const fieldBatchScopeOptions: Array<{ value: 'SHARED' | 'ROW'; label: string }> = [
  { value: 'SHARED', label: '整批统一' },
  { value: 'ROW', label: '逐行填写' },
];

const fieldMode = (key: FieldKey): FieldMode => {
  const rule = shareForm.fieldConfig.fields[key];
  if (!rule.visible) return 'HIDDEN';
  return rule.editable ? 'EDITABLE' : 'READ_ONLY';
};

const fieldModeText = (key: FieldKey) => {
  if (fixedRequiredFields.has(key)) return '系统必填';
  const mode = fieldMode(key);
  if (mode === 'HIDDEN') return '公开页隐藏';
  if (mode === 'READ_ONLY') return '仅供查看';
  return shareForm.fieldConfig.fields[key].required ? '下单人必填' : '下单人选填';
};

const setFieldMode = (key: FieldKey, mode: FieldMode) => {
  if (fixedRequiredFields.has(key)) return;
  const rule = shareForm.fieldConfig.fields[key];
  if (mode === 'HIDDEN') {
    Object.assign(rule, { visible: false, editable: false, required: false });
  } else if (mode === 'READ_ONLY') {
    Object.assign(rule, { visible: true, editable: false, required: false });
  } else {
    Object.assign(rule, { visible: true, editable: true });
  }
};

const toggleFieldRequired = (key: FieldKey) => {
  if (fixedRequiredFields.has(key)) return;
  const rule = shareForm.fieldConfig.fields[key];
  if (!rule.visible || !rule.editable) return;
  rule.required = !rule.required;
};

const setFieldBatchScope = (key: FieldKey, scope: 'SHARED' | 'ROW') => {
  const rule = shareForm.fieldConfig.fields[key];
  if (scope === 'ROW' && !isRowCapableField(key)) return;
  rule.batchScope = scope;
};

const fieldBatchScopeText = (key: FieldKey) => {
  if (!isRowCapableField(key)) return '整批统一填写';
  return shareForm.fieldConfig.fields[key].batchScope === 'ROW' ? '逐行填写' : '整批统一填写';
};

const defaultFieldConfig: FieldConfig = {
  schemaVersion: 1,
  fields: {
    wechatNickname: {
      visible: true,
      editable: true,
      required: true,
      batchScope: 'SHARED',
    },
    platformId: {
      visible: true,
      editable: true,
      required: true,
      batchScope: 'SHARED',
    },
    categoryId: {
      visible: true,
      editable: true,
      required: false,
      batchScope: 'SHARED',
    },
    productName: {
      visible: true,
      editable: true,
      required: false,
      batchScope: 'SHARED',
    },
    orderedAt: {
      visible: true,
      editable: true,
      required: true,
      batchScope: 'SHARED',
    },
    platformOrderNo: {
      visible: true,
      editable: true,
      required: true,
      batchScope: 'ROW',
    },
    dispatchStatus: {
      visible: false,
      editable: false,
      required: false,
      batchScope: 'SHARED',
    },
    inboundTrackingNo: {
      visible: true,
      editable: true,
      required: false,
      batchScope: 'ROW',
    },
    purchaseAddress: {
      visible: true,
      editable: true,
      required: false,
      batchScope: 'ROW',
    },
    receiverName: {
      visible: false,
      editable: false,
      required: false,
      batchScope: 'SHARED',
    },
    fundingType: {
      visible: false,
      editable: false,
      required: false,
      batchScope: 'SHARED',
    },
    orderAmount: {
      visible: true,
      editable: true,
      required: true,
      batchScope: 'ROW',
    },
    paymentDiscountAmount: {
      visible: false,
      editable: false,
      required: false,
      batchScope: 'ROW',
    },
    rebateScanned: {
      visible: true,
      editable: true,
      required: false,
      batchScope: 'SHARED',
    },
    submitterSettlementAmount: {
      visible: true,
      editable: true,
      required: false,
      batchScope: 'ROW',
    },
    notes: {
      visible: true,
      editable: true,
      required: false,
      batchScope: 'ROW',
    },
  },
  settlementAmount: { mode: 'FREE', options: [] },
};

const clone = <T,>(value: T): T => JSON.parse(JSON.stringify(value)) as T;
const normalizeFieldConfig = (value: FieldConfig | null | undefined): FieldConfig => {
  const normalized = clone(defaultFieldConfig);
  const source = value as Partial<FieldConfig> | null | undefined;
  (Object.keys(normalized.fields) as FieldKey[]).forEach((key) => {
    const rule = source?.fields?.[key];
    if (rule && typeof rule.visible === 'boolean' && typeof rule.required === 'boolean') {
      normalized.fields[key] = {
        visible: rule.visible,
        editable: typeof rule.editable === 'boolean' ? rule.editable : rule.visible,
        required: rule.required,
        batchScope:
          rule.batchScope === 'ROW' && isRowCapableField(key)
            ? 'ROW'
            : rule.batchScope === 'SHARED'
              ? 'SHARED'
              : normalized.fields[key].batchScope,
        note: typeof rule.note === 'string' ? rule.note : '',
        noteColor: isValidNoteColor(rule.noteColor)
          ? rule.noteColor.toUpperCase()
          : DEFAULT_FIELD_NOTE_COLOR,
      };
    }
  });
  if (source?.settlementAmount) {
    normalized.settlementAmount = {
      ...normalized.settlementAmount,
      ...source.settlementAmount,
      options: Array.isArray(source.settlementAmount.options)
        ? [...source.settlementAmount.options]
        : [],
    };
  }
  // 预设/固定金额模式下整批只有一个结算金额，不允许逐行填写。
  if (normalized.settlementAmount.mode !== 'FREE') {
    normalized.fields.submitterSettlementAmount.batchScope = 'SHARED';
  }
  return normalized;
};
const loading = ref(false);
const saving = ref(false);
const items = ref<Scheme[]>([]);
const schemeDialog = ref(false);
const shareDialog = ref(false);
const qrDialog = ref(false);
const qrDataUrl = ref('');
const qrLink = ref('');
const editingSchemeId = ref<string | null>(null);
const activeSchemeId = ref('');
const amountOptionsText = ref('');
const schemeDescriptionPlain = ref('');
const expandedSchemeIds = ref(new Set<string>());
const DEFAULT_SHARE_TITLE = '在线报单系统';
const router = useRouter();

const schemeForm = reactive({
  code: '',
  name: '',
  productName: '',
  productNameHtml: '',
  productOptions: [] as string[],
  description: '',
  enabled: true,
  shareFormStatus: 'ACTIVE',
  shareTitle: DEFAULT_SHARE_TITLE,
});

const shareForm = reactive<{
  status: string;
  title: string;
  description: string;
  productOptions: string[];
  allowEditBeforeApproval: boolean;
  allowDeleteBeforeApproval: boolean;
  startsAt: string;
  expiresAt: string;
  submissionLimit: number | undefined;
  fieldConfig: FieldConfig;
}>({
  status: 'DRAFT',
  title: DEFAULT_SHARE_TITLE,
  description: '',
  productOptions: [],
  allowEditBeforeApproval: true,
  allowDeleteBeforeApproval: false,
  startsAt: '',
  expiresAt: '',
  submissionLimit: undefined,
  fieldConfig: clone(defaultFieldConfig),
});

const statusLabels: Record<string, string> = {
  DRAFT: '链接停用',
  ACTIVE: '链接启用',
  PAUSED: '链接停用',
  EXPIRED: '链接停用',
};
const statusTypes: Record<string, 'success' | 'info'> = {
  DRAFT: 'info',
  ACTIVE: 'success',
  PAUSED: 'info',
  EXPIRED: 'info',
};

const publicLink = (token: string) => `${window.location.origin}/form/${token}`;

const richTextTagPattern = /<\/?(?:p|div|br|strong|b|em|i|u|span|font)\b/i;
const escapeHtml = (value: string) =>
  value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
const editorHtml = (value: string) =>
  richTextTagPattern.test(value) ? value : escapeHtml(value).replace(/\r?\n/g, '<br>');

const load = async (showLoading = true) => {
  if (showLoading) loading.value = true;
  try {
    const schemeResponse = await http.get<{ items: Scheme[] }>('/admin/schemes');
    items.value = schemeResponse.data.items;
  } catch (error) {
    if (showLoading) ElMessage.error(getApiErrorMessage(error, '方案列表加载失败'));
  } finally {
    if (showLoading) loading.value = false;
  }
};

let autoRefreshTimer: number | undefined;
let silentRefreshPending = false;
const refreshSilently = async () => {
  if (
    document.hidden ||
    loading.value ||
    silentRefreshPending ||
    schemeDialog.value ||
    shareDialog.value ||
    qrDialog.value
  ) {
    return;
  }
  silentRefreshPending = true;
  try {
    await load(false);
  } finally {
    silentRefreshPending = false;
  }
};
const refreshWhenVisible = () => {
  if (!document.hidden) void refreshSilently();
};

const openScheme = (item?: Scheme) => {
  editingSchemeId.value = item?.id ?? null;
  schemeDescriptionPlain.value = '';
  Object.assign(schemeForm, {
    code: item?.code ?? '',
    name: item?.name ?? '',
    productName: item?.productName ?? '',
    productNameHtml: item ? (item.productNameHtml ?? editorHtml(item.productName)) : '',
    productOptions: item?.productOptions ?? [],
    description: editorHtml(item?.description ?? ''),
    enabled: item?.enabled ?? true,
    shareFormStatus: 'ACTIVE',
    shareTitle: item ? '' : DEFAULT_SHARE_TITLE,
  });
  schemeDialog.value = true;
};

const saveScheme = async () => {
  if (!schemeForm.name.trim() || !schemeForm.productName.trim()) {
    ElMessage.warning('请填写方案名称和方案内容');
    return;
  }
  if (schemeForm.productName.length > 5_000) {
    ElMessage.warning('方案内容不能超过 5000 字');
    return;
  }
  if (schemeDescriptionPlain.value.length > 5_000) {
    ElMessage.warning('方案说明不能超过 5000 字');
    return;
  }
  saving.value = true;
  try {
    const payload = {
      ...schemeForm,
      code: schemeForm.code || undefined,
      productOptions: schemeForm.productOptions,
    };
    if (editingSchemeId.value) {
      const { shareFormStatus: _status, shareTitle: _title, ...updatePayload } = payload;
      await http.patch(`/admin/schemes/${editingSchemeId.value}`, {
        ...updatePayload,
      });
    } else {
      await http.post('/admin/schemes', payload);
    }
    schemeDialog.value = false;
    ElMessage.success(editingSchemeId.value ? '方案已更新' : '方案和固定分享链接已创建');
    await load();
  } catch (error) {
    ElMessage.error(getApiErrorMessage(error, '方案保存失败'));
  } finally {
    saving.value = false;
  }
};

const schemeCreatedDate = (value: string) =>
  new Intl.DateTimeFormat('zh-CN', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date(value));

const schemeContentText = (value: string) => value.replace(/\s+/g, ' ').trim();
const schemeContentCharacters = (value: string) => Array.from(schemeContentText(value));
const schemeHasMoreContent = (value: string) => schemeContentCharacters(value).length > 100;
const isSchemeExpanded = (id: string) => expandedSchemeIds.value.has(id);
const schemeContentPreview = (value: string) => {
  const characters = schemeContentCharacters(value);
  return characters.length > 100 ? `${characters.slice(0, 100).join('')}…` : characters.join('');
};
const toggleSchemeContent = (id: string) => {
  const next = new Set(expandedSchemeIds.value);
  if (next.has(id)) next.delete(id);
  else next.add(id);
  expandedSchemeIds.value = next;
};

const openShare = (item: Scheme) => {
  if (!item.shareForm) return;
  activeSchemeId.value = item.id;
  Object.assign(shareForm, {
    status: item.shareForm.status,
    title: item.shareForm.title || DEFAULT_SHARE_TITLE,
    description: editorHtml(item.shareForm.description ?? ''),
    productOptions: Array.isArray(item.productOptions) ? [...item.productOptions] : [],
    allowEditBeforeApproval: item.shareForm.allowEditBeforeApproval,
    allowDeleteBeforeApproval: item.shareForm.allowDeleteBeforeApproval,
    startsAt: item.shareForm.startsAt ?? '',
    expiresAt: item.shareForm.expiresAt ?? '',
    submissionLimit: item.shareForm.submissionLimit ?? undefined,
    fieldConfig: normalizeFieldConfig(item.shareForm.fieldConfig),
  });
  amountOptionsText.value = shareForm.fieldConfig.settlementAmount.options.join(', ');
  shareDialog.value = true;
};

const saveShare = async () => {
  const productOptions = [
    ...new Set(
      shareForm.productOptions.map((option) => String(option ?? '').trim()).filter(Boolean),
    ),
  ];
  shareForm.productOptions = productOptions;
  (Object.keys(shareForm.fieldConfig.fields) as FieldKey[]).forEach((key) => {
    const rule = shareForm.fieldConfig.fields[key];
    if (!rule.visible) {
      rule.editable = false;
      rule.required = false;
    } else if (!rule.editable) {
      rule.required = false;
    }
    // 提示颜色只接受 #RRGGBB，非法值统一回落到默认色，避免保存被后端拒绝。
    if (!isValidNoteColor(rule.noteColor)) {
      rule.noteColor = DEFAULT_FIELD_NOTE_COLOR;
    } else {
      rule.noteColor = rule.noteColor.toUpperCase();
    }
  });
  const mode = shareForm.fieldConfig.settlementAmount.mode;
  if (mode === 'PRESET') {
    shareForm.fieldConfig.settlementAmount.options = [
      ...new Set(
        amountOptionsText.value
          .split(/[，,\s]+/)
          .map(Number)
          .filter((value) => Number.isFinite(value) && value >= 0),
      ),
    ];
    if (!shareForm.fieldConfig.settlementAmount.options.length) {
      ElMessage.warning('预设金额模式至少填写一个金额');
      return;
    }
  } else {
    shareForm.fieldConfig.settlementAmount.options = [];
  }
  if (
    mode === 'FIXED' &&
    (shareForm.fieldConfig.settlementAmount.fixedAmount === undefined ||
      shareForm.fieldConfig.settlementAmount.fixedAmount < 0)
  ) {
    ElMessage.warning('请填写固定回款金额');
    return;
  }

  saving.value = true;
  try {
    await http.patch(`/admin/schemes/${activeSchemeId.value}/share-form`, {
      ...shareForm,
      productOptions,
      startsAt: shareForm.startsAt || null,
      expiresAt: shareForm.expiresAt || null,
      submissionLimit: shareForm.submissionLimit || null,
    });
    shareDialog.value = false;
    ElMessage.success('分享页配置已保存');
    await load();
  } catch (error) {
    ElMessage.error(getApiErrorMessage(error, '分享页配置保存失败'));
  } finally {
    saving.value = false;
  }
};

const openPendingOrders = (item: Scheme) => {
  if (!item.pendingOrderCount) {
    ElMessage.info('这个方案暂时没有待确认报单');
    return;
  }
  void router.push({
    path: '/admin/orders',
    query: { view: 'pending', schemeId: item.id },
  });
};

const shareSchemeLink = async (item: Scheme) => {
  if (!item.shareForm) return;
  await navigator.clipboard.writeText(
    `【${item.name}】\n${publicLink(item.shareForm.publicToken)}`,
  );
  ElMessage.success('方案标题和分享链接已复制，可直接发到微信');
};

const showQr = async (item: Scheme) => {
  if (!item.shareForm) return;
  qrLink.value = publicLink(item.shareForm.publicToken);
  try {
    qrDataUrl.value = await QRCode.toDataURL(qrLink.value, {
      width: 320,
      margin: 2,
      color: {
        dark: resolveThemeColor('--app-text-strong'),
        light: resolveThemeColor('--app-surface-card', '#ffffff'),
      },
    });
    qrDialog.value = true;
  } catch {
    ElMessage.error('二维码生成失败，请稍后重试');
  }
};

const copyQrLink = async () => {
  await navigator.clipboard.writeText(qrLink.value);
  ElMessage.success('链接已复制');
};

const regenerate = async (item: Scheme) => {
  try {
    await ElMessageBox.confirm('重新生成后，旧分享链接和旧二维码会立即失效。', '重新生成链接', {
      type: 'warning',
    });
    await http.post(`/admin/schemes/${item.id}/share-form/regenerate-token`);
    ElMessage.success('已生成新链接');
    await load();
  } catch (error) {
    if (error === 'cancel' || error === 'close') return;
    ElMessage.error(getApiErrorMessage(error, '重新生成失败'));
  }
};

const removeScheme = async (item: Scheme) => {
  try {
    await ElMessageBox.confirm(`确定删除方案“${item.name}”吗？`, '删除方案', {
      type: 'warning',
    });
    await http.delete(`/admin/schemes/${item.id}`);
    ElMessage.success('方案已删除');
    await load();
  } catch (error) {
    if (error === 'cancel' || error === 'close') return;
    ElMessage.error(getApiErrorMessage(error, '删除失败'));
  }
};

onMounted(() => {
  void load();
  window.addEventListener('focus', refreshWhenVisible);
  document.addEventListener('visibilitychange', refreshWhenVisible);
  autoRefreshTimer = window.setInterval(() => void refreshSilently(), 15_000);
});

onBeforeUnmount(() => {
  window.removeEventListener('focus', refreshWhenVisible);
  document.removeEventListener('visibilitychange', refreshWhenVisible);
  if (autoRefreshTimer !== undefined) window.clearInterval(autoRefreshTimer);
});
</script>

<template>
  <div class="page-shell">
    <div class="page-heading">
      <div>
        <span class="page-kicker">ORDER SCHEMES</span>
        <h1>在线报单</h1>
        <p>每个方案一个固定链接和二维码；提交后先进入待确认，管理员确认后才进入正式订单。</p>
      </div>
      <div class="heading-actions">
        <el-button :icon="Refresh" :loading="loading" @click="load()">刷新</el-button>
        <el-button type="primary" :icon="Plus" @click="openScheme()">新建方案</el-button>
      </div>
    </div>

    <section class="surface-card scheme-intro">
      <el-icon class="scheme-intro-icon" size="26"><Link /></el-icon>
      <div>
        <strong>每方案独立分享</strong>
        <p>
          字段显示、下单人填写权限、必填、回款金额选项、确认前修改/删除、有效期和提交上限均可单独设置。
        </p>
      </div>
    </section>

    <section v-loading="loading" class="surface-card scheme-list">
      <div class="list-head">
        <strong>方案列表</strong><span>共 {{ items.length }} 个方案 · 按创建时间倒序</span>
      </div>
      <el-empty v-if="!items.length" description="还没有创建下单方案" :image-size="86"
        ><el-button type="primary" :icon="Plus" @click="openScheme()"
          >创建第一个方案</el-button
        ></el-empty
      >
      <template v-else>
        <el-table class="scheme-table" :data="items" stripe>
          <el-table-column label="方案" min-width="380">
            <template #default="{ row }">
              <div class="scheme-name">
                <div class="scheme-title-row">
                  <strong>{{ row.name }}</strong>
                  <time>{{ schemeCreatedDate(row.createdAt) }}</time>
                </div>
                <div
                  v-if="row.productName"
                  class="scheme-content-preview"
                  :class="{ 'is-expanded': isSchemeExpanded(row.id) }"
                >
                  {{
                    isSchemeExpanded(row.id)
                      ? schemeContentText(row.productName)
                      : schemeContentPreview(row.productName)
                  }}
                </div>
                <div class="scheme-meta-row">
                  <code>{{ row.code }}</code>
                  <button
                    v-if="schemeHasMoreContent(row.productName)"
                    type="button"
                    class="scheme-content-toggle"
                    @click="toggleSchemeContent(row.id)"
                  >
                    {{ isSchemeExpanded(row.id) ? '收起' : '展开全文' }}
                  </button>
                </div>
              </div>
            </template>
          </el-table-column>
          <el-table-column label="报单状态" width="110"
            ><template #default="{ row }"
              ><el-tag :type="row.enabled ? 'success' : 'info'">{{
                row.enabled ? '开启报单' : '关闭报单'
              }}</el-tag></template
            ></el-table-column
          >
          <el-table-column label="链接状态" width="112"
            ><template #default="{ row }"
              ><el-tag v-if="row.shareForm" :type="statusTypes[row.shareForm.status]">{{
                statusLabels[row.shareForm.status]
              }}</el-tag></template
            ></el-table-column
          >
          <el-table-column label="待确认 / 已入库" width="132">
            <template #default="{ row }">
              <span class="count-cell">
                <strong>{{ row.pendingOrderCount ?? 0 }}</strong>
                <span>/ {{ row.approvedOrderCount ?? 0 }}</span>
              </span>
            </template>
          </el-table-column>
          <el-table-column label="分享操作" min-width="260">
            <template #default="{ row }"
              ><el-button size="small" type="primary" plain @click="shareSchemeLink(row)"
                >分享链接</el-button
              ><el-button size="small" @click="showQr(row)">二维码</el-button
              ><el-button size="small" @click="openShare(row)">配置表单</el-button
              ><el-button
                v-if="row.pendingOrderCount"
                size="small"
                type="warning"
                plain
                @click="openPendingOrders(row)"
                >待确认 {{ row.pendingOrderCount }}</el-button
              ></template
            >
          </el-table-column>
          <el-table-column label="管理" width="210" align="center">
            <template #default="{ row }">
              <div class="scheme-manage-actions">
                <el-button
                  size="small"
                  text
                  class="scheme-manage-action scheme-manage-action--edit"
                  @click="openScheme(row)"
                >
                  <span class="scheme-manage-action-dot" />编辑
                </el-button>
                <el-button
                  size="small"
                  text
                  class="scheme-manage-action scheme-manage-action--link"
                  @click="regenerate(row)"
                >
                  <span class="scheme-manage-action-dot" />换链接
                </el-button>
                <el-button
                  size="small"
                  text
                  class="scheme-manage-action scheme-manage-action--delete"
                  @click="removeScheme(row)"
                >
                  <span class="scheme-manage-action-dot" />删除
                </el-button>
              </div>
            </template>
          </el-table-column>
        </el-table>
        <div class="scheme-mobile-list">
          <article v-for="row in items" :key="row.id" class="scheme-mobile-card">
            <header>
              <div class="scheme-name">
                <div class="scheme-title-row">
                  <strong>{{ row.name }}</strong>
                  <time>{{ schemeCreatedDate(row.createdAt) }}</time>
                </div>
                <div
                  v-if="row.productName"
                  class="scheme-content-preview"
                  :class="{ 'is-expanded': isSchemeExpanded(row.id) }"
                >
                  {{
                    isSchemeExpanded(row.id)
                      ? schemeContentText(row.productName)
                      : schemeContentPreview(row.productName)
                  }}
                </div>
                <div class="scheme-meta-row">
                  <code>{{ row.code }}</code>
                  <button
                    v-if="schemeHasMoreContent(row.productName)"
                    type="button"
                    class="scheme-content-toggle"
                    @click="toggleSchemeContent(row.id)"
                  >
                    {{ isSchemeExpanded(row.id) ? '收起' : '展开全文' }}
                  </button>
                </div>
              </div>
              <el-tag :type="row.enabled ? 'success' : 'info'" size="small">
                {{ row.enabled ? '开启报单' : '关闭报单' }}
              </el-tag>
            </header>

            <div class="scheme-mobile-stats">
              <div>
                <span>链接状态</span>
                <el-tag v-if="row.shareForm" :type="statusTypes[row.shareForm.status]" size="small">
                  {{ statusLabels[row.shareForm.status] }}
                </el-tag>
                <small v-else>未创建</small>
              </div>
              <button
                type="button"
                class="scheme-count-button"
                :disabled="!row.pendingOrderCount"
                @click="openPendingOrders(row)"
              >
                <span>待确认</span>
                <strong>{{ row.pendingOrderCount ?? 0 }}</strong>
              </button>
              <div>
                <span>已入库</span>
                <strong>{{ row.approvedOrderCount ?? 0 }}</strong>
              </div>
            </div>

            <div class="scheme-mobile-action-group">
              <strong>分享操作</strong>
              <div>
                <el-button
                  size="small"
                  type="primary"
                  plain
                  :disabled="!row.shareForm"
                  @click="shareSchemeLink(row)"
                >
                  分享链接
                </el-button>
                <el-button size="small" :disabled="!row.shareForm" @click="showQr(row)">
                  二维码
                </el-button>
                <el-button size="small" :disabled="!row.shareForm" @click="openShare(row)">
                  配置表单
                </el-button>
                <el-button
                  v-if="row.pendingOrderCount"
                  size="small"
                  type="warning"
                  plain
                  @click="openPendingOrders(row)"
                >
                  待确认 {{ row.pendingOrderCount }}
                </el-button>
              </div>
            </div>

            <footer class="scheme-mobile-management">
              <el-button
                size="small"
                text
                class="scheme-manage-action scheme-manage-action--edit"
                @click="openScheme(row)"
              >
                <span class="scheme-manage-action-dot" />编辑
              </el-button>
              <el-button
                size="small"
                text
                class="scheme-manage-action scheme-manage-action--link"
                :disabled="!row.shareForm"
                @click="regenerate(row)"
              >
                <span class="scheme-manage-action-dot" />换链接
              </el-button>
              <el-button
                size="small"
                text
                class="scheme-manage-action scheme-manage-action--delete"
                @click="removeScheme(row)"
              >
                <span class="scheme-manage-action-dot" />删除
              </el-button>
            </footer>
          </article>
        </div>
      </template>
    </section>

    <el-dialog
      v-model="schemeDialog"
      :title="editingSchemeId ? '编辑方案' : '新建下单方案'"
      width="min(650px, 95vw)"
    >
      <el-form :model="schemeForm" label-position="top" class="dialog-grid">
        <el-form-item label="方案名称" required
          ><el-input v-model="schemeForm.name" placeholder="例如：iPhone 16 方案 A"
        /></el-form-item>
        <el-form-item label="方案编码"
          ><el-input
            v-model="schemeForm.code"
            :disabled="Boolean(editingSchemeId)"
            placeholder="留空自动生成"
        /></el-form-item>
        <el-form-item label="方案内容" required class="span-two">
          <RichTextEditor
            v-model="schemeForm.productNameHtml"
            :max-length="5_000"
            :min-height="140"
            :max-height="360"
            placeholder="填写商品、数量及本方案内容，支持多行"
            @update:plain-text="schemeForm.productName = $event"
          />
        </el-form-item>
        <el-form-item label="报单状态">
          <el-switch
            v-model="schemeForm.enabled"
            inline-prompt
            active-text="开启"
            inactive-text="关闭"
          />
        </el-form-item>
        <template v-if="!editingSchemeId"
          ><el-form-item label="链接初始状态"
            ><el-select v-model="schemeForm.shareFormStatus"
              ><el-option label="链接启用" value="ACTIVE" /><el-option
                label="链接停用"
                value="DRAFT" /></el-select></el-form-item
          ><el-form-item label="分享页标题"
            ><el-input
              v-model="schemeForm.shareTitle"
              placeholder="默认：在线报单系统" /></el-form-item
        ></template>
        <el-form-item class="span-two scheme-description-form-item">
          <template #label>
            <div class="scheme-description-heading">
              <span class="scheme-description-mark">注</span>
              <div>
                <strong>方案说明</strong>
                <small>公开报单页按填写说明样式展示</small>
              </div>
            </div>
          </template>
          <RichTextEditor
            v-model="schemeForm.description"
            :max-length="5_000"
            :min-height="120"
            :max-height="300"
            placeholder="填写方案说明，可按需设置加粗、字号和文字颜色"
            @update:plain-text="schemeDescriptionPlain = $event"
          />
        </el-form-item>
      </el-form>
      <template #footer
        ><el-button @click="schemeDialog = false">取消</el-button
        ><el-button type="primary" :loading="saving" @click="saveScheme">保存</el-button></template
      >
    </el-dialog>

    <el-dialog v-model="shareDialog" class="share-config-dialog" width="min(920px, 96vw)" top="4vh">
      <template #header>
        <div class="share-dialog-heading">
          <span class="share-dialog-mark">报</span>
          <div class="share-dialog-copy">
            <strong>配置在线报单</strong>
            <small>设置公开链接、字段提示和订单字段权限</small>
          </div>
          <el-tag :type="statusTypes[shareForm.status]" effect="light" round>
            {{ statusLabels[shareForm.status] }}
          </el-tag>
        </div>
      </template>
      <el-form :model="shareForm" label-position="top" class="share-config-form">
        <section class="share-config-card basic-config-card">
          <div class="share-section-heading">
            <span class="share-section-step">01</span>
            <div>
              <strong>链接基础配置</strong>
              <small>控制公开状态、显示标题、有效时间和审核前权限</small>
            </div>
          </div>
          <div class="dialog-grid">
            <el-form-item label="链接状态"
              ><el-select v-model="shareForm.status"
                ><el-option label="链接启用" value="ACTIVE" /><el-option
                  label="链接停用"
                  value="PAUSED" /></el-select
            ></el-form-item>
            <el-form-item label="标题"
              ><el-input v-model="shareForm.title" placeholder="在线报单系统"
            /></el-form-item>
            <el-form-item label="开始时间"
              ><el-date-picker
                v-model="shareForm.startsAt"
                type="datetime"
                value-format="YYYY-MM-DDTHH:mm:ssZ"
                clearable
            /></el-form-item>
            <el-form-item label="结束时间"
              ><el-date-picker
                v-model="shareForm.expiresAt"
                type="datetime"
                value-format="YYYY-MM-DDTHH:mm:ssZ"
                clearable
            /></el-form-item>
            <el-form-item label="提交上限"
              ><el-input-number
                v-model="shareForm.submissionLimit"
                :min="1"
                :precision="0"
                :controls="false"
                placeholder="不限制"
            /></el-form-item>
            <el-form-item label="审核前权限" class="permission-form-item">
              <div class="switch-stack">
                <div class="permission-option">
                  <div>
                    <strong>允许修改</strong>
                    <small>管理员确认前可以调整已提交内容</small>
                  </div>
                  <el-switch v-model="shareForm.allowEditBeforeApproval" />
                </div>
                <div class="permission-option">
                  <div>
                    <strong>允许删除</strong>
                    <small>管理员确认前可以删除本人报单</small>
                  </div>
                  <el-switch v-model="shareForm.allowDeleteBeforeApproval" />
                </div>
              </div>
            </el-form-item>
          </div>
        </section>

        <div class="config-title">
          <strong>订单列表分类与填写权限</strong
          ><span>分类标题与订单列表保持一致；每张卡片可设置隐藏、只读、可填写和是否必填。</span>
        </div>
        <div class="field-grid">
          <section
            v-for="(label, key) in fieldLabels"
            :key="key"
            class="card-choice field-permission-card"
            :class="{
              'is-selected': shareForm.fieldConfig.fields[key].visible,
              'is-product-field': key === 'productName',
            }"
          >
            <div class="field-card-heading">
              <span class="field-card-copy">
                <strong>{{ label }}</strong>
                <small>{{ fieldDescriptions[key] }}</small>
              </span>
              <span class="field-mode-badge">{{ fieldModeText(key) }}</span>
            </div>
            <div class="field-mode-options" role="radiogroup" :aria-label="`${label}公开权限`">
              <button
                v-for="mode in fieldModes"
                :key="mode.value"
                type="button"
                class="field-mode-choice"
                :class="{ 'is-selected': fieldMode(key) === mode.value }"
                :disabled="fixedRequiredFields.has(key) && mode.value !== 'EDITABLE'"
                :aria-checked="fieldMode(key) === mode.value"
                role="radio"
                @click="setFieldMode(key, mode.value)"
              >
                {{ mode.label }}
              </button>
            </div>
            <button
              type="button"
              class="field-required-toggle"
              :class="{ 'is-selected': shareForm.fieldConfig.fields[key].required }"
              :disabled="
                fixedRequiredFields.has(key) ||
                !shareForm.fieldConfig.fields[key].visible ||
                !shareForm.fieldConfig.fields[key].editable
              "
              @click="toggleFieldRequired(key)"
            >
              {{ shareForm.fieldConfig.fields[key].required ? '必填' : '选填' }}
            </button>
            <div
              v-if="isRowCapableField(key)"
              class="field-batch-scope-options"
              role="radiogroup"
              :aria-label="`${label}批量填写范围`"
            >
              <button
                v-for="option in fieldBatchScopeOptions"
                :key="option.value"
                type="button"
                class="field-batch-scope-choice"
                :class="{
                  'is-selected': shareForm.fieldConfig.fields[key].batchScope === option.value,
                }"
                :disabled="
                  !shareForm.fieldConfig.fields[key].visible ||
                  !shareForm.fieldConfig.fields[key].editable
                "
                :aria-checked="shareForm.fieldConfig.fields[key].batchScope === option.value"
                role="radio"
                @click="setFieldBatchScope(key, option.value)"
              >
                {{ option.label }}
              </button>
            </div>
            <div v-else class="field-batch-scope-hint">
              批量报单时{{ fieldBatchScopeText(key) }}
            </div>
            <div v-if="shareForm.fieldConfig.fields[key].visible" class="field-note-editor">
              <span>项下提示</span>
              <el-input
                v-model="shareForm.fieldConfig.fields[key].note"
                size="small"
                maxlength="200"
                placeholder="填写给下单人的提示，可留空"
              />
              <FieldNoteColorPopover
                v-model="shareForm.fieldConfig.fields[key].noteColor"
                :default-color="DEFAULT_FIELD_NOTE_COLOR"
              />
            </div>
            <div
              v-if="key === 'productName' && shareForm.fieldConfig.fields[key].visible"
              class="product-option-editor"
            >
              <div class="product-option-heading">
                <div>
                  <strong>报单商品选项</strong>
                  <small>报单人直接点选，未添加时保持手工填写</small>
                </div>
                <span>{{
                  shareForm.productOptions.length
                    ? `已添加 ${shareForm.productOptions.length} 项`
                    : '未设置选项'
                }}</span>
              </div>
              <el-select
                v-model="shareForm.productOptions"
                multiple
                filterable
                allow-create
                default-first-option
                :reserve-keyword="false"
                placeholder="输入商品名称后回车添加，例如：iPhone 16 128G * 1"
              />
              <p>
                添加后，公开报单页会一行展示一个选项，并固定保留“其他”供报单人单行填写；清空后恢复原有手工填写。
              </p>
            </div>
          </section>
        </div>

        <div class="config-title">
          <strong>结算金额填写方式</strong><span>下单人填写后仍需管理员确认。</span>
        </div>
        <div class="amount-config">
          <el-radio-group v-model="shareForm.fieldConfig.settlementAmount.mode"
            ><el-radio-button value="FREE">自由填写</el-radio-button
            ><el-radio-button value="PRESET">预设选项</el-radio-button
            ><el-radio-button value="FIXED">固定金额</el-radio-button
            ><el-radio-button value="ADMIN_ONLY">仅后台填写</el-radio-button></el-radio-group
          >
          <el-input
            v-if="shareForm.fieldConfig.settlementAmount.mode === 'PRESET'"
            v-model="amountOptionsText"
            placeholder="例如：100, 120, 150"
          />
          <el-input-number
            v-if="shareForm.fieldConfig.settlementAmount.mode === 'FIXED'"
            v-model="shareForm.fieldConfig.settlementAmount.fixedAmount"
            :min="0"
            :precision="2"
            :controls="false"
          />
        </div>
      </el-form>
      <template #footer
        ><el-button @click="shareDialog = false">取消</el-button
        ><el-button type="primary" :loading="saving" @click="saveShare"
          >保存配置</el-button
        ></template
      >
    </el-dialog>

    <el-dialog v-model="qrDialog" title="微信扫码填写" width="min(420px, 94vw)" center>
      <div class="qr-content">
        <img :src="qrDataUrl" alt="方案分享二维码" />
        <p>微信扫一扫后填写订单</p>
        <small>{{ qrLink }}</small>
        <el-button type="primary" plain @click="copyQrLink">复制链接</el-button>
      </div>
    </el-dialog>
  </div>
</template>

<style scoped>
.heading-actions,
.scheme-intro,
.switch-stack,
.amount-config,
.qr-content {
  display: flex;
}
.heading-actions {
  gap: 8px;
}
.scheme-intro {
  align-items: center;
  padding: 18px;
  gap: 14px;
}
.scheme-intro-icon {
  color: var(--app-primary);
}
.scheme-intro strong,
.list-head strong {
  color: var(--app-heading);
}
.scheme-intro p {
  margin: 4px 0 0;
  color: var(--app-muted);
  font-size: var(--app-text-base);
}
.scheme-list {
  min-height: 430px;
  padding: 18px;
}
.list-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding-bottom: 14px;
  border-bottom: 1px solid var(--app-border);
}
.list-head span,
.scheme-name span,
.config-title span {
  color: var(--app-muted);
  font-size: var(--app-text-sm);
}
.scheme-name {
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.scheme-title-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}
.scheme-name strong {
  color: var(--app-heading);
}
.scheme-title-row time {
  flex: 0 0 auto;
  padding: 2px 7px;
  border: 1px solid color-mix(in srgb, var(--app-primary) 18%, var(--app-border));
  border-radius: var(--app-radius-chip);
  color: var(--app-muted);
  background: color-mix(in srgb, var(--app-primary-soft) 32%, var(--app-card-solid));
  font-size: var(--app-text-micro);
  font-variant-numeric: tabular-nums;
  font-weight: 600;
}
.scheme-name span {
  overflow-wrap: anywhere;
  white-space: pre-line;
}
.scheme-content-preview {
  color: var(--app-text);
  font-size: var(--app-text-xs);
  line-height: 1.6;
  overflow-wrap: anywhere;
}
.scheme-content-preview.is-expanded {
  padding: 7px 9px;
  border: 1px solid var(--app-border);
  border-radius: var(--app-radius-control);
  background: color-mix(in srgb, var(--app-control) 42%, transparent);
}
.scheme-meta-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
}
.scheme-meta-row code {
  color: var(--app-muted);
  font-size: var(--app-text-micro);
}
.scheme-content-toggle {
  padding: 0;
  border: 0;
  color: var(--app-primary);
  background: transparent;
  cursor: pointer;
  font: inherit;
  font-size: var(--app-text-micro);
  font-weight: 650;
}
.scheme-content-toggle:hover {
  text-decoration: underline;
}
.scheme-table :deep(.el-table__inner-wrapper::before) {
  background: var(--app-border);
}
.scheme-mobile-list {
  display: none;
}
.scheme-manage-actions {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  padding: 3px;
  border: 1px solid color-mix(in srgb, var(--app-border) 76%, transparent);
  border-radius: var(--app-radius-card);
  background: color-mix(in srgb, var(--app-control) 68%, transparent);
  box-shadow:
    inset 0 1px 0 color-mix(in srgb, var(--app-card-solid) 64%, transparent),
    var(--app-shadow-sm);
  gap: 2px;
}
.scheme-manage-actions :deep(.el-button + .el-button) {
  margin-left: 0;
}
.scheme-manage-action {
  --scheme-action-accent: var(--app-muted);
  height: 28px;
  margin: 0 !important;
  padding: 0 8px;
  border: 0 !important;
  border-radius: var(--app-radius-control);
  color: color-mix(in srgb, var(--scheme-action-accent) 78%, var(--app-text)) !important;
  background: transparent !important;
  font-size: var(--app-text-sm);
  font-weight: 600;
  box-shadow: none !important;
  transition:
    color 0.16s ease,
    background 0.16s ease,
    box-shadow 0.16s ease;
}
.scheme-manage-action:hover,
.scheme-manage-action:focus {
  color: var(--app-heading) !important;
  background: color-mix(in srgb, var(--scheme-action-accent) 12%, var(--app-card-solid)) !important;
  box-shadow: var(--app-shadow-sm) !important;
}
.scheme-manage-action--edit {
  --scheme-action-accent: var(--app-text-placeholder);
}
.scheme-manage-action--link {
  --scheme-action-accent: var(--app-primary);
}
.scheme-manage-action--delete {
  --scheme-action-accent: var(--app-danger);
}
.scheme-manage-action-dot {
  display: inline-block;
  width: 5px;
  height: 5px;
  margin-right: 5px;
  border-radius: 50%;
  background: var(--scheme-action-accent);
  vertical-align: 1px;
}
.dialog-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 0 14px;
}
.dialog-grid :deep(.el-select),
.dialog-grid :deep(.el-date-editor),
.dialog-grid :deep(.el-input-number) {
  width: 100%;
}
.span-two {
  grid-column: 1 / -1;
}
.share-config-form {
  display: grid;
  gap: 14px;
}
.share-config-card {
  padding: 16px;
  border: 1px solid var(--app-border);
  border-radius: var(--app-radius-card);
  background: color-mix(in srgb, var(--app-control) 52%, var(--app-card-solid));
  box-shadow: var(--app-shadow-sm);
}
.share-section-heading {
  display: flex;
  align-items: center;
  margin-bottom: 14px;
  gap: 10px;
}
.share-section-step {
  display: grid;
  width: 34px;
  height: 34px;
  flex: 0 0 34px;
  place-items: center;
  border-radius: var(--app-radius-card);
  color: var(--app-primary);
  background: var(--app-primary-soft);
  font-size: var(--app-text-xs);
  font-weight: 800;
}
.share-section-step.is-description {
  color: var(--app-purple);
  background: color-mix(in srgb, var(--app-purple) 13%, transparent);
}
.share-section-heading > div {
  display: flex;
  min-width: 0;
  flex-direction: column;
}
.share-section-heading strong {
  color: var(--app-heading);
  font-size: var(--app-text-base);
}
.share-section-heading small {
  margin-top: 2px;
  color: var(--app-muted);
  font-size: var(--app-text-micro);
}
.share-config-card :deep(.el-form-item) {
  margin-bottom: 14px;
}
.share-config-card :deep(.el-form-item__label) {
  color: var(--app-muted);
  font-size: var(--app-text-xs);
  font-weight: 600;
}
.share-config-card :deep(.el-input__wrapper),
.share-config-card :deep(.el-select__wrapper) {
  min-height: 38px;
  border-radius: var(--app-radius-card);
  background: var(--app-card-solid);
  box-shadow: 0 0 0 1px var(--app-border) inset;
}
.share-config-card :deep(.el-input__wrapper.is-focus),
.share-config-card :deep(.el-select__wrapper.is-focused) {
  box-shadow:
    0 0 0 1px var(--app-primary) inset,
    0 0 0 3px var(--app-primary-soft);
}
.description-form-item {
  margin-bottom: 0 !important;
}
.scheme-description-form-item {
  padding: 13px;
  border: 1px solid color-mix(in srgb, var(--app-warning) 22%, transparent);
  border-radius: var(--app-radius-card);
  background: color-mix(in srgb, var(--app-warning-soft) 82%, transparent);
}
.scheme-description-form-item :deep(.el-form-item__label) {
  width: 100%;
  height: auto;
  margin-bottom: 10px;
  padding: 0;
  line-height: 1.4;
}
.scheme-description-heading {
  display: flex;
  align-items: center;
  gap: 9px;
}
.scheme-description-heading > div {
  display: flex;
  min-width: 0;
  flex-direction: column;
}
.scheme-description-heading strong {
  color: var(--app-warning);
  font-size: var(--app-text-base);
}
.scheme-description-heading small {
  margin-top: 2px;
  color: var(--app-warning);
  font-size: var(--app-text-micro);
}
.scheme-description-mark {
  display: grid;
  width: 30px;
  height: 30px;
  flex: 0 0 30px;
  place-items: center;
  border-radius: var(--app-radius-card);
  color: var(--app-warning);
  background: var(--app-warning-soft);
  font-size: var(--app-text-sm);
  font-weight: 800;
}
.scheme-description-form-item :deep(.rich-text-field) {
  border-color: color-mix(in srgb, var(--app-warning) 20%, transparent);
  background: color-mix(in srgb, var(--app-surface-card) 78%, transparent);
  box-shadow: none;
}
.scheme-description-form-item :deep(.rich-text-toolbar) {
  border-bottom-color: color-mix(in srgb, var(--app-warning) 15%, transparent);
  background: color-mix(in srgb, var(--app-warning-soft) 58%, transparent);
}
.switch-stack {
  width: 100%;
  flex-direction: column;
  gap: 7px;
}
.permission-option {
  display: flex;
  align-items: center;
  justify-content: space-between;
  min-height: 44px;
  padding: 7px 10px;
  border: 1px solid var(--app-border);
  border-radius: var(--app-radius-card);
  background: var(--app-card-solid);
  gap: 12px;
}
.permission-option > div {
  display: flex;
  min-width: 0;
  flex-direction: column;
}
.permission-option strong {
  color: var(--app-heading);
  font-size: var(--app-text-xs);
}
.permission-option small {
  margin-top: 1px;
  color: var(--app-muted);
  font-size: var(--app-text-micro);
}
.config-title {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  margin: 12px 0 10px;
  padding-top: 12px;
  border-top: 1px solid var(--app-border);
}
.field-grid {
  display: grid;
  grid-template-columns: repeat(2, 1fr);
  gap: 8px;
}
.field-permission-card {
  display: block;
  min-height: 112px;
  padding: 10px;
  cursor: default;
}
.field-permission-card.is-product-field {
  grid-column: 1 / -1;
}
.field-card-heading {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 8px;
}
.field-card-copy {
  display: flex;
  min-width: 0;
  flex-direction: column;
}
.field-card-copy strong {
  color: var(--app-heading);
  font-size: var(--app-text-sm);
}
.field-card-copy small {
  display: -webkit-box;
  margin-top: 2px;
  overflow: hidden;
  color: var(--app-muted);
  font-size: var(--app-text-micro);
  line-height: 1.35;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
}
.field-mode-badge {
  flex: 0 0 auto;
  padding: 3px 7px;
  border-radius: var(--app-radius-chip);
  color: var(--app-primary);
  background: var(--app-primary-soft);
  font-size: var(--app-text-micro);
  white-space: nowrap;
}
.field-mode-options {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  margin-top: 9px;
  padding: 3px;
  border: 1px solid var(--app-border);
  border-radius: var(--app-radius-card);
  background: var(--app-hover);
  gap: 3px;
}

.field-batch-scope-options {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  margin-top: 6px;
  padding: 3px;
  border: 1px solid var(--app-border);
  border-radius: var(--app-radius-card);
  background: var(--app-hover);
  gap: 3px;
}
.field-batch-scope-choice {
  appearance: none;
  border: 1px solid transparent;
  border-radius: calc(var(--app-radius-card) - 3px);
  color: var(--app-muted);
  background: transparent;
  cursor: pointer;
  font: inherit;
  font-size: var(--app-text-micro);
  padding: 4px 6px;
  transition:
    background 0.18s ease,
    color 0.18s ease;
}
.field-batch-scope-choice.is-selected {
  border-color: var(--app-primary-soft);
  color: var(--app-primary);
  background: var(--app-surface);
  font-weight: 600;
}
.field-batch-scope-choice:disabled {
  cursor: not-allowed;
  opacity: 0.5;
}
.field-batch-scope-hint {
  margin-top: 6px;
  color: var(--app-text-subtle);
  font-size: var(--app-text-micro);
}
.field-mode-choice,
.field-required-toggle {
  appearance: none;
  border: 1px solid transparent;
  color: var(--app-muted);
  background: transparent;
  cursor: pointer;
  font: inherit;
}
.field-mode-choice {
  min-height: 28px;
  border-radius: var(--app-radius-control);
  font-size: var(--app-text-micro);
}
.field-mode-choice.is-selected {
  border-color: color-mix(in srgb, var(--app-primary) 36%, var(--app-border));
  color: var(--app-primary);
  background: var(--app-card-solid);
  box-shadow: var(--app-shadow-sm);
}
.field-mode-choice:disabled,
.field-required-toggle:disabled {
  cursor: not-allowed;
  opacity: 0.42;
}
.field-required-toggle {
  margin-top: 7px;
  padding: 3px 9px;
  border-color: var(--app-border);
  border-radius: var(--app-radius-chip);
  font-size: var(--app-text-micro);
}
.field-required-toggle.is-selected {
  border-color: color-mix(in srgb, var(--app-danger) 38%, var(--app-border));
  color: var(--app-danger);
  background: color-mix(in srgb, var(--app-danger) 8%, transparent);
}
.field-note-editor {
  display: flex;
  align-items: center;
  margin-top: 8px;
  gap: 6px;
}
.field-note-editor > span {
  flex: 0 0 auto;
  color: var(--app-muted);
  font-size: var(--app-text-micro);
  font-weight: 650;
}
.field-note-editor :deep(.el-input) {
  min-width: 0;
}
.product-option-editor {
  margin-top: 10px;
  padding: 11px;
  border: 1px solid color-mix(in srgb, var(--app-primary) 20%, var(--app-border));
  border-radius: var(--app-radius-card);
  background: color-mix(in srgb, var(--app-primary-soft) 35%, var(--app-card-solid));
}
.product-option-heading {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  margin-bottom: 8px;
  gap: 12px;
}
.product-option-heading > div {
  display: flex;
  min-width: 0;
  flex-direction: column;
}
.product-option-heading strong {
  color: var(--app-heading);
  font-size: var(--app-text-xs);
}
.product-option-heading small,
.product-option-editor p {
  color: var(--app-muted);
  font-size: var(--app-text-micro);
  line-height: 1.5;
}
.product-option-heading small {
  margin-top: 1px;
}
.product-option-heading > span {
  flex: 0 0 auto;
  padding: 2px 7px;
  border-radius: var(--app-radius-chip);
  color: var(--app-primary);
  background: var(--app-card-solid);
  font-size: var(--app-text-micro);
  font-weight: 650;
  white-space: nowrap;
}
.product-option-editor :deep(.el-select) {
  width: 100%;
}
.product-option-editor p {
  margin: 7px 0 0;
}
.count-cell {
  display: inline-flex;
  align-items: baseline;
  gap: 3px;
  white-space: nowrap;
}
.count-cell strong {
  color: var(--app-warning);
}
.count-cell span {
  color: var(--app-muted);
}
.amount-config {
  align-items: center;
  flex-wrap: wrap;
  gap: 12px;
}
.amount-config :deep(.el-input) {
  max-width: 320px;
}
.qr-content {
  align-items: center;
  flex-direction: column;
  gap: 10px;
  text-align: center;
}
.qr-content img {
  width: min(320px, 80vw);
  border: 1px solid var(--app-border);
  border-radius: var(--app-radius-card);
  background: var(--app-card-solid);
}
.qr-content p {
  margin: 0;
  color: var(--app-heading);
  font-weight: 600;
}
.qr-content small {
  max-width: 100%;
  overflow-wrap: anywhere;
  color: var(--app-muted);
}
:global(.share-config-dialog.el-dialog) {
  overflow: hidden;
  border: 1px solid var(--app-border);
  border-radius: var(--app-radius-card);
  background: color-mix(in srgb, var(--app-card-solid) 94%, transparent);
  box-shadow: var(--app-shadow-pop);
  backdrop-filter: blur(22px);
}
:global(.share-config-dialog .el-dialog__header) {
  padding: 17px 20px 15px;
  border-bottom: 1px solid var(--app-border);
  background: color-mix(in srgb, var(--app-primary-soft) 28%, var(--app-card-solid));
}
:global(.share-config-dialog .el-dialog__headerbtn) {
  top: 16px;
  right: 17px;
  width: 34px;
  height: 34px;
  border-radius: var(--app-radius-card);
}
:global(.share-config-dialog .el-dialog__headerbtn:hover) {
  background: var(--app-hover);
}
:global(.share-config-dialog .el-dialog__body) {
  max-height: calc(92vh - 148px);
  overflow-y: auto;
  padding: 16px 18px 20px;
}
:global(.share-config-dialog .el-dialog__footer) {
  padding: 12px 18px 16px;
  border-top: 1px solid var(--app-border);
  background: color-mix(in srgb, var(--app-control) 55%, var(--app-card-solid));
}
:global(.share-config-dialog .el-dialog__footer .el-button) {
  min-width: 92px;
  min-height: 38px;
  border-radius: var(--app-radius-card);
}
:global(.share-config-dialog .el-dialog__footer .el-button--primary) {
  border: 0;
  background: linear-gradient(135deg, var(--app-info-border), var(--app-primary));
  box-shadow: var(--app-shadow-md);
}
.share-dialog-heading {
  display: flex;
  align-items: center;
  padding-right: 42px;
  gap: 11px;
}
.share-dialog-mark {
  display: grid;
  width: 40px;
  height: 40px;
  flex: 0 0 40px;
  place-items: center;
  border-radius: var(--app-radius-card);
  color: var(--app-surface-card);
  background: var(--app-primary);
  box-shadow: var(--app-shadow-md);
  font-size: var(--app-text-base);
  font-weight: 800;
}
.share-dialog-copy {
  display: flex;
  min-width: 0;
  flex: 1;
  flex-direction: column;
}
.share-dialog-copy strong {
  color: var(--app-heading);
  font-size: var(--app-text-md);
}
.share-dialog-copy small {
  margin-top: 2px;
  color: var(--app-muted);
  font-size: var(--app-text-micro);
}
@media (max-width: 700px) {
  .heading-actions {
    display: grid;
    width: 100%;
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
  .heading-actions :deep(.el-button) {
    width: 100%;
    min-width: 0;
    margin-left: 0;
  }
  .scheme-intro {
    align-items: flex-start;
    padding: 14px;
  }
  .scheme-intro p {
    font-size: var(--app-text-xs);
    line-height: 1.55;
  }
  .scheme-list {
    min-height: 260px;
    padding: 12px;
  }
  .scheme-table {
    display: none;
  }
  .scheme-mobile-list {
    display: flex;
    flex-direction: column;
    padding-top: 11px;
    gap: 10px;
  }
  .scheme-mobile-card {
    overflow: hidden;
    border: 1px solid var(--app-border);
    border-radius: var(--app-radius-card);
    background: color-mix(in srgb, var(--app-card-solid) 94%, transparent);
    box-shadow: var(--app-shadow-sm);
  }
  .scheme-mobile-card > header {
    display: flex;
    align-items: flex-start;
    justify-content: space-between;
    padding: 12px;
    gap: 10px;
  }
  .scheme-mobile-card .scheme-name {
    min-width: 0;
  }
  .scheme-mobile-card .scheme-name strong {
    font-size: var(--app-text-base);
  }
  .scheme-mobile-card .scheme-title-row {
    align-items: flex-start;
  }
  .scheme-mobile-card .scheme-content-preview {
    margin-top: 2px;
    color: var(--app-text);
    font-size: var(--app-text-xs);
    line-height: 1.5;
  }
  .scheme-mobile-card .scheme-meta-row {
    margin-top: 2px;
  }
  .scheme-mobile-card .scheme-meta-row code {
    color: var(--app-muted);
    font-size: var(--app-text-micro);
    overflow-wrap: anywhere;
  }
  .scheme-mobile-stats {
    display: grid;
    padding: 9px 12px;
    border-top: 1px solid var(--app-border);
    border-bottom: 1px solid var(--app-border);
    background: color-mix(in srgb, var(--app-control) 52%, transparent);
    grid-template-columns: repeat(3, minmax(0, 1fr));
    gap: 7px;
  }
  .scheme-mobile-stats > div,
  .scheme-count-button {
    display: flex;
    min-width: 0;
    min-height: 48px;
    align-items: center;
    justify-content: center;
    flex-direction: column;
    border: 0;
    border-radius: var(--app-radius-card);
    color: var(--app-text);
    background: transparent;
    font: inherit;
    gap: 3px;
  }
  .scheme-mobile-stats span {
    color: var(--app-muted);
    font-size: var(--app-text-micro);
  }
  .scheme-mobile-stats strong {
    color: var(--app-heading);
    font-size: var(--app-text-base);
  }
  .scheme-mobile-stats small {
    color: var(--app-muted);
    font-size: var(--app-text-micro);
  }
  .scheme-count-button:not(:disabled) {
    color: var(--app-warning);
    background: color-mix(in srgb, var(--app-warning) 8%, transparent);
    cursor: pointer;
  }
  .scheme-count-button:not(:disabled) strong {
    color: var(--app-warning);
  }
  .scheme-count-button:disabled {
    opacity: 0.8;
  }
  .scheme-mobile-action-group {
    padding: 11px 12px;
  }
  .scheme-mobile-action-group > strong {
    display: block;
    margin-bottom: 7px;
    color: var(--app-muted);
    font-size: var(--app-text-micro);
  }
  .scheme-mobile-action-group > div {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 7px;
  }
  .scheme-mobile-action-group :deep(.el-button) {
    width: 100%;
    min-width: 0;
    margin-left: 0;
    border-radius: var(--app-radius-card);
  }
  .scheme-mobile-management {
    display: grid;
    padding: 7px 9px;
    border-top: 1px solid var(--app-border);
    background: color-mix(in srgb, var(--app-control) 45%, transparent);
    grid-template-columns: repeat(3, minmax(0, 1fr));
    gap: 4px;
  }
  .scheme-mobile-management :deep(.el-button) {
    width: 100%;
    min-width: 0;
    margin-left: 0 !important;
  }
  .dialog-grid,
  .field-grid {
    grid-template-columns: 1fr;
  }
  .field-permission-card.is-product-field {
    grid-column: 1;
  }
  .span-two {
    grid-column: 1;
  }
  .share-config-card {
    padding: 13px;
    border-radius: var(--app-radius-card);
  }
  .share-dialog-copy small,
  .share-dialog-heading :deep(.el-tag) {
    display: none;
  }
  :global(.share-config-dialog .el-dialog__body) {
    padding: 12px;
  }
}

@media (max-width: 360px) {
  .scheme-intro {
    gap: 10px;
  }
  .scheme-mobile-action-group,
  .scheme-mobile-card > header,
  .scheme-mobile-stats {
    padding-inline: 10px;
  }
}
</style>
