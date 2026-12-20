<script setup lang="ts">
import { ElMessage, ElMessageBox } from 'element-plus';
import { computed, onMounted, reactive, ref } from 'vue';
import { useRoute } from 'vue-router';
import { getApiErrorMessage } from '../lib/api-error';
import { normalizePurchaseAddress } from '../lib/address-format';
import { formatBusinessDate } from '../lib/business-date';
import {
  normalizeDateText,
  normalizeHeaderLabel,
  normalizeNumberText,
  parseClipboardTable,
} from '../lib/clipboard-table';
import { http } from '../lib/http';
import {
  extractProductQuantity,
  MONEY_FORMULA_VARIABLE_LABELS,
  parseMoneyInput,
} from '../lib/money-formula';
import {
  allHeaderAliasMap,
  batchFieldColumns,
  batchHeaderAliasMap,
  rowBatchFields,
  sharedBatchFields,
} from '../lib/batch-order-fields';
import {
  SHARE_FORM_FIELD_META,
  type ShareFormFieldKey,
  type ShareFormFieldKind,
} from '../lib/share-form-fields';
import MoneyFormulaInput from '../components/MoneyFormulaInput.vue';
import BatchSharedField from '../components/BatchSharedField.vue';
import OrderFieldLabel from '../components/OrderFieldLabel.vue';
import { useSystemStore } from '../stores/system';

type FieldKey = ShareFormFieldKey;
type DispatchStatus = 'NOT_SHIPPED' | 'SHIPPED' | 'PARTIALLY_SHIPPED' | 'DELIVERED' | 'CANCELLED';

const system = useSystemStore();

interface FieldConfig {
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

interface BootstrapData {
  identity: {
    displayCode: string;
    submitter: {
      id: string;
      name: string;
      nickname: string | null;
      payoutMethods: Array<{
        id: string;
        type: string;
        label: string;
        accountName: string | null;
        accountMasked: string | null;
        bankName: string | null;
        isDefault: boolean;
        status: string;
      }>;
    } | null;
  };
  form: {
    id: string;
    title: string;
    description: string | null;
    fieldConfig: FieldConfig;
    allowEditBeforeApproval: boolean;
    allowDeleteBeforeApproval: boolean;
    canSubmit: boolean;
    scheme: {
      name: string;
      productName: string;
      productOptions: string[];
      productNameHtml: string | null;
      description: string | null;
      defaultValues: Record<string, unknown> | null;
    };
  };
  options: {
    platforms: Array<{ id: string; name: string }>;
    categories: Array<{ id: string; name: string }>;
    fundingMethods: Array<{ code: string; name: string }>;
  };
}

interface MyOrder {
  id: string;
  serialNo: number;
  reviewStatus: string;
  orderedAt: string;
  productName: string;
  category: { id: string; name: string } | null;
  wechatNickname: string | null;
  platform: { id: string; name: string };
  submitter: { id: string; name: string; nickname: string | null };
  platformOrderNo: string | null;
  dispatchStatus: DispatchStatus;
  inboundTrackingNo: string | null;
  purchaseAddress: string | null;
  receiverName: string | null;
  fundingType: string;
  orderAmount: string | number;
  paymentDiscountAmount: string | number;
  rebateScanned: boolean | null;
  submitterSettlementAmount: string | number;
  submitterSettlementStatus: string;
  amountFormulas: Record<string, string>;
  notes: string | null;
  canEdit: boolean;
  canDelete: boolean;
}

const route = useRoute();
// iOS 微信/浏览器粘贴打开时可能带空白或中文标点，进入接口前统一清理
const token = computed(() =>
  String(route.params.token ?? '')
    .replace(/\s+/g, '')
    .replace(/^[。．，,;；!！?？、''""~～。]+/, '')
    .replace(/[。．，,;；!！?？、''""~～。]+$/, ''),
);
const loading = ref(true);
const submitting = ref(false);
const loadError = ref('');
const data = ref<BootstrapData | null>(null);
const myOrders = ref<MyOrder[]>([]);
const editingId = ref<string | null>(null);
const editingReviewStatus = ref<string | null>(null);
const identityDialog = ref(false);
const identityLinking = ref(false);
const identityCodeInput = ref('');
const payoutDialog = ref(false);
const payoutSaving = ref(false);
const payoutForm = reactive({
  type: 'WECHAT',
  label: '常用收款方式',
  accountName: '',
  accountValue: '',
  bankName: '',
  isDefault: true,
});

const formatLocalDate = (date = new Date()) => {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
};

const form = reactive({
  wechatNickname: '',
  platformId: '',
  categoryId: '',
  productName: '',
  orderedAt: formatLocalDate(),
  platformOrderNo: '',
  dispatchStatus: 'NOT_SHIPPED' as DispatchStatus,
  inboundTrackingNo: '',
  purchaseAddress: '',
  receiverName: '',
  fundingType: 'SELF_PAID' as string,
  orderAmount: undefined as number | undefined,
  paymentDiscountAmount: 0 as number | undefined,
  rebateScanned: undefined as boolean | undefined,
  submitterSettlementAmount: undefined as number | undefined,
  amountFormulas: {} as Record<string, string>,
  notes: '',
});
const formulaVariables = computed(() => ({
  下单金额: form.orderAmount ?? 0,
  支付优惠: form.paymentDiscountAmount ?? 0,
  结算金额: form.submitterSettlementAmount ?? 0,
  数量: extractProductQuantity(form.productName),
}));

const fieldConfig = computed(() => data.value?.form.fieldConfig);
const canSubmitNew = computed(() => data.value?.form.canSubmit !== false);
const hasConfirmedPayoutMethod = computed(
  () =>
    data.value?.identity.submitter?.payoutMethods.some((method) => method.status === 'ACTIVE') ??
    false,
);
const field = (key: FieldKey) =>
  fieldConfig.value?.fields[key] ?? {
    visible: false,
    editable: false,
    required: false,
    batchScope: 'SHARED',
  };
const canEditField = (key: FieldKey) => field(key).editable;
const fundingTypeOptions = computed(() => {
  const methods = data.value?.options?.fundingMethods ?? [];
  if (!methods.length) {
    return [
      { value: 'SELF_PAID', label: '自己付', hint: '我直接支付' },
      { value: 'SUBMITTER_ADVANCED', label: '代付', hint: '后续统一结算' },
      { value: 'OTHER', label: '其他', hint: '由管理员补充说明' },
    ];
  }
  return methods.map((method) => ({
    value: method.code,
    label: method.name,
    hint: method.code === 'OTHER' ? '由管理员补充说明' : '',
  }));
});
const fundingMethodOptions = computed(() =>
  fundingTypeOptions.value.map((option) => ({
    code: option.value,
    name: option.label,
  })),
);
const requiredFieldLabels: Partial<Record<FieldKey, string>> = {
  wechatNickname: '下单人微信昵称',
  platformId: '下单平台',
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
const requiredFieldOrder: FieldKey[] = [
  'wechatNickname',
  'platformId',
  'categoryId',
  'productName',
  'orderedAt',
  'platformOrderNo',
  'dispatchStatus',
  'inboundTrackingNo',
  'purchaseAddress',
  'receiverName',
  'fundingType',
  'orderAmount',
  'paymentDiscountAmount',
  'rebateScanned',
  'submitterSettlementAmount',
  'notes',
];
const dispatchStatusOptions: Array<{ value: DispatchStatus; label: string }> = [
  { value: 'NOT_SHIPPED', label: '未发货' },
  { value: 'SHIPPED', label: '已发货' },
  { value: 'PARTIALLY_SHIPPED', label: '部分发货' },
  { value: 'DELIVERED', label: '已签收' },
  { value: 'CANCELLED', label: '已取消' },
];
const selectFundingType = (value: string) => {
  if (!canEditField('fundingType')) return;
  form.fundingType = value;
};
const selectRebateScanned = (value: boolean) => {
  if (!canEditField('rebateScanned')) return;
  form.rebateScanned = value;
};
const syncDispatchStatusWithTracking = (status: DispatchStatus, inboundTrackingNo: string) =>
  inboundTrackingNo.trim() && status === 'NOT_SHIPPED' ? 'SHIPPED' : status;
const handleInboundTrackingInput = (value: string) => {
  form.dispatchStatus = syncDispatchStatusWithTracking(form.dispatchStatus, value);
};
const formatPurchaseAddress = () => {
  if (!system.purchaseAddressAutoFormat) return;
  form.purchaseAddress = normalizePurchaseAddress(form.purchaseAddress);
};
const statusLabels: Record<string, string> = {
  DRAFT: '草稿',
  PENDING: '待确认',
  APPROVED: '管理员已确认',
  REJECTED: '已驳回',
};
const statusPillTones: Record<string, string> = {
  DRAFT: 'is-muted',
  PENDING: 'is-pending',
  APPROVED: 'is-ok',
  REJECTED: 'is-warn',
};
const settlementPillTones: Record<string, string> = {
  UNPAID: 'is-pending',
  PARTIAL: 'is-pending',
  PAID: 'is-ok',
  EXCEPTION: 'is-warn',
};
const payoutLabels: Record<string, string> = {
  UNPAID: '未结算',
  PARTIAL: '未结算',
  PAID: '已结算',
  EXCEPTION: '结算异常',
};
const payoutTypeLabels: Record<string, string> = {
  WECHAT: '微信',
  ALIPAY: '支付宝',
  BANK_CARD: '银行卡',
  DIGITAL_CNY: '数字人民币',
  CASH: '现金',
  OTHER: '其他',
};

const applyDefaults = () => {
  const defaults = data.value?.form.scheme.defaultValues ?? {};
  form.amountFormulas = {};
  form.platformId = String(defaults.platformId ?? data.value?.options.platforms[0]?.id ?? '');
  form.categoryId = '';
  const productOptions = data.value?.form.scheme.productOptions ?? [];
  resetProductSelection();
  form.productName = productOptions.length
    ? ''
    : data.value?.form.scheme.name || data.value?.form.scheme.productName || '';
  form.fundingType = fundingTypeOptions.value[0]?.value ?? 'SELF_PAID';
  form.orderAmount = defaults.orderAmount === undefined ? undefined : Number(defaults.orderAmount);
  form.paymentDiscountAmount = Number(defaults.paymentDiscountAmount ?? 0);
  form.wechatNickname = data.value?.identity.submitter?.nickname ?? '';
  const settlement = data.value?.form.fieldConfig.settlementAmount;
  form.submitterSettlementAmount =
    settlement?.mode === 'FIXED'
      ? settlement.fixedAmount
      : settlement?.mode === 'PRESET' && settlement.options.length === 1
        ? settlement.options[0]
        : undefined;
};

const clearForNext = () => {
  editingId.value = null;
  editingReviewStatus.value = null;
  resetProductSelection();
  form.orderedAt = formatLocalDate();
  form.platformOrderNo = '';
  form.dispatchStatus = 'NOT_SHIPPED';
  form.inboundTrackingNo = '';
  form.purchaseAddress = '';
  form.receiverName = '';
  form.rebateScanned = undefined;
  form.notes = '';
  applyDefaults();
};

const loadMine = async () => {
  const response = await http.get<{ items: MyOrder[] }>(`/public/forms/${token.value}/orders/mine`);
  myOrders.value = response.data.items;
};

const load = async () => {
  loading.value = true;
  loadError.value = '';
  try {
    const [response] = await Promise.all([
      http.get<BootstrapData>(`/public/forms/${token.value}`, {
        params: { _ts: Date.now() },
        headers: { 'Cache-Control': 'no-cache', Pragma: 'no-cache' },
      }),
      system.initialized ? Promise.resolve() : system.loadPublicSettings(),
    ]);
    data.value = response.data;
    applyDefaults();
    await loadMine();
  } catch (error) {
    loadError.value = getApiErrorMessage(error, '分享链接加载失败');
  } finally {
    loading.value = false;
  }
};

const normalizeIdentityCode = (value: string) => value.trim().toUpperCase();

const openIdentityDialog = () => {
  identityCodeInput.value = data.value?.identity.displayCode ?? '';
  identityDialog.value = true;
};

const linkIdentity = async () => {
  const identityCode = normalizeIdentityCode(identityCodeInput.value);
  if (!identityCode) {
    ElMessage.warning('请输入下单人识别码');
    return;
  }

  identityLinking.value = true;
  try {
    const response = await http.post<BootstrapData>(`/public/forms/${token.value}/identity/link`, {
      identityCode,
    });
    data.value = response.data;
    identityCodeInput.value = response.data.identity.displayCode;
    identityDialog.value = false;
    clearForNext();
    await loadMine();
    ElMessage.success('识别码已重新关联，当前链接的历史订单已恢复');
  } catch (error) {
    ElMessage.error(getApiErrorMessage(error, '识别码关联失败，请检查后重试'));
  } finally {
    identityLinking.value = false;
  }
};

const submit = async () => {
  if (!editingId.value && !canSubmitNew.value) {
    ElMessage.warning('当前已关闭登记，暂时不能提交新报单');
    return;
  }
  for (const key of requiredFieldOrder) {
    const rule = field(key);
    if (!rule.visible || !rule.required) continue;
    const value = form[key];
    const missing =
      value === undefined || value === null || (typeof value === 'string' && !value.trim());
    if (missing) {
      ElMessage.warning(`请填写${requiredFieldLabels[key] ?? '必填项'}`);
      return;
    }
  }
  submitting.value = true;
  try {
    const payload = {
      ...form,
      categoryId: form.categoryId || undefined,
    };
    if (editingId.value) {
      await http.patch(`/public/forms/${token.value}/orders/${editingId.value}`, payload);
      ElMessage.success(
        editingReviewStatus.value === 'REJECTED'
          ? '已修改并重新提交，等待管理员确认'
          : '登记已修改，仍等待管理员确认',
      );
    } else {
      const response = await http.post<{ serialNo: number }>(
        `/public/forms/${token.value}/orders`,
        payload,
      );
      ElMessage.success(`提交成功，登记序号 ${response.data.serialNo}`);
    }
    clearForNext();
    await load();
  } catch (error) {
    ElMessage.error(getApiErrorMessage(error, '提交失败'));
  } finally {
    submitting.value = false;
  }
};

type SubmitMode = 'single' | 'batch';

interface BatchRow {
  key: string;
  /** 逐行字段的原始值，键为字段 key。 */
  values: Record<string, string>;
  /** 逐行金额字段的公式表达式。 */
  formulas: Record<string, string>;
  error: string;
  status: 'pending' | 'success' | 'failed';
  serialNo?: number;
}

interface BatchColumnDef {
  key: FieldKey;
  label: string;
  fieldKey: FieldKey;
  kind: ShareFormFieldKind;
  required: boolean;
  width: number;
  minWidth: number;
}

const BATCH_MAX_ROWS = 50;
const submitMode = ref<SubmitMode>('single');
const batchRows = ref<BatchRow[]>([]);
const batchPasteText = ref('');
const batchSubmitting = ref(false);
const batchParsing = ref(false);

const settlementMode = computed(() => fieldConfig.value?.settlementAmount.mode ?? 'ADMIN_ONLY');
const isFreeSettlement = computed(() => settlementMode.value === 'FREE');

/** 批量报单的公共字段与逐行字段，完全由当前方案的自定义字段配置决定。 */
const batchSharedFieldKeys = computed(() => sharedBatchFields(fieldConfig.value));
const batchRowFieldKeys = computed(() => rowBatchFields(fieldConfig.value));
const productOptions = computed(() => data.value?.form.scheme.productOptions ?? []);
const selectedProductOption = ref('');
const customProductName = ref('');

const setProductOption = (option: string) => {
  selectedProductOption.value = option;
  form.productName = option === '其他' ? customProductName.value : option;
};

const syncCustomProductName = () => {
  if (selectedProductOption.value === '其他') {
    form.productName = customProductName.value;
  }
};

const resetProductSelection = () => {
  selectedProductOption.value = '';
  customProductName.value = '';
};

const batchColumns = computed<BatchColumnDef[]>(() =>
  batchFieldColumns(fieldConfig.value).map((column) => ({
    key: column.key,
    label: column.label,
    fieldKey: column.key,
    kind: column.kind,
    required: column.required,
    width: column.minWidth,
    minWidth: column.minWidth,
  })),
);

const batchFieldEditable = (key: FieldKey) => field(key).editable;

/** 单元格内容变化后重新校验该行，及时更新错误提示。 */
const revalidateBatchRow = (row: BatchRow) => {
  const errors: string[] = [];
  for (const key of batchRowFieldKeys.value) {
    const rule = field(key);
    const label = SHARE_FORM_FIELD_META[key].label;
    const raw = (row.values[key] ?? '').trim();
    if (rule.required && !raw) {
      errors.push(`缺少${label}`);
      continue;
    }
    if (!raw) continue;
    const kind = SHARE_FORM_FIELD_META[key].kind;
    if (kind === 'money' && !Number.isFinite(Number(normalizeNumberText(raw)))) {
      errors.push(`${label}不是数字`);
    }
    if (kind === 'date' && !normalizeDateText(raw)) {
      errors.push(`${label}格式不正确`);
    }
  }
  row.error = errors.join('；');
  if (row.status !== 'success') row.status = 'pending';
};

/** 金额单元格内容不是合法数字时，用普通输入框回显原文，方便用户看清并修正。 */
const batchAmountInvalid = (row: BatchRow, key: FieldKey) => {
  const raw = (row.values[key] ?? '').trim();
  if (!raw) return false;
  return !Number.isFinite(Number(normalizeNumberText(raw)));
};

const createBatchRow = (): BatchRow => {
  const values: Record<string, string> = {};
  for (const key of batchRowFieldKeys.value) values[key] = '';
  return {
    key: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    values,
    formulas: {},
    error: '',
    status: 'pending',
  };
};

const batchTableMinWidth = computed(() => {
  const columns = batchColumns.value;
  return 46 + 70 + 170 + columns.reduce((total, column) => total + column.minWidth, 0);
});

const batchRowFormulaVariables = (row: BatchRow) => ({
  下单金额: Number(row.values.orderAmount) || 0,
  支付优惠: Number(row.values.paymentDiscountAmount) || 0,
  结算金额: Number(row.values.submitterSettlementAmount) || 0,
  数量: extractProductQuantity(row.values.productName || form.productName),
});

const batchAmountValue = (value: string) => {
  const normalized = normalizeNumberText(value);
  if (!normalized) return null;
  const parsed = Number(normalized);
  return Number.isFinite(parsed) ? parsed : null;
};

const setBatchAmount = (row: BatchRow, key: FieldKey, value: number | null) => {
  row.values[key] = value === null ? '' : String(value);
};

const setBatchFormula = (row: BatchRow, key: FieldKey, formula: string) => {
  row.formulas[key] = formula;
};

const looksLikeBatchHeader = (cells: string[]) => {
  const aliases = allHeaderAliasMap();
  const recognized = cells.filter((cell) => aliases.has(normalizeHeaderLabel(cell)));
  return recognized.length >= 2;
};

const resetBatchRows = () => {
  batchRows.value = [];
  batchPasteText.value = '';
};

const parseBatchPaste = () => {
  const parsed = parseClipboardTable(batchPasteText.value);
  if (!parsed.length) {
    ElMessage.warning('请先粘贴 WPS 或 Excel 表格数据');
    return;
  }
  const firstRow = parsed[0] ?? [];
  const hasHeader = looksLikeBatchHeader(firstRow);
  const dataRows = hasHeader ? parsed.slice(1) : parsed;
  if (!dataRows.length) {
    ElMessage.warning('没有识别到可导入的数据行');
    return;
  }

  const columnIndexes = new Map<string, number>();
  const ignoredColumns: string[] = [];
  if (hasHeader) {
    firstRow.forEach((header, index) => {
      const normalized = normalizeHeaderLabel(header);
      const rowAlias = batchHeaderAliasMap(fieldConfig.value).get(normalized);
      if (rowAlias && !columnIndexes.has(rowAlias)) {
        columnIndexes.set(rowAlias, index);
        return;
      }
      // 表头能识别，但不是当前方案的逐行字段：属于公共字段或已隐藏字段。
      if (normalized && allHeaderAliasMap().has(normalized)) {
        ignoredColumns.push(header.trim());
      }
    });
  } else {
    // 没有表头时，若方案有逐行的平台订单号就按每行一条处理，否则提示补表头。
    if (batchRowFieldKeys.value.includes('platformOrderNo')) {
      columnIndexes.set('platformOrderNo', 0);
    } else {
      ElMessage.warning('当前方案没有可逐行填写的平台订单号，请粘贴带表头的表格');
      return;
    }
  }

  const cellValue = (cells: string[], key: string) => {
    const index = columnIndexes.get(key);
    return index === undefined ? '' : (cells[index] ?? '').trim();
  };

  const rows = dataRows
    .filter((cells) => cells.some((cell) => cell.trim()))
    .slice(0, BATCH_MAX_ROWS)
    .map((cells) => {
      const row = createBatchRow();
      for (const key of batchRowFieldKeys.value) {
        const kind = SHARE_FORM_FIELD_META[key].kind;
        const raw = cellValue(cells, key);
        if (kind === 'money') {
          if (raw.startsWith('=')) {
            row.formulas[key] = raw;
            const calculated = parseMoneyInput(raw, batchRowFormulaVariables(row));
            row.values[key] = calculated === null ? '' : String(calculated);
          } else if (raw && !Number.isFinite(Number(normalizeNumberText(raw)))) {
            // 保留原文，交给行校验提示「不是数字」，避免用户看不到到底填错了什么。
            row.values[key] = raw;
          } else {
            row.values[key] = normalizeNumberText(raw);
          }
          continue;
        }
        if (kind === 'date') {
          row.values[key] = normalizeDateText(raw);
          continue;
        }
        row.values[key] = raw;
      }
      return row;
    });

  if (!rows.length) {
    ElMessage.warning('没有识别到有效数据行');
    return;
  }
  batchRows.value = rows;
  batchParsing.value = false;
  // 解析后立即按当前方案配置做一次校验，有问题的行直接标红提示。
  const firstError = validateBatchRows();
  if (firstError) {
    ElMessage.warning(firstError);
  }
  if (ignoredColumns.length) {
    ElMessage.warning(
      `以下列在当前方案为公共填写或已隐藏，不会随订单提交：${ignoredColumns.join('、')}`,
    );
  }
  if (dataRows.length > BATCH_MAX_ROWS) {
    ElMessage.warning(`单次最多 ${BATCH_MAX_ROWS} 条，已截取前 ${BATCH_MAX_ROWS} 条`);
  } else {
    ElMessage.success(`已识别 ${rows.length} 条订单，可直接修改后提交`);
  }
};

const addBatchRow = () => {
  if (batchRows.value.length >= BATCH_MAX_ROWS) {
    ElMessage.warning(`单次最多 ${BATCH_MAX_ROWS} 条`);
    return;
  }
  batchRows.value.push(createBatchRow());
};

const removeBatchRow = (index: number) => {
  batchRows.value.splice(index, 1);
};

const validateBatchRows = () => {
  let firstError = '';
  batchRows.value = batchRows.value.map((row) => {
    const errors: string[] = [];
    for (const key of batchRowFieldKeys.value) {
      const rule = field(key);
      const label = SHARE_FORM_FIELD_META[key].label;
      const raw = (row.values[key] ?? '').trim();
      if (rule.required && !raw) {
        errors.push(`缺少${label}`);
        continue;
      }
      if (!raw) continue;
      const kind = SHARE_FORM_FIELD_META[key].kind;
      if (kind === 'money' && !Number.isFinite(Number(normalizeNumberText(raw)))) {
        errors.push(`${label}不是数字`);
      }
      if (kind === 'date' && !normalizeDateText(raw)) {
        errors.push(`${label}格式不正确`);
      }
    }
    const message = errors.join('；');
    if (message && !firstError) firstError = message;
    return { ...row, error: message, status: 'pending' as const };
  });
  return firstError;
};

const batchSharedRequiredMissing = () => {
  for (const key of batchSharedFieldKeys.value) {
    const rule = field(key);
    if (!rule.visible || !rule.required) continue;
    const value = batchSharedValue(key);
    const missing =
      value === undefined || value === null || (typeof value === 'string' && !value.trim());
    if (missing) return requiredFieldLabels[key] ?? '必填项';
  }
  return '';
};

const batchSharedValue = (key: FieldKey) => (form as unknown as Record<string, unknown>)[key];

const setBatchSharedValue = (key: FieldKey, value: unknown) => {
  (form as unknown as Record<string, unknown>)[key] = value;
};

const batchSharedFormula = (key: FieldKey) => form.amountFormulas[key] ?? '';

const setBatchSharedFormula = (key: FieldKey, formula: string) => {
  form.amountFormulas[key] = formula;
};

const batchSharedKind = (key: FieldKey) => SHARE_FORM_FIELD_META[key].kind;

const batchPastePlaceholder = computed(() => {
  const columns = batchColumns.value.map((column) => column.label);
  if (!columns.length) {
    return '当前方案的字段配置里没有设置为「逐行填写」的字段，请先到后台方案配置中调整。';
  }
  const tail = batchRowFieldKeys.value.includes('platformOrderNo')
    ? '没有表头时按每行一个平台订单号处理。'
    : '当前方案的平台订单号为公共填写或已隐藏，粘贴时请带表头。';
  return `在这里粘贴表格数据，每行一条订单。带表头会按“${columns.join(' / ')}”自动分列；${tail}`;
});

const submitBatch = async () => {
  if (!batchRows.value.length) {
    ElMessage.warning('请先粘贴或添加需要报单的订单');
    return;
  }
  const sharedMissing = batchSharedRequiredMissing();
  if (sharedMissing) {
    ElMessage.warning(`请先填写${sharedMissing}`);
    return;
  }
  const firstError = validateBatchRows();
  if (firstError) {
    ElMessage.warning(firstError);
    return;
  }

  batchSubmitting.value = true;
  try {
    const items = batchRows.value.map((row) => {
      // 公共字段整批一份，逐行字段每行一份，最终合并成一条完整的订单数据。
      const payload: Record<string, unknown> = {};
      for (const key of batchSharedFieldKeys.value) {
        const kind = batchSharedKind(key);
        const value = batchSharedValue(key);
        if (value === undefined || value === null || value === '') continue;
        if (kind === 'money') {
          const parsed = Number(value);
          if (!Number.isFinite(parsed)) continue;
          payload[key] = parsed;
          continue;
        }
        payload[key] = value;
      }
      for (const key of batchRowFieldKeys.value) {
        const kind = batchSharedKind(key);
        const raw = (row.values[key] ?? '').trim();
        if (!raw) continue;
        if (kind === 'money') {
          const parsed = Number(normalizeNumberText(raw));
          if (!Number.isFinite(parsed)) continue;
          payload[key] = parsed;
          continue;
        }
        payload[key] = raw;
      }
      const formulas = { ...row.formulas };
      // 公共金额字段的公式对整批生效，逐行公式只影响当前行。
      for (const key of batchSharedFieldKeys.value) {
        if (batchSharedKind(key) !== 'money') continue;
        const formula = batchSharedFormula(key);
        if (formula) formulas[key] = formula;
      }
      if (Object.keys(formulas).length) {
        payload.amountFormulas = formulas;
      }
      return payload;
    });

    const response = await http.post<{
      total: number;
      successCount: number;
      failureCount: number;
      results: Array<
        | { index: number; success: true; id: string; serialNo: number }
        | { index: number; success: false; message: string }
      >;
    }>(`/public/forms/${token.value}/orders/batch`, { items });

    const results = response.data.results ?? [];
    batchRows.value = batchRows.value.map((row, index) => {
      const result = results.find((item) => item.index === index);
      if (!result) return { ...row, error: '未返回处理结果', status: 'failed' as const };
      if (result.success) {
        return {
          ...row,
          error: '',
          status: 'success' as const,
          serialNo: result.serialNo,
        };
      }
      return { ...row, error: result.message, status: 'failed' as const };
    });

    const { successCount, failureCount } = response.data;
    if (failureCount === 0) {
      ElMessage.success(`批量提交成功，共登记 ${successCount} 条`);
      resetBatchRows();
    } else {
      ElMessage.warning(`成功 ${successCount} 条，失败 ${failureCount} 条，失败行已标出原因`);
    }
    await load();
  } catch (error) {
    ElMessage.error(getApiErrorMessage(error, '批量提交失败'));
  } finally {
    batchSubmitting.value = false;
  }
};

const openPayout = () => {
  Object.assign(payoutForm, {
    type: 'WECHAT',
    label: '常用收款方式',
    accountName: '',
    accountValue: '',
    bankName: '',
    isDefault: true,
  });
  payoutDialog.value = true;
};

const savePayout = async () => {
  if (!payoutForm.label.trim()) {
    ElMessage.warning('请填写收款方式名称');
    return;
  }
  payoutSaving.value = true;
  try {
    await http.post(`/public/forms/${token.value}/payout-methods`, payoutForm);
    payoutDialog.value = false;
    ElMessage.success('收款方式已加密提交，等待管理员确认');
    await load();
  } catch (error) {
    ElMessage.error(getApiErrorMessage(error, '收款方式提交失败'));
  } finally {
    payoutSaving.value = false;
  }
};

const deletePayout = async (method: { id: string; label: string }) => {
  try {
    await ElMessageBox.confirm(`确定删除“${method.label}”吗？`, '删除收款方式', {
      type: 'warning',
    });
    await http.delete(`/public/forms/${token.value}/payout-methods/${method.id}`);
    await load();
  } catch (error) {
    if (error === 'cancel' || error === 'close') return;
    ElMessage.error(getApiErrorMessage(error, '删除失败'));
  }
};

const editOrder = (order: MyOrder) => {
  editingId.value = order.id;
  editingReviewStatus.value = order.reviewStatus;
  const inboundTrackingNo = order.inboundTrackingNo ?? '';
  Object.assign(form, {
    wechatNickname: order.wechatNickname ?? '',
    platformId: order.platform.id,
    categoryId: order.category?.id ?? '',
    productName: order.productName,
    orderedAt: formatBusinessDate(order.orderedAt),
    platformOrderNo: order.platformOrderNo ?? '',
    dispatchStatus: syncDispatchStatusWithTracking(
      order.dispatchStatus ?? 'NOT_SHIPPED',
      inboundTrackingNo,
    ),
    inboundTrackingNo,
    purchaseAddress: order.purchaseAddress ?? '',
    receiverName: order.receiverName ?? '',
    fundingType: order.fundingType,
    orderAmount: Number(order.orderAmount),
    paymentDiscountAmount: Number(order.paymentDiscountAmount),
    rebateScanned: order.rebateScanned ?? undefined,
    submitterSettlementAmount: Number(order.submitterSettlementAmount),
    amountFormulas: { ...(order.amountFormulas ?? {}) },
    notes: order.notes ?? '',
  });
  const options = data.value?.form.scheme.productOptions ?? [];
  if (options.length) {
    if (options.includes(order.productName)) {
      selectedProductOption.value = order.productName;
      customProductName.value = '';
    } else {
      selectedProductOption.value = '其他';
      customProductName.value = order.productName;
    }
  } else {
    resetProductSelection();
  }
  window.scrollTo({ top: 0, behavior: 'smooth' });
};

const deleteOrder = async (order: MyOrder) => {
  try {
    await ElMessageBox.confirm(`确定删除登记 #${order.serialNo} 吗？`, '删除登记', {
      type: 'warning',
    });
    await http.delete(`/public/forms/${token.value}/orders/${order.id}`);
    ElMessage.success('登记已删除');
    if (editingId.value === order.id) clearForNext();
    await loadMine();
  } catch (error) {
    if (error === 'cancel' || error === 'close') return;
    ElMessage.error(getApiErrorMessage(error, '删除失败'));
  }
};

onMounted(() => void load());
</script>

<template>
  <div class="public-page" :class="{ 'is-loading': loading }">
    <div class="public-loading-bar" aria-hidden="true"></div>
    <header class="public-header">
      <div class="public-brand" :class="{ 'is-long': (system.brandMarkText || '浪姐').length > 2 }">
        {{ system.brandMarkText || '浪姐' }}
      </div>
      <div class="public-header-copy">
        <strong>{{ data?.form.title || '在线报单' }}</strong
        ><span>提交后由管理员确认入库</span>
      </div>
      <span class="public-header-pill">在线报单</span>
    </header>

    <main
      v-loading="loading"
      class="form-card"
      :class="{ 'is-batch-mode': submitMode === 'batch' }"
    >
      <div v-if="loading && !data" class="public-skeleton" aria-label="正在加载在线报单">
        <section class="submission-guide">
          <span class="submission-guide-mark">提</span>
          <div class="submission-guide-copy">
            <strong>填写下单信息</strong>
            <span>正在读取报单方案，请稍候</span>
          </div>
        </section>
        <div class="public-skeleton-block"></div>
        <div class="public-skeleton-grid">
          <span></span><span></span><span class="is-wide"></span><span></span><span></span>
        </div>
      </div>
      <el-result v-if="loadError" icon="error" title="暂时不能填写" :sub-title="loadError"
        ><template #extra
          ><el-button type="primary" @click="load">重新加载</el-button></template
        ></el-result
      >
      <template v-else-if="data">
        <section class="submission-guide">
          <span class="submission-guide-mark">提</span>
          <div class="submission-guide-copy">
            <strong>提交后进入待确认</strong>
            <span>待确认或已驳回时可按设置修改；驳回后修改保存会重新提交审核。</span>
            <small>灰色字段由管理员补写或仅供查看，未开放的字段可以留空。</small>
          </div>
          <span class="submission-guide-pill">待管理员确认</span>
        </section>
        <section class="identity-query-panel" :class="{ 'is-recognized': data.identity.submitter }">
          <div class="identity-query-heading">
            <div class="identity-query-copy">
              <span
                class="identity-step-mark"
                :class="{ 'is-recognized': data.identity.submitter }"
              >
                {{ data.identity.submitter ? '✓' : '码' }}
              </span>
              <div>
                <strong v-if="data.identity.submitter">
                  已识别当前下单人：{{
                    data.identity.submitter.nickname || data.identity.submitter.name
                  }}
                </strong>
                <strong v-else>当前下单人识别码</strong>
                <small>
                  {{
                    data.identity.submitter
                      ? '本设备已记住身份，下次打开报单链接会继续使用'
                      : '同一微信设备会继续使用此身份；更换设备时可重新输入原识别码'
                  }}
                </small>
              </div>
            </div>
            <div class="identity-query-actions">
              <span class="identity-code-pill">{{ data.identity.displayCode }}</span>
              <el-button class="identity-change-button" text @click="openIdentityDialog">
                重新输入识别码
              </el-button>
            </div>
          </div>
        </section>
        <section class="scheme-summary-card">
          <div class="scheme-summary-heading">
            <span class="scheme-summary-mark">案</span>
            <div>
              <strong>{{ data.form.scheme.name || '在线报单方案' }}</strong>
              <small>本次报单方案</small>
            </div>
          </div>
          <div
            v-if="data.form.scheme.productNameHtml || data.form.scheme.productName"
            class="scheme-summary-product"
          >
            <span>方案内容</span>
            <div
              v-if="data.form.scheme.productNameHtml"
              class="scheme-summary-product-rich"
              v-html="data.form.scheme.productNameHtml"
            />
            <div v-else class="scheme-summary-product-plain">
              {{ data.form.scheme.productName }}
            </div>
          </div>
        </section>
        <el-alert
          v-if="data && !data.form.canSubmit"
          class="scheme-submit-alert"
          type="warning"
          :closable="false"
          show-icon
          title="当前已关闭登记，暂时不能提交新报单"
          description="已有报单仍可查看和修改；管理员确认后的订单仍不可修改。"
        />
        <section v-if="data.form.scheme.description" class="form-description-card">
          <div class="form-description-heading">
            <span class="form-description-mark">注</span>
            <div>
              <strong>方案说明</strong>
              <small>提交前请先阅读以下说明</small>
            </div>
          </div>
          <div class="form-description-content">
            <div class="form-description" v-html="data.form.scheme.description" />
          </div>
        </section>
        <section class="submit-mode-switch">
          <div class="submit-mode-copy">
            <strong>报单方式</strong>
            <small>默认单笔；需要一次登记多条时切换到批量报单</small>
          </div>
          <el-segmented
            v-model="submitMode"
            :options="[
              { label: '单笔报单', value: 'single' },
              { label: '批量报单', value: 'batch' },
            ]"
          />
        </section>
        <el-form
          v-show="submitMode === 'single'"
          :model="form"
          label-position="top"
          class="public-form"
          @submit.prevent="submit"
        >
          <section class="form-section">
            <div class="form-section-heading">
              <span class="form-section-step">01</span>
              <div>
                <strong>订单资料</strong>
                <small>填写本次实际下单的信息，没有的内容可以留空</small>
              </div>
            </div>
            <div class="form-section-grid">
              <el-form-item
                v-if="field('wechatNickname').visible"
                :required="field('wechatNickname').required"
              >
                <template #label>
                  <OrderFieldLabel
                    label="下单人（微信昵称）"
                    :hint="field('wechatNickname').note"
                    :color="field('wechatNickname').noteColor"
                    :required="field('wechatNickname').required"
                  />
                </template>
                <el-input
                  v-model="form.wechatNickname"
                  :disabled="!canEditField('wechatNickname')"
                  clearable
                  placeholder="填写当前微信昵称"
                />
              </el-form-item>
              <el-form-item
                v-if="field('platformId').visible"
                :required="field('platformId').required"
              >
                <template #label>
                  <OrderFieldLabel
                    label="平台"
                    :hint="field('platformId').note"
                    :color="field('platformId').noteColor"
                    :required="field('platformId').required"
                  />
                </template>
                <el-select
                  v-model="form.platformId"
                  :disabled="!canEditField('platformId')"
                  placeholder="请选择平台"
                  ><el-option
                    v-for="platform in data.options.platforms"
                    :key="platform.id"
                    :label="platform.name"
                    :value="platform.id"
                /></el-select>
              </el-form-item>
              <el-form-item
                v-if="field('categoryId').visible"
                :required="field('categoryId').required"
              >
                <template #label>
                  <OrderFieldLabel
                    label="品类"
                    :hint="field('categoryId').note"
                    :color="field('categoryId').noteColor"
                    :required="field('categoryId').required"
                  />
                </template>
                <el-select
                  v-model="form.categoryId"
                  :disabled="!canEditField('categoryId')"
                  clearable
                  placeholder="可留空，由管理员补充"
                >
                  <el-option
                    v-for="category in data.options.categories"
                    :key="category.id"
                    :label="category.name"
                    :value="category.id"
                  />
                </el-select>
              </el-form-item>
              <el-form-item
                v-if="field('productName').visible"
                :required="field('productName').required"
                class="span-two"
              >
                <template #label>
                  <OrderFieldLabel
                    label="商品/方案*数量"
                    :hint="
                      productOptions.length
                        ? field('productName').note || '选择方案，没有下单的方案选择“其他”自行添加'
                        : field('productName').note
                    "
                    :color="field('productName').noteColor"
                    :required="field('productName').required"
                  />
                </template>
                <div v-if="productOptions.length" class="product-option-list">
                  <button
                    v-for="option in productOptions"
                    :key="option"
                    type="button"
                    class="product-option-item"
                    :class="{ 'is-selected': selectedProductOption === option }"
                    :disabled="!canEditField('productName')"
                    @click="setProductOption(option)"
                  >
                    {{ option }}
                  </button>
                  <button
                    type="button"
                    class="product-option-item"
                    :class="{ 'is-selected': selectedProductOption === '其他' }"
                    :disabled="!canEditField('productName')"
                    @click="setProductOption('其他')"
                  >
                    其他
                  </button>
                </div>
                <el-input
                  v-if="productOptions.length && selectedProductOption === '其他'"
                  v-model="customProductName"
                  :disabled="!canEditField('productName')"
                  maxlength="5000"
                  placeholder="请填写具体商品和数量"
                  @input="syncCustomProductName"
                />
                <el-input
                  v-else-if="!productOptions.length"
                  v-model="form.productName"
                  :disabled="!canEditField('productName')"
                  type="textarea"
                  :autosize="{ minRows: 4, maxRows: 12 }"
                  maxlength="5000"
                  show-word-limit
                  placeholder="填写本次实际报单内容，支持多行；未填写可由管理员补充"
                />
              </el-form-item>
              <el-form-item
                v-if="field('orderedAt').visible"
                :required="field('orderedAt').required"
              >
                <template #label>
                  <OrderFieldLabel
                    label="下单日期"
                    :hint="field('orderedAt').note"
                    :color="field('orderedAt').noteColor"
                    :required="field('orderedAt').required"
                  />
                </template>
                <el-date-picker
                  v-model="form.orderedAt"
                  :disabled="!canEditField('orderedAt')"
                  type="date"
                  value-format="YYYY-MM-DD"
                />
              </el-form-item>
              <el-form-item
                v-if="field('platformOrderNo').visible"
                :required="field('platformOrderNo').required"
              >
                <template #label>
                  <OrderFieldLabel
                    label="平台订单号"
                    :hint="field('platformOrderNo').note"
                    :color="field('platformOrderNo').noteColor"
                    :required="field('platformOrderNo').required"
                  />
                </template>
                <el-input
                  v-model="form.platformOrderNo"
                  :disabled="!canEditField('platformOrderNo')"
                  type="textarea"
                  :autosize="{ minRows: 2, maxRows: 6 }"
                  maxlength="800"
                  placeholder="支持多行填写平台订单号"
                />
              </el-form-item>
              <el-form-item
                v-if="field('dispatchStatus').visible"
                :required="field('dispatchStatus').required"
                class="span-two"
              >
                <template #label>
                  <OrderFieldLabel
                    label="发货状态"
                    :hint="field('dispatchStatus').note"
                    :color="field('dispatchStatus').noteColor"
                    :required="field('dispatchStatus').required"
                  />
                </template>
                <div
                  class="status-options dispatch-status-options"
                  role="radiogroup"
                  aria-label="发货状态"
                >
                  <button
                    v-for="option in dispatchStatusOptions"
                    :key="option.value"
                    type="button"
                    role="radio"
                    class="card-choice status-choice"
                    :class="[
                      `status-${option.value.toLowerCase()}`,
                      { 'is-selected': form.dispatchStatus === option.value },
                    ]"
                    :disabled="!canEditField('dispatchStatus')"
                    :aria-checked="form.dispatchStatus === option.value"
                    @click="form.dispatchStatus = option.value"
                  >
                    {{ option.label }}
                  </button>
                </div>
              </el-form-item>
              <el-form-item
                v-if="field('inboundTrackingNo').visible"
                :required="field('inboundTrackingNo').required"
              >
                <template #label>
                  <OrderFieldLabel
                    label="平台运单号"
                    :hint="field('inboundTrackingNo').note"
                    :color="field('inboundTrackingNo').noteColor"
                    :required="field('inboundTrackingNo').required"
                  />
                </template>
                <el-input
                  v-model="form.inboundTrackingNo"
                  :disabled="!canEditField('inboundTrackingNo')"
                  placeholder="未发货可留空"
                  @input="handleInboundTrackingInput"
                />
              </el-form-item>
              <el-form-item
                v-if="field('purchaseAddress').visible"
                :required="field('purchaseAddress').required"
                class="span-two"
              >
                <template #label>
                  <OrderFieldLabel
                    label="下单地址"
                    :hint="field('purchaseAddress').note"
                    :color="field('purchaseAddress').noteColor"
                    :required="field('purchaseAddress').required"
                  />
                </template>
                <el-input
                  v-model="form.purchaseAddress"
                  :disabled="!canEditField('purchaseAddress')"
                  type="textarea"
                  :rows="2"
                  placeholder="收件人-xx省xx市xx区/镇"
                  @blur="formatPurchaseAddress"
                />
              </el-form-item>
              <el-form-item
                v-if="field('receiverName').visible"
                :required="field('receiverName').required"
              >
                <template #label>
                  <OrderFieldLabel
                    label="收货佬"
                    :hint="field('receiverName').note"
                    :color="field('receiverName').noteColor"
                    :required="field('receiverName').required"
                  />
                </template>
                <el-input
                  v-model="form.receiverName"
                  :disabled="!canEditField('receiverName')"
                  maxlength="100"
                />
              </el-form-item>
            </div>
          </section>

          <section class="form-section">
            <div class="form-section-heading">
              <span class="form-section-step is-money">02</span>
              <div>
                <strong>支付与结算</strong>
                <small>选择支付方式，填写订单金额并登记扫码返利</small>
              </div>
            </div>
            <div class="form-section-grid">
              <el-form-item
                v-if="field('fundingType').visible"
                :required="field('fundingType').required"
                class="span-two funding-item"
              >
                <template #label>
                  <OrderFieldLabel
                    label="支付方式"
                    :hint="field('fundingType').note"
                    :color="field('fundingType').noteColor"
                    :required="field('fundingType').required"
                  />
                </template>
                <div class="funding-options" role="radiogroup" aria-label="支付方式">
                  <button
                    v-for="option in fundingTypeOptions"
                    :key="option.value"
                    type="button"
                    role="radio"
                    class="card-choice funding-option"
                    :class="{ 'is-selected': form.fundingType === option.value }"
                    :disabled="!canEditField('fundingType')"
                    :aria-checked="form.fundingType === option.value"
                    @click="selectFundingType(option.value)"
                  >
                    <span>
                      <strong>{{ option.label }}</strong>
                      <small>{{ option.hint }}</small>
                    </span>
                  </button>
                </div>
              </el-form-item>
              <el-form-item
                v-if="field('orderAmount').visible"
                :required="field('orderAmount').required"
              >
                <template #label>
                  <OrderFieldLabel
                    label="下单金额"
                    :hint="field('orderAmount').note"
                    :color="field('orderAmount').noteColor"
                    :required="field('orderAmount').required"
                  />
                </template>
                <MoneyFormulaInput
                  v-model="form.orderAmount"
                  v-model:formula="form.amountFormulas.orderAmount"
                  :disabled="!canEditField('orderAmount')"
                  :variables="formulaVariables"
                  :variable-labels="MONEY_FORMULA_VARIABLE_LABELS"
                  variable-key="下单金额"
                  placeholder="数字或 =100*{数量}"
                />
              </el-form-item>
              <el-form-item
                v-if="field('paymentDiscountAmount').visible"
                :required="field('paymentDiscountAmount').required"
              >
                <template #label>
                  <OrderFieldLabel
                    label="支付优惠"
                    :hint="field('paymentDiscountAmount').note"
                    :color="field('paymentDiscountAmount').noteColor"
                    :required="field('paymentDiscountAmount').required"
                  />
                </template>
                <MoneyFormulaInput
                  v-model="form.paymentDiscountAmount"
                  v-model:formula="form.amountFormulas.paymentDiscountAmount"
                  :disabled="!canEditField('paymentDiscountAmount')"
                  :variables="formulaVariables"
                  :variable-labels="MONEY_FORMULA_VARIABLE_LABELS"
                  variable-key="支付优惠"
                />
                <div class="field-help">未使用支付优惠可留空或填 0。</div>
              </el-form-item>
              <el-form-item
                v-if="field('rebateScanned').visible"
                :required="field('rebateScanned').required"
                class="span-two"
              >
                <template #label>
                  <OrderFieldLabel
                    label="扫码返利"
                    :hint="field('rebateScanned').note"
                    :color="field('rebateScanned').noteColor"
                    :required="field('rebateScanned').required"
                  />
                </template>
                <div
                  class="funding-options scan-choice-options"
                  role="radiogroup"
                  aria-label="扫码返利"
                >
                  <button
                    type="button"
                    role="radio"
                    class="card-choice funding-option"
                    :class="{ 'is-selected': form.rebateScanned === false }"
                    :disabled="!canEditField('rebateScanned')"
                    :aria-checked="form.rebateScanned === false"
                    @click="selectRebateScanned(false)"
                  >
                    <span><strong>未扫码</strong><small>返利金额为 0</small></span>
                  </button>
                  <button
                    type="button"
                    role="radio"
                    class="card-choice funding-option"
                    :class="{ 'is-selected': form.rebateScanned === true }"
                    :disabled="!canEditField('rebateScanned')"
                    :aria-checked="form.rebateScanned === true"
                    @click="selectRebateScanned(true)"
                  >
                    <span><strong>已扫码</strong><small>金额由管理员核对</small></span>
                  </button>
                </div>
              </el-form-item>
              <el-form-item
                v-if="field('submitterSettlementAmount').visible && !isFreeSettlement"
                :required="field('submitterSettlementAmount').required"
              >
                <template #label>
                  <OrderFieldLabel
                    label="结算金额"
                    :hint="field('submitterSettlementAmount').note"
                    :color="field('submitterSettlementAmount').noteColor"
                    :required="field('submitterSettlementAmount').required"
                  />
                </template>
                <el-radio-group
                  v-if="fieldConfig?.settlementAmount.mode === 'PRESET'"
                  v-model="form.submitterSettlementAmount"
                  :disabled="!canEditField('submitterSettlementAmount')"
                  class="amount-options"
                  ><el-radio-button
                    v-for="amount in fieldConfig.settlementAmount.options"
                    :key="amount"
                    :value="amount"
                    >¥{{ amount.toFixed(2) }}</el-radio-button
                  ></el-radio-group
                >
                <el-input-number
                  v-else
                  v-model="form.submitterSettlementAmount"
                  :precision="2"
                  :controls="false"
                  :disabled="true"
                />
              </el-form-item>
            </div>
          </section>

          <section class="form-section">
            <div class="form-section-heading">
              <span class="form-section-step is-submit">03</span>
              <div>
                <strong>补充与提交</strong>
                <small>补充备注后提交，管理员确认前仍可按权限修改</small>
              </div>
            </div>
            <div class="form-section-grid">
              <el-form-item
                v-if="field('notes').visible"
                :required="field('notes').required"
                class="span-two"
              >
                <template #label>
                  <OrderFieldLabel
                    label="备注"
                    :hint="field('notes').note"
                    :color="field('notes').noteColor"
                    :required="field('notes').required"
                  />
                </template>
                <el-input
                  v-model="form.notes"
                  :disabled="!canEditField('notes')"
                  type="textarea"
                  :rows="3"
                />
              </el-form-item>
              <div class="submit-area span-two">
                <el-button v-if="editingId" size="large" @click="clearForNext">取消修改</el-button
                ><el-button
                  native-type="submit"
                  type="primary"
                  size="large"
                  :loading="submitting"
                  :disabled="!editingId && !canSubmitNew"
                  >{{
                    !editingId && !canSubmitNew
                      ? '当前已关闭登记'
                      : editingId
                        ? editingReviewStatus === 'REJECTED'
                          ? '重新提交审核'
                          : '保存修改'
                        : '提交登记'
                  }}</el-button
                >
              </div>
            </div>
          </section>
        </el-form>

        <div v-show="submitMode === 'batch'" class="batch-submit-panel public-form">
          <section class="form-section">
            <div class="form-section-heading">
              <span class="form-section-step">01</span>
              <div>
                <strong>整批公共信息</strong>
                <small>这些内容本批次所有订单共用，填写一次即可</small>
              </div>
            </div>
            <div class="form-section-grid">
              <BatchSharedField
                v-for="key in batchSharedFieldKeys"
                :key="key"
                :kind="batchSharedKind(key)"
                :label="SHARE_FORM_FIELD_META[key].label"
                :required="field(key).required"
                :hint="field(key).note"
                :note-color="field(key).noteColor"
                :model-value="batchSharedValue(key)"
                :formula="batchSharedFormula(key)"
                :platforms="data.options.platforms"
                :categories="data.options.categories"
                :funding-methods="fundingMethodOptions"
                :dispatch-options="dispatchStatusOptions"
                :settlement-mode="settlementMode"
                :settlement-options="fieldConfig?.settlementAmount.options ?? []"
                :is-settlement="key === 'submitterSettlementAmount'"
                :variables="formulaVariables"
                :variable-labels="MONEY_FORMULA_VARIABLE_LABELS"
                @update:model-value="setBatchSharedValue(key, $event)"
                @update:formula="setBatchSharedFormula(key, $event)"
              />
            </div>
          </section>

          <section class="form-section">
            <div class="form-section-heading">
              <span class="form-section-step is-money">02</span>
              <div>
                <strong>粘贴订单数据</strong>
                <small>从 WPS 或 Excel 复制表格直接粘贴，识别表头后自动分列</small>
              </div>
            </div>
            <el-input
              v-model="batchPasteText"
              type="textarea"
              :rows="6"
              class="batch-paste-input"
              :placeholder="batchPastePlaceholder"
            />
            <div class="batch-toolbar">
              <el-button type="primary" plain :loading="batchParsing" @click="parseBatchPaste">
                解析预览
              </el-button>
              <el-button @click="addBatchRow">手动添加一行</el-button>
              <el-button v-if="batchRows.length" text @click="resetBatchRows"> 清空 </el-button>
              <span class="batch-toolbar-hint">
                单次最多 {{ BATCH_MAX_ROWS }} 条，当前 {{ batchRows.length }} 条
              </span>
            </div>
          </section>

          <section v-if="batchRows.length" class="form-section">
            <div class="form-section-heading">
              <span class="form-section-step is-submit">03</span>
              <div>
                <strong>逐条确认后提交</strong>
                <small>有问题的行会标红并说明原因，改好后可再次提交</small>
              </div>
            </div>
            <div class="batch-table-wrap">
              <table class="batch-table" :style="{ minWidth: `${batchTableMinWidth}px` }">
                <thead>
                  <tr>
                    <th class="batch-col-index">#</th>
                    <th
                      v-for="column in batchColumns"
                      :key="column.key"
                      :style="{ minWidth: `${column.minWidth}px` }"
                    >
                      {{ column.label }}
                      <span v-if="column.required" class="batch-col-required">*</span>
                    </th>
                    <th class="batch-col-status">状态</th>
                    <th class="batch-col-action">操作</th>
                  </tr>
                </thead>
                <tbody>
                  <tr
                    v-for="(row, index) in batchRows"
                    :key="row.key"
                    :class="{ 'is-error': row.error, 'is-success': row.status === 'success' }"
                  >
                    <td class="batch-col-index">{{ index + 1 }}</td>
                    <td v-for="column in batchColumns" :key="column.key">
                      <div
                        v-if="column.key === 'productName' && productOptions.length"
                        class="product-option-list is-compact"
                      >
                        <button
                          v-for="option in productOptions"
                          :key="option"
                          type="button"
                          class="product-option-item"
                          :class="{ 'is-selected': row.values[column.key] === option }"
                          :disabled="
                            !batchFieldEditable(column.fieldKey) || row.status === 'success'
                          "
                          @click="
                            row.values[column.key] = option;
                            revalidateBatchRow(row);
                          "
                        >
                          {{ option }}
                        </button>
                        <button
                          type="button"
                          class="product-option-item"
                          :class="{
                            'is-selected':
                              row.values[column.key] !== '' &&
                              !productOptions.includes(row.values[column.key]),
                          }"
                          :disabled="
                            !batchFieldEditable(column.fieldKey) || row.status === 'success'
                          "
                          @click="
                            row.values[column.key] = '';
                            revalidateBatchRow(row);
                          "
                        >
                          其他
                        </button>
                        <el-input
                          v-if="
                            row.values[column.key] !== '' &&
                            !productOptions.includes(row.values[column.key])
                          "
                          v-model="row.values[column.key]"
                          class="product-option-custom-input"
                          :disabled="
                            !batchFieldEditable(column.fieldKey) || row.status === 'success'
                          "
                          size="small"
                          placeholder="填写具体商品"
                          @input="revalidateBatchRow(row)"
                        />
                      </div>
                      <el-input
                        v-else-if="column.kind !== 'money'"
                        v-model="row.values[column.key]"
                        :disabled="!batchFieldEditable(column.fieldKey) || row.status === 'success'"
                        size="small"
                        :placeholder="column.label"
                        @input="revalidateBatchRow(row)"
                      />
                      <el-input
                        v-else-if="batchAmountInvalid(row, column.key)"
                        v-model="row.values[column.key]"
                        :disabled="!batchFieldEditable(column.fieldKey) || row.status === 'success'"
                        size="small"
                        :placeholder="column.label"
                        @input="revalidateBatchRow(row)"
                      />
                      <MoneyFormulaInput
                        v-else
                        :model-value="batchAmountValue(row.values[column.key])"
                        :formula="row.formulas[column.key]"
                        :disabled="!batchFieldEditable(column.fieldKey) || row.status === 'success'"
                        :variables="batchRowFormulaVariables(row)"
                        :variable-labels="MONEY_FORMULA_VARIABLE_LABELS"
                        :variable-key="column.label"
                        placeholder="数字或公式"
                        @update:model-value="setBatchAmount(row, column.key, $event)"
                        @update:formula="setBatchFormula(row, column.key, $event)"
                        @blur="revalidateBatchRow(row)"
                      />
                    </td>
                    <td class="batch-col-status">
                      <span v-if="row.status === 'success'" class="batch-status-success">
                        已登记 #{{ row.serialNo }}
                      </span>
                      <span v-else-if="row.error" class="batch-status-error">{{ row.error }}</span>
                      <span v-else class="batch-status-pending">待提交</span>
                    </td>
                    <td class="batch-col-action">
                      <el-button
                        link
                        type="danger"
                        :disabled="row.status === 'success'"
                        @click="removeBatchRow(index)"
                      >
                        删除
                      </el-button>
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>
            <div class="submit-area batch-submit-area">
              <el-button
                type="primary"
                size="large"
                :loading="batchSubmitting"
                :disabled="!canSubmitNew"
                @click="submitBatch"
              >
                {{ canSubmitNew ? `批量提交 ${batchRows.length} 条` : '当前已关闭登记' }}
              </el-button>
            </div>
          </section>
        </div>
      </template>
    </main>

    <section v-if="data" class="history-card payout-card">
      <div class="history-title">
        <div class="history-title-copy">
          <span class="history-title-mark is-payout">款</span>
          <div>
            <strong>我的收款方式</strong>
            <span>登记一次后，管理员以后给你回款时可以直接选用。</span>
          </div>
        </div>
        <el-tag v-if="hasConfirmedPayoutMethod" type="success" size="small">
          已确认，如需变更请联系管理员
        </el-tag>
        <el-button v-else type="primary" plain size="small" @click="openPayout">
          添加收款方式
        </el-button>
      </div>
      <el-empty
        v-if="!data.identity.submitter?.payoutMethods.length"
        :image-size="52"
        description="还没有登记收款方式"
      />
      <div
        v-for="method in data.identity.submitter?.payoutMethods ?? []"
        :key="method.id"
        class="payout-row"
      >
        <div>
          <el-tag size="small" type="success">{{ payoutTypeLabels[method.type] }}</el-tag>
          <strong>{{ method.label }}</strong>
          <span
            >{{ method.bankName ? `${method.bankName} · ` : ''
            }}{{ method.accountMasked || '无账号文本' }}</span
          >
        </div>
        <div>
          <el-tag v-if="method.isDefault" size="small" type="warning">默认</el-tag>
          <el-tag :type="method.status === 'ACTIVE' ? 'success' : 'info'" size="small">
            {{ method.status === 'ACTIVE' ? '管理员已确认' : '等待管理员确认' }}
          </el-tag>
          <el-button
            v-if="method.status === 'PENDING'"
            size="small"
            text
            type="danger"
            @click="deletePayout(method)"
            >删除</el-button
          >
        </div>
      </div>
    </section>

    <section v-if="data && myOrders.length" class="history-card">
      <div class="history-title">
        <div class="history-title-copy">
          <span class="history-title-mark is-order">单</span>
          <div>
            <strong>我的登记</strong>
            <span>显示当前下单人通过本报单链接提交的记录</span>
          </div>
        </div>
      </div>
      <article v-for="order in myOrders" :key="order.id" class="order-item">
        <div class="order-main">
          <div>
            <strong>#{{ order.serialNo }} · {{ order.platform.name }}</strong
            ><span
              >{{ order.platformOrderNo || '未填订单号' }} ·
              {{ formatBusinessDate(order.orderedAt) }}</span
            >
          </div>
          <span
            class="public-status-pill"
            :class="statusPillTones[order.reviewStatus]"
            style="margin-top: 2px"
            >{{ statusLabels[order.reviewStatus] }}</span
          >
        </div>
        <div class="order-info">
          <span v-if="order.productName" class="order-product">
            {{ order.category?.name ? `${order.category.name} · ` : '' }}{{ order.productName }}
          </span>
          <span
            >下单人：{{
              order.wechatNickname || order.submitter.nickname || order.submitter.name
            }}</span
          ><span>结算金额：¥{{ Number(order.submitterSettlementAmount).toFixed(2) }}</span
          ><span
            class="public-status-pill"
            :class="settlementPillTones[order.submitterSettlementStatus]"
            >{{ payoutLabels[order.submitterSettlementStatus] }}</span
          >
        </div>
        <div v-if="order.canEdit || order.canDelete" class="order-actions">
          <el-button v-if="order.canEdit" size="small" @click="editOrder(order)">{{
            order.reviewStatus === 'REJECTED' ? '修改并重新提交' : '修改'
          }}</el-button
          ><el-button
            v-if="order.canDelete"
            size="small"
            type="danger"
            plain
            @click="deleteOrder(order)"
            >删除</el-button
          >
        </div>
      </article>
    </section>

    <el-dialog
      v-model="identityDialog"
      class="public-dialog"
      title="重新输入下单人识别码"
      width="min(460px, 94vw)"
    >
      <div class="identity-link-form">
        <el-alert
          title="输入原识别码后，当前设备会重新关联对应下单人，并恢复其在当前报单链接提交的历史订单。"
          type="info"
          :closable="false"
          show-icon
        />
        <el-input
          v-model="identityCodeInput"
          size="large"
          clearable
          maxlength="50"
          autocomplete="off"
          placeholder="例如：WX-8F2K7M9P4Q"
          @input="identityCodeInput = normalizeIdentityCode(identityCodeInput)"
          @keyup.enter="linkIdentity"
        />
      </div>
      <template #footer>
        <el-button @click="identityDialog = false">取消</el-button>
        <el-button type="primary" :loading="identityLinking" @click="linkIdentity">
          确认关联
        </el-button>
      </template>
    </el-dialog>

    <el-dialog
      v-model="payoutDialog"
      class="public-dialog"
      title="登记给你的回款方式"
      width="min(520px, 94vw)"
    >
      <el-alert
        title="账号会加密保存，普通页面只显示脱敏结果；提交后由管理员确认。"
        type="info"
        :closable="false"
      />
      <el-form :model="payoutForm" label-position="top" class="payout-form">
        <el-form-item label="类型" required>
          <el-select v-model="payoutForm.type">
            <el-option
              v-for="(label, value) in payoutTypeLabels"
              :key="value"
              :label="label"
              :value="value"
            />
          </el-select>
        </el-form-item>
        <el-form-item label="名称" required>
          <el-input v-model="payoutForm.label" placeholder="例如：常用微信、工商银行卡" />
        </el-form-item>
        <el-form-item label="收款人姓名">
          <el-input v-model="payoutForm.accountName" />
        </el-form-item>
        <el-form-item label="开户行">
          <el-input v-model="payoutForm.bankName" />
        </el-form-item>
        <el-form-item label="账号/卡号" class="span-two">
          <el-input v-model="payoutForm.accountValue" placeholder="微信号、支付宝账号或银行卡号" />
        </el-form-item>
        <el-form-item label="设为默认" class="span-two">
          <el-switch v-model="payoutForm.isDefault" />
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="payoutDialog = false">取消</el-button>
        <el-button type="primary" :loading="payoutSaving" @click="savePayout">加密提交</el-button>
      </template>
    </el-dialog>

    <footer>下单登记与资金结算系统</footer>
  </div>
</template>

<style scoped>
.public-loading-bar {
  position: fixed;
  z-index: 30;
  top: 0;
  right: 0;
  left: 0;
  height: 2px;
  background: linear-gradient(90deg, transparent, var(--app-primary), transparent);
  background-size: 220% 100%;
  opacity: 0;
  pointer-events: none;
  transition: opacity 0.15s ease;
}
.public-loading-bar::after {
  position: absolute;
  inset: 0;
  background: inherit;
  content: '';
  animation: public-loading-slide 1s linear infinite;
}
.public-page.is-loading .public-loading-bar {
  opacity: 1;
}
@keyframes public-loading-slide {
  from {
    transform: translateX(-100%);
  }
  to {
    transform: translateX(100%);
  }
}
.public-skeleton {
  display: grid;
  gap: 16px;
}
.public-skeleton-block {
  height: 150px;
  border-radius: var(--app-radius-card);
  background: linear-gradient(
    100deg,
    var(--app-surface-subtle) 20%,
    var(--app-surface-card) 40%,
    var(--app-surface-subtle) 60%
  );
  background-size: 200% 100%;
  animation: public-skeleton-shimmer 1.3s ease infinite;
}
.public-skeleton-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 16px;
}
.public-skeleton-grid span {
  height: 72px;
  border-radius: var(--app-radius-card);
  background: var(--app-surface-subtle);
}
.public-skeleton-grid span.is-wide {
  grid-column: 1 / -1;
}
@keyframes public-skeleton-shimmer {
  to {
    background-position-x: -200%;
  }
}
.public-page {
  --el-font-size-extra-large: 23px;
  --el-font-size-large: 21px;
  --el-font-size-medium: 19px;
  --el-font-size-base: 17px;
  --el-font-size-small: 16px;
  --el-font-size-extra-small: 15px;
  min-height: 100vh;
  padding: 18px 14px 32px;
  color: var(--app-text);
  font-size: var(--app-text-lg);
  background:
    radial-gradient(
      circle at 12% 0,
      color-mix(in srgb, var(--app-primary) 20%, transparent),
      transparent 32%
    ),
    radial-gradient(
      circle at 88% 24%,
      color-mix(in srgb, var(--app-purple) 10%, transparent),
      transparent 28%
    ),
    linear-gradient(180deg, var(--app-info-soft) 0, var(--app-surface-sunken) 360px);
}
.public-header,
.form-card,
.history-card,
footer {
  width: min(820px, 100%);
  margin-right: auto;
  margin-left: auto;
}
.form-card.is-batch-mode {
  width: min(1280px, 100%);
}
.public-header {
  display: flex;
  align-items: center;
  padding: 3px 2px 16px;
  gap: 11px;
}
.public-brand {
  display: grid;
  width: 50px;
  height: 50px;
  flex: 0 0 50px;
  place-items: center;
  border-radius: var(--app-radius-card);
  font-size: var(--app-text-md);
  letter-spacing: 0.04em;
  color: var(--app-surface-card);
  font-weight: 800;
  background: var(--app-primary);
  box-shadow: var(--app-shadow-md);
}

.public-brand.is-long {
  font-size: var(--app-text-micro);
  letter-spacing: 0;
}
.public-header-copy {
  display: flex;
  min-width: 0;
  flex: 1;
  flex-direction: column;
}
.public-header strong {
  color: var(--app-heading);
  font-size: var(--app-text-xl);
}
.public-header span {
  margin-top: 2px;
  color: var(--app-muted);
  font-size: var(--app-text-base);
}
.public-header-pill {
  flex: 0 0 auto;
  margin-top: 0 !important;
  padding: 6px 11px;
  border: 1px solid color-mix(in srgb, var(--app-primary) 18%, transparent);
  border-radius: var(--app-radius-chip);
  color: var(--app-primary) !important;
  background: color-mix(in srgb, var(--app-surface-card) 72%, transparent);
  box-shadow: var(--app-shadow-md);
  backdrop-filter: blur(12px);
  font-size: var(--app-text-sm) !important;
  font-weight: 700;
}
.form-card,
.history-card {
  padding: 20px;
  border: 1px solid color-mix(in srgb, var(--app-text-placeholder) 24%, transparent);
  border-radius: var(--app-radius-card);
  background: color-mix(in srgb, var(--app-surface-card) 76%, transparent);
  box-shadow: var(--app-shadow-pop);
  backdrop-filter: blur(20px);
}
.submission-guide {
  display: flex;
  align-items: center;
  padding: 15px 16px;
  border: 1px solid color-mix(in srgb, var(--app-primary) 18%, transparent);
  border-radius: var(--app-radius-card);
  background: color-mix(in srgb, var(--app-surface-hover) 84%, transparent);
  gap: 12px;
}
.submission-guide-mark,
.form-description-mark,
.form-section-step,
.history-title-mark {
  display: grid;
  place-items: center;
  font-weight: 800;
}
.submission-guide-mark {
  width: 36px;
  height: 36px;
  flex: 0 0 36px;
  border-radius: var(--app-radius-card);
  color: var(--app-primary);
  background: var(--app-info-soft);
  font-size: var(--app-text-base);
}
.submission-guide-copy {
  display: flex;
  min-width: 0;
  flex: 1;
  flex-direction: column;
}
.submission-guide-copy strong {
  color: var(--app-heading);
  font-size: var(--app-text-md);
}
.submission-guide-copy span,
.submission-guide-copy small {
  margin-top: 2px;
  color: var(--app-muted);
  font-size: var(--app-text-sm);
  line-height: 1.55;
}
.submission-guide-copy small {
  color: var(--app-muted);
}
.submission-guide-pill {
  flex: 0 0 auto;
  padding: 6px 10px;
  border-radius: var(--app-radius-chip);
  color: var(--app-primary);
  background: var(--app-surface-card);
  font-size: var(--app-text-sm);
  font-weight: 700;
}
.identity-query-panel {
  margin-top: 12px;
  padding: 18px 20px;
  border: 1px solid color-mix(in srgb, var(--app-text-placeholder) 24%, transparent);
  border-radius: var(--app-radius-card);
  background: color-mix(in srgb, var(--app-surface-card) 90%, transparent);
  box-shadow: var(--app-shadow-pop);
  backdrop-filter: blur(16px);
}
.identity-query-panel.is-recognized {
  border-color: color-mix(in srgb, var(--app-success) 22%, transparent);
  background: color-mix(in srgb, var(--app-surface-sunken) 92%, transparent);
}
.identity-query-heading,
.identity-query-copy,
.identity-query-actions {
  display: flex;
  align-items: center;
}
.identity-query-heading {
  justify-content: space-between;
  gap: 18px;
}
.identity-query-copy {
  min-width: 0;
  gap: 11px;
}
.identity-step-mark {
  display: grid;
  width: 36px;
  height: 36px;
  flex: 0 0 36px;
  place-items: center;
  border-radius: var(--app-radius-card);
  color: var(--app-primary);
  background: var(--app-info-soft);
  font-size: var(--app-text-base);
  font-weight: 800;
}
.identity-step-mark.is-recognized {
  color: var(--app-success);
  background: var(--app-success-soft);
}
.identity-query-copy > div {
  display: flex;
  min-width: 0;
  flex-direction: column;
}
.identity-query-copy strong {
  color: var(--app-heading);
  font-size: var(--app-text-lg);
}
.identity-query-copy small {
  margin-top: 3px;
  color: var(--app-muted);
  font-size: var(--app-text-sm);
}
.identity-query-actions {
  flex: 0 0 auto;
  gap: 5px;
}
.identity-code-pill {
  padding: 6px 10px;
  border-radius: var(--app-radius-chip);
  color: var(--app-primary);
  background: var(--app-info-soft);
  font-size: var(--app-text-sm);
  font-weight: 700;
  letter-spacing: 0.04em;
}
.identity-change-button {
  padding-right: 7px;
  padding-left: 7px;
  color: var(--app-muted);
  font-size: var(--app-text-base);
}
.identity-link-form {
  display: grid;
  gap: 14px;
}
.scheme-summary-card {
  margin-top: 12px;
  padding: 14px;
  border: 1px solid color-mix(in srgb, var(--app-primary) 18%, var(--app-border));
  border-radius: var(--app-radius-card);
  background: color-mix(in srgb, var(--app-primary-soft) 24%, var(--app-card));
  box-shadow: var(--app-shadow-sm);
}
.scheme-summary-heading {
  display: flex;
  align-items: center;
  gap: 10px;
}
.scheme-summary-heading > div {
  display: flex;
  min-width: 0;
  flex-direction: column;
}
.scheme-summary-heading strong {
  color: var(--app-heading);
  font-size: var(--app-text-md);
}
.scheme-summary-heading small {
  margin-top: 2px;
  color: var(--app-muted);
  font-size: var(--app-text-sm);
}
.scheme-summary-mark {
  display: grid;
  width: 30px;
  height: 30px;
  flex: 0 0 30px;
  place-items: center;
  border-radius: var(--app-radius-card);
  color: var(--app-primary);
  background: var(--app-primary-soft);
  font-size: var(--app-text-sm);
  font-weight: 800;
}
.scheme-summary-product,
.scheme-summary-description {
  margin-top: 12px;
  padding: 10px 12px;
  border: 1px solid var(--app-border);
  border-radius: var(--app-radius-card);
  background: color-mix(in srgb, var(--app-card-solid) 62%, transparent);
}
.scheme-summary-product > span,
.scheme-summary-description > span {
  display: block;
  color: var(--app-muted);
  font-size: var(--app-text-xs);
  font-weight: 700;
}
.scheme-summary-product > div,
.scheme-summary-description-content {
  margin-top: 5px;
  color: var(--app-text);
  font-size: var(--app-text-base);
  line-height: 1.65;
  overflow-wrap: anywhere;
}
.scheme-summary-product-plain {
  white-space: pre-wrap;
}
.scheme-summary-description-content {
  white-space: pre-wrap;
}
.scheme-summary-product-rich {
  white-space: normal;
}
.scheme-summary-product-rich :deep(p),
.scheme-summary-product-rich :deep(div) {
  margin: 0 0 5px;
}
.scheme-summary-product-rich :deep(p:last-child),
.scheme-summary-product-rich :deep(div:last-child) {
  margin-bottom: 0;
}
.scheme-summary-product-rich :deep(img),
.form-description :deep(img) {
  display: block;
  max-width: 100%;
  height: auto;
  margin: 10px 0;
  border-radius: var(--app-radius-card);
}
.scheme-summary-product-rich :deep(hr),
.form-description :deep(hr) {
  height: 0;
  margin: 14px 0;
  border: 0;
  border-top: 1px solid color-mix(in srgb, var(--app-border) 88%, transparent);
}
.scheme-summary-description-content :deep(p),
.scheme-summary-description-content :deep(div) {
  margin: 0 0 5px;
}
.scheme-summary-description-content :deep(p:last-child),
.scheme-summary-description-content :deep(div:last-child) {
  margin-bottom: 0;
}
.form-description-card {
  margin-top: 12px;
  padding: 14px;
  border: 1px solid color-mix(in srgb, var(--app-warning) 20%, transparent);
  border-radius: var(--app-radius-card);
  background: color-mix(in srgb, var(--app-warning-soft) 86%, transparent);
  box-shadow: var(--app-shadow-lg);
}
.scheme-submit-alert {
  margin-top: 12px;
  border-radius: var(--app-radius-card);
}
.form-description-heading {
  display: flex;
  align-items: center;
  gap: 10px;
}
.form-description-heading > div {
  display: flex;
  min-width: 0;
  flex-direction: column;
}
.form-description-heading strong {
  color: var(--app-warning);
  font-size: var(--app-text-md);
}
.form-description-heading small {
  margin-top: 2px;
  color: var(--app-warning);
  font-size: var(--app-text-sm);
}
.form-description-mark {
  width: 30px;
  height: 30px;
  flex: 0 0 30px;
  border-radius: var(--app-radius-card);
  color: var(--app-warning);
  background: var(--app-warning-soft);
  font-size: var(--app-text-sm);
}
.form-description-content {
  margin-top: 11px;
  padding: 12px 14px;
  border: 1px solid color-mix(in srgb, var(--app-warning) 16%, transparent);
  border-radius: var(--app-radius-card);
  background: color-mix(in srgb, var(--app-surface-card) 70%, transparent);
}
.form-description {
  min-width: 0;
  color: var(--app-warning);
  font-size: var(--app-text-md);
  line-height: 1.7;
  overflow-wrap: anywhere;
  white-space: pre-wrap;
}
.form-description :deep(p),
.form-description :deep(div) {
  margin: 0 0 6px;
}
.form-description :deep(p:last-child),
.form-description :deep(div:last-child) {
  margin-bottom: 0;
}
.scheme-summary-product-rich :deep(a),
.form-description :deep(a) {
  color: var(--app-primary);
  text-decoration: underline;
  text-underline-offset: 3px;
  overflow-wrap: anywhere;
}
.scheme-summary-product-rich :deep(a:hover),
.form-description :deep(a:hover) {
  opacity: 0.82;
}
.public-form {
  display: grid;
  margin-top: 14px;
  gap: 14px;
}
.public-form :deep(.el-form-item__label) {
  height: auto;
  align-items: flex-start;
  margin-bottom: 6px;
  padding-bottom: 0;
  line-height: 1.4;
}
.form-section {
  padding: 18px 18px 2px;
  border: 1px solid color-mix(in srgb, var(--app-text-placeholder) 22%, transparent);
  border-radius: var(--app-radius-card);
  background: color-mix(in srgb, var(--app-surface-card) 84%, transparent);
  box-shadow: var(--app-shadow-lg);
}
.form-section-heading {
  display: flex;
  align-items: center;
  margin-bottom: 16px;
  gap: 10px;
}
.form-section-step {
  width: 34px;
  height: 34px;
  flex: 0 0 34px;
  border-radius: var(--app-radius-card);
  color: var(--app-primary);
  background: var(--app-info-soft);
  font-size: var(--app-text-xs);
}
.form-section-step.is-money {
  color: var(--app-purple);
  background: var(--app-purple-soft);
}
.form-section-step.is-submit {
  color: var(--app-success);
  background: var(--app-success-soft);
}
.form-section-heading > div {
  display: flex;
  min-width: 0;
  flex-direction: column;
}
.form-section-heading strong {
  color: var(--app-heading);
  font-size: var(--app-text-md);
}
.form-section-heading small {
  margin-top: 2px;
  color: var(--app-muted);
  font-size: var(--app-text-sm);
}
.form-section-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 0 14px;
}
.public-form :deep(.el-form-item) {
  margin-bottom: 16px;
}
.public-form :deep(.el-form-item__label) {
  color: var(--app-text);
  font-size: var(--app-text-base);
  font-weight: 650;
}
.public-form :deep(.el-input__wrapper),
.public-form :deep(.el-select__wrapper),
.public-form :deep(.el-textarea__inner) {
  border-radius: var(--app-radius-card);
  background: color-mix(in srgb, var(--app-surface-sunken) 92%, transparent);
  box-shadow: 0 0 0 1px var(--app-border-soft) inset;
  transition: 0.18s ease;
}
.public-form :deep(.el-input__wrapper),
.public-form :deep(.el-select__wrapper) {
  min-height: 44px;
}
.public-form :deep(.el-textarea__inner) {
  padding: 11px 12px;
  line-height: 1.65;
}
.public-form :deep(.el-input__wrapper:hover),
.public-form :deep(.el-select__wrapper:hover),
.public-form :deep(.el-textarea__inner:hover) {
  box-shadow: 0 0 0 1px var(--app-info-border) inset;
}
.public-form :deep(.el-input__wrapper.is-focus),
.public-form :deep(.el-select__wrapper.is-focused),
.public-form :deep(.el-textarea__inner:focus) {
  box-shadow:
    0 0 0 1px var(--app-info-border) inset,
    0 0 0 3px color-mix(in srgb, var(--app-primary) 10%, transparent);
}
.public-form :deep(.is-disabled .el-input__wrapper),
.public-form :deep(.is-disabled.el-select__wrapper),
.public-form :deep(.el-textarea.is-disabled .el-textarea__inner) {
  background: var(--app-surface-sunken);
}
.public-form :deep(.el-select),
.public-form :deep(.el-date-editor),
.public-form :deep(.el-input-number) {
  width: 100%;
}
.dispatch-status-options {
  width: 100%;
  margin-bottom: 0;
  grid-template-columns: repeat(5, minmax(0, 1fr));
}
.span-two {
  grid-column: 1 / -1;
}
.amount-options {
  display: flex;
  flex-wrap: wrap;
  gap: 7px;
}
.amount-options :deep(.el-radio-button__inner) {
  border: 1px solid var(--app-border-soft) !important;
  border-radius: var(--app-radius-card) !important;
  box-shadow: none !important;
}
.amount-options :deep(.el-radio-button__original-radio:checked + .el-radio-button__inner) {
  border-color: var(--app-info-border) !important;
  color: var(--app-primary);
  background: var(--app-info-soft);
}
.field-help {
  margin-top: 5px;
  color: var(--app-muted);
  font-size: var(--app-text-base);
}
.submit-area {
  display: flex;
  justify-content: flex-end;
  padding-top: 2px;
  padding-bottom: 16px;
  gap: 9px;
}
.submit-area :deep(.el-button) {
  min-height: 44px;
  border-radius: var(--app-radius-card);
  padding-right: 22px;
  padding-left: 22px;
}
.submit-area :deep(.el-button:last-child) {
  min-width: 160px;
  border: 0;
  background: linear-gradient(135deg, var(--app-primary), var(--app-primary));
  box-shadow: var(--app-shadow-md);
}
.submit-mode-switch {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 14px;
  padding: 12px 16px;
  border: 1px solid var(--app-border);
  border-radius: var(--app-radius-card);
  background: color-mix(in srgb, var(--app-surface-card) 84%, transparent);
  box-shadow: var(--app-shadow-lg);
  gap: 12px;
}
.submit-mode-copy {
  display: flex;
  min-width: 0;
  flex-direction: column;
}
.submit-mode-copy strong {
  color: var(--app-heading);
  font-size: var(--app-text-md);
}
.submit-mode-copy small {
  margin-top: 2px;
  color: var(--app-muted);
  font-size: var(--app-text-sm);
}
.submit-mode-switch :deep(.el-segmented) {
  --el-segmented-item-selected-color: var(--app-primary);
  --el-segmented-item-selected-bg-color: var(--app-surface-card);
  flex: 0 0 auto;
  border-radius: var(--app-radius-control);
}
.batch-submit-panel {
  display: flex;
  flex-direction: column;
  gap: 14px;
}
.batch-submit-panel .form-section {
  margin-top: 0;
}
.batch-paste-input :deep(.el-textarea__inner) {
  font-family: 'JetBrains Mono', 'Cascadia Mono', Consolas, monospace;
  font-size: var(--app-text-base);
  line-height: 1.7;
}
.batch-toolbar {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  padding-bottom: 16px;
  gap: 9px;
}
.batch-toolbar-hint {
  margin-left: auto;
  color: var(--app-muted);
  font-size: var(--app-text-sm);
}
.batch-table-wrap {
  overflow-x: auto;
  padding-bottom: 16px;
}
.batch-table {
  width: 100%;
  border-collapse: collapse;
  font-size: var(--app-text-base);
}
.batch-table th,
.batch-table td {
  padding: 8px 9px;
  border-bottom: 1px solid var(--app-border-soft);
  text-align: left;
  vertical-align: middle;
}
.batch-table thead th {
  position: sticky;
  top: 0;
  z-index: 1;
  color: var(--app-muted);
  background: color-mix(in srgb, var(--app-surface-card) 96%, transparent);
  font-size: var(--app-text-sm);
  font-weight: 650;
  white-space: nowrap;
}
.batch-table tbody tr:hover td {
  background: color-mix(in srgb, var(--app-primary) 4%, transparent);
}
.batch-table tbody tr.is-error td {
  background: color-mix(in srgb, var(--app-danger) 7%, transparent);
}
.batch-table tbody tr.is-success td {
  background: color-mix(in srgb, var(--app-success) 8%, transparent);
}
.batch-col-index {
  width: 46px;
  color: var(--app-muted);
  text-align: center;
}
.batch-table td .el-input__wrapper,
.batch-table td .money-formula-input .el-input__wrapper {
  padding-right: 6px;
  padding-left: 6px;
}
.batch-table td .el-input__inner {
  font-size: var(--app-text-base);
}
.batch-col-status {
  width: 170px;
}
.batch-col-action {
  width: 70px;
}
.batch-status-success {
  color: var(--app-success);
  font-size: var(--app-text-sm);
  font-weight: 650;
}
.batch-status-error {
  color: var(--app-danger);
  font-size: var(--app-text-sm);
}
.batch-status-pending {
  color: var(--app-muted);
  font-size: var(--app-text-sm);
}
.batch-submit-area {
  padding-bottom: 4px;
}
.batch-submit-area :deep(.el-button) {
  min-width: 200px;
  border: 0;
  background: linear-gradient(135deg, var(--app-primary), var(--app-primary));
  box-shadow: var(--app-shadow-md);
}
.history-card {
  margin-top: 16px;
}
.history-card :deep(.el-empty) {
  padding: 22px 0 16px;
}
.history-card :deep(.el-empty__image) {
  width: 48px;
}
.history-card :deep(.el-empty__description) {
  margin-top: 8px;
}
.payout-card {
  box-shadow: var(--app-shadow-pop);
}
.history-title {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 14px;
  gap: 14px;
}
.history-title-copy {
  display: flex;
  min-width: 0;
  align-items: center;
  gap: 10px;
}
.history-title-copy > div {
  display: flex;
  min-width: 0;
  flex-direction: column;
  gap: 3px;
}
.history-title-mark {
  width: 36px;
  height: 36px;
  flex: 0 0 36px;
  border-radius: var(--app-radius-card);
  font-size: var(--app-text-base);
}
.history-title-mark.is-payout {
  color: var(--app-purple);
  background: var(--app-purple-soft);
}
.history-title-mark.is-order {
  color: var(--app-primary);
  background: var(--app-info-soft);
}
.history-title strong {
  color: var(--app-heading);
  font-size: var(--app-text-lg);
}
.history-title :deep(.el-button) {
  border-radius: var(--app-radius-card);
}
.payout-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  min-height: 62px;
  margin-top: 9px;
  padding: 12px 14px;
  border: 1px solid var(--app-border-soft);
  border-radius: var(--app-radius-card);
  background: color-mix(in srgb, var(--app-surface-sunken) 82%, transparent);
  gap: 10px;
}
.payout-row > div {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 7px;
}
.payout-row span {
  width: 100%;
  color: var(--app-muted);
  font-size: var(--app-text-base);
}
.payout-form {
  display: grid;
  grid-template-columns: repeat(2, 1fr);
  margin-top: 14px;
  gap: 0 12px;
}
.payout-form :deep(.el-select) {
  width: 100%;
}
.history-title span {
  color: var(--app-muted);
  font-size: var(--app-text-base);
}
.order-item {
  margin-top: 10px;
  padding: 15px;
  border: 1px solid var(--app-border-soft);
  border-radius: var(--app-radius-card);
  background: color-mix(in srgb, var(--app-surface-sunken) 84%, transparent);
  transition: 0.18s ease;
}
.order-item:hover {
  border-color: var(--app-info-border);
  background: var(--app-surface-card);
  box-shadow: var(--app-shadow-lg);
}
.order-main,
.order-info,
.order-actions {
  display: flex;
}
.order-main {
  align-items: flex-start;
  justify-content: space-between;
  gap: 10px;
}
.order-main > div {
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.order-main span,
.order-info {
  color: var(--app-muted);
  font-size: var(--app-text-base);
}
.order-info {
  flex-wrap: wrap;
  margin-top: 10px;
  gap: 7px 14px;
}
.order-actions {
  justify-content: flex-end;
  margin-top: 10px;
  gap: 7px;
}
.order-actions :deep(.el-button) {
  height: 28px;
  border-radius: var(--app-radius-control);
  font-size: var(--app-text-xs);
  font-weight: 650;
}
.public-status-pill {
  display: inline-flex;
  align-items: center;
  height: 26px;
  padding: 0 8px;
  border: 1px solid transparent;
  border-radius: var(--app-radius-control);
  color: var(--app-muted);
  background: var(--app-surface-subtle);
  font-size: var(--app-text-xs);
  font-weight: 700;
  white-space: nowrap;
}
.public-status-pill::before {
  width: 5px;
  height: 5px;
  margin-right: 5px;
  border-radius: 50%;
  background: var(--app-text-placeholder);
  content: '';
}
.public-status-pill.is-ok {
  color: var(--app-success);
  background: var(--app-success-soft);
}
.public-status-pill.is-ok::before {
  background: var(--app-success);
}
.public-status-pill.is-pending {
  color: var(--app-warning);
  background: var(--app-warning-soft);
}
.public-status-pill.is-pending::before {
  background: var(--app-warning);
}
.public-status-pill.is-warn {
  color: var(--app-danger);
  background: var(--app-danger-soft);
}
.public-status-pill.is-warn::before {
  background: var(--app-danger);
}
.public-status-pill.is-muted {
  color: var(--app-muted);
  background: var(--app-surface-subtle);
}
footer {
  padding-top: 18px;
  color: var(--app-muted);
  font-size: var(--app-text-base);
  text-align: center;
}
:global(.public-dialog.el-dialog) {
  overflow: hidden;
  border: 1px solid color-mix(in srgb, var(--app-text-placeholder) 24%, transparent);
  border-radius: var(--app-radius-card);
  background: color-mix(in srgb, var(--app-surface-card) 96%, transparent);
  box-shadow: var(--app-shadow-pop);
  backdrop-filter: blur(18px);
}
:global(.public-dialog .el-dialog__header) {
  padding: 18px 20px 14px;
  border-bottom: 1px solid var(--app-surface-muted);
}
:global(.public-dialog .el-dialog__title) {
  color: var(--app-heading);
  font-weight: 700;
}
:global(.public-dialog .el-dialog__body) {
  padding: 18px 20px;
}
:global(.public-dialog .el-dialog__footer) {
  padding: 13px 20px 18px;
  border-top: 1px solid var(--app-surface-muted);
}
:global(.public-dialog .el-button) {
  border-radius: var(--app-radius-card);
}
@media (max-width: 560px) {
  .public-page {
    --el-font-size-extra-large: 24px;
    --el-font-size-large: 22px;
    --el-font-size-medium: 20px;
    --el-font-size-base: 18px;
    --el-font-size-small: 17px;
    --el-font-size-extra-small: 16px;
    padding: 13px 10px 26px;
    font-size: var(--app-text-xl);
  }
  .public-header {
    align-items: flex-start;
  }
  .public-header-pill {
    display: none;
  }
  .form-section-grid {
    grid-template-columns: 1fr;
  }
  .span-two {
    grid-column: 1;
  }
  .form-card,
  .history-card {
    padding: 13px;
    border-radius: var(--app-radius-card);
  }
  .submission-guide {
    align-items: flex-start;
    padding: 13px;
  }
  .submission-guide-pill {
    display: none;
  }
  .identity-query-panel {
    padding: 15px;
    border-radius: var(--app-radius-card);
  }
  .identity-query-heading {
    align-items: flex-start;
    flex-direction: column;
  }
  .identity-query-actions {
    width: 100%;
    justify-content: space-between;
    padding-left: 47px;
  }
  .form-description-card {
    padding: 12px;
    border-radius: var(--app-radius-card);
  }
  .form-description-content {
    padding: 11px 12px;
    border-radius: var(--app-radius-card);
  }
  .form-section {
    padding: 14px 14px 1px;
    border-radius: var(--app-radius-card);
  }
  .form-section-heading {
    align-items: flex-start;
  }
  .dispatch-status-options {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
  .history-title {
    align-items: flex-start;
    flex-direction: column;
    gap: 10px;
  }
  .history-title > :deep(.el-button),
  .history-title > :deep(.el-tag) {
    margin-left: 46px;
  }
  .payout-row {
    align-items: flex-start;
    flex-direction: column;
    padding: 12px;
  }
  .payout-form {
    grid-template-columns: 1fr;
  }
  .submit-area :deep(.el-button) {
    flex: 1;
    min-width: 0;
    padding-right: 8px;
    padding-left: 8px;
  }
}

.product-option-list {
  display: flex;
  width: 100%;
  flex-direction: column;
  gap: 8px;
}

.product-option-list.is-compact {
  gap: 6px;
}

.product-option-item {
  display: inline-flex;
  align-items: center;
  max-width: 100%;
  min-height: 32px;
  padding: 6px 14px;
  border: 1px solid var(--app-border);
  border-radius: 8px;
  background: var(--app-surface-card);
  color: var(--app-text-strong);
  font-size: 13px;
  line-height: 1.4;
  text-align: left;
  white-space: normal;
  word-break: break-all;
  cursor: pointer;
  transition:
    background 0.16s ease,
    border-color 0.16s ease,
    color 0.16s ease;
}

.product-option-item.is-selected {
  border-color: color-mix(in srgb, var(--app-primary) 55%, transparent);
  background: color-mix(in srgb, var(--app-primary) 10%, transparent);
  color: var(--app-primary);
  font-weight: 600;
}

.product-option-item:disabled {
  opacity: 0.55;
  cursor: not-allowed;
}

.product-option-list.is-compact .product-option-item {
  min-height: 26px;
  padding: 3px 10px;
  font-size: 12px;
}
</style>
