<script setup lang="ts">
import {
  ChatDotRound,
  Connection,
  Delete,
  EditPen,
  Link,
  Plus,
  Promotion,
} from '@element-plus/icons-vue';
import { ElMessage, ElMessageBox } from 'element-plus';
import { computed, onMounted, reactive, ref } from 'vue';
import { getApiErrorMessage } from '../lib/api-error';
import { http } from '../lib/http';

type ChannelType = 'DINGTALK' | 'WECOM' | 'PUSHPLUS' | 'CUSTOM';

interface NotificationChannel {
  id: string;
  name: string;
  type: ChannelType;
  endpoint: string;
  secret: string;
  secretConfigured: boolean;
  enabled: boolean;
}

interface NotificationRule {
  event: string;
  eventLabel: string;
  enabled: boolean;
  titleTemplate: string;
  bodyTemplate: string;
  channelIds: string[];
  updatedAt: string | null;
}

interface NotificationVariable {
  key: string;
  label: string;
  description: string;
  group: 'general' | 'order' | 'change';
}

const channelTypeOptions: Array<{
  value: ChannelType;
  label: string;
  hint: string;
  placeholder: string;
}> = [
  {
    value: 'DINGTALK',
    label: '钉钉机器人',
    hint: '填钉钉群机器人的 Webhook 地址，可选加签密钥。',
    placeholder: 'https://oapi.dingtalk.com/robot/send?access_token=xxx',
  },
  {
    value: 'WECOM',
    label: '企业微信机器人',
    hint: '填企业微信群机器人的 Webhook 地址。',
    placeholder: 'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=xxx',
  },
  {
    value: 'PUSHPLUS',
    label: 'PushPlus',
    hint: '填 PushPlus 的 Token，接口地址可留空使用官方默认。',
    placeholder: '填写 PushPlus Token',
  },
  {
    value: 'CUSTOM',
    label: '自定义 Webhook',
    hint: '任意支持 POST JSON 的地址，会收到标题、正文与订单信息。',
    placeholder: 'https://example.com/hooks/order',
  },
];

const variableGroups: Array<{
  key: 'general' | 'order' | 'change';
  label: string;
}> = [
  { key: 'general', label: '通用' },
  { key: 'order', label: '订单' },
  { key: 'change', label: '变更' },
];

const VARIABLE_HINT = '{{变量}}';

const channels = ref<NotificationChannel[]>([]);
const rules = ref<NotificationRule[]>([]);
const variables = ref<NotificationVariable[]>([]);
const eventDescriptions = ref<Record<string, string>>({});
const loading = ref(false);
const savingRuleEvent = ref('');
const testingChannelId = ref('');

const dialogVisible = ref(false);
const dialogMode = ref<'create' | 'edit'>('create');
const channelForm = reactive({
  id: '',
  name: '',
  type: 'DINGTALK' as ChannelType,
  endpoint: '',
  secret: '',
  enabled: true,
});

/** 最近一次聚焦的标题/正文输入框，点击变量时插入到这里。 */
const activeInput = ref<HTMLInputElement | HTMLTextAreaElement | null>(null);

const rememberInput = (event: FocusEvent) => {
  const element = event.target;
  if (element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement) {
    activeInput.value = element;
  }
};

const channelTypeLabel = (type: ChannelType) =>
  channelTypeOptions.find((option) => option.value === type)?.label ?? type;

const channelTypeIcon = (type: ChannelType) => {
  if (type === 'DINGTALK') return Promotion;
  if (type === 'WECOM') return ChatDotRound;
  if (type === 'PUSHPLUS') return Connection;
  return Link;
};

const currentTypeOption = computed(
  () =>
    channelTypeOptions.find((option) => option.value === channelForm.type) ??
    channelTypeOptions[0],
);

/** PushPlus 填 Token，其余渠道填地址，这里用同一个输入框切换。 */
const channelAddress = computed({
  get: () =>
    channelForm.type === 'PUSHPLUS'
      ? channelForm.secret
      : channelForm.endpoint,
  set: (value: string) => {
    if (channelForm.type === 'PUSHPLUS') {
      channelForm.secret = value;
    } else {
      channelForm.endpoint = value;
    }
  },
});

const loadAll = async () => {
  loading.value = true;
  try {
    const [channelResponse, ruleResponse, variableResponse] = await Promise.all([
      http.get<NotificationChannel[]>('/admin/notifications/channels'),
      http.get<NotificationRule[]>('/admin/notifications/rules'),
      http.get<{
        variables: NotificationVariable[];
        events: Array<{ event: string; label: string; description: string }>;
      }>('/admin/notifications/variables'),
    ]);
    channels.value = channelResponse.data;
    rules.value = ruleResponse.data;
    variables.value = variableResponse.data.variables;
    eventDescriptions.value = Object.fromEntries(
      variableResponse.data.events.map((item) => [item.event, item.description]),
    );
  } catch (error) {
    ElMessage.error(getApiErrorMessage(error, '通知设置加载失败'));
  } finally {
    loading.value = false;
  }
};

const openCreateDialog = () => {
  dialogMode.value = 'create';
  Object.assign(channelForm, {
    id: '',
    name: '',
    type: 'DINGTALK' as ChannelType,
    endpoint: '',
    secret: '',
    enabled: true,
  });
  dialogVisible.value = true;
};

const openEditDialog = (channel: NotificationChannel) => {
  dialogMode.value = 'edit';
  Object.assign(channelForm, {
    id: channel.id,
    name: channel.name,
    type: channel.type,
    endpoint: channel.endpoint,
    secret: '',
    enabled: channel.enabled,
  });
  dialogVisible.value = true;
};

const saveChannel = async () => {
  const name = channelForm.name.trim();
  if (!name) {
    ElMessage.warning('请填写渠道名称');
    return;
  }
  const payload: Record<string, unknown> = {
    name,
    type: channelForm.type,
    enabled: channelForm.enabled,
  };
  if (channelForm.endpoint.trim()) payload.endpoint = channelForm.endpoint.trim();
  if (channelForm.type === 'PUSHPLUS') {
    if (!channelForm.secret.trim()) {
      ElMessage.warning('PushPlus 需要填写 Token');
      return;
    }
    payload.secret = channelForm.secret.trim();
  } else if (channelForm.secret.trim()) {
    payload.secret = channelForm.secret.trim();
  } else if (dialogMode.value === 'edit') {
    payload.secret = '';
  }

  try {
    if (dialogMode.value === 'create') {
      await http.post('/admin/notifications/channels', payload);
      ElMessage.success('通知渠道已新增');
    } else {
      await http.patch(
        `/admin/notifications/channels/${channelForm.id}`,
        payload,
      );
      ElMessage.success('通知渠道已更新');
    }
    dialogVisible.value = false;
    await loadAll();
  } catch (error) {
    ElMessage.error(getApiErrorMessage(error, '保存通知渠道失败'));
  }
};

const removeChannel = async (channel: NotificationChannel) => {
  try {
    await ElMessageBox.confirm(
      `确定删除通知渠道「${channel.name}」吗？删除后相关事件将不再推送到该渠道。`,
      '删除通知渠道',
      { type: 'warning', confirmButtonText: '删除', cancelButtonText: '取消' },
    );
  } catch {
    return;
  }
  try {
    await http.delete(`/admin/notifications/channels/${channel.id}`);
    ElMessage.success('通知渠道已删除');
    await loadAll();
  } catch (error) {
    ElMessage.error(getApiErrorMessage(error, '删除通知渠道失败'));
  }
};

const testChannel = async (channel: NotificationChannel) => {
  testingChannelId.value = channel.id;
  try {
    const response = await http.post<{ success: boolean; message: string }>(
      `/admin/notifications/channels/${channel.id}/test`,
    );
    if (response.data.success) {
      ElMessage.success('测试消息已发送，请到对应渠道查看');
    } else {
      ElMessage.error(`测试发送失败：${response.data.message}`);
    }
  } catch (error) {
    ElMessage.error(getApiErrorMessage(error, '测试发送失败'));
  } finally {
    testingChannelId.value = '';
  }
};

const saveRule = async (rule: NotificationRule) => {
  savingRuleEvent.value = rule.event;
  try {
    await http.patch(`/admin/notifications/rules/${rule.event}`, {
      enabled: rule.enabled,
      titleTemplate: rule.titleTemplate,
      bodyTemplate: rule.bodyTemplate,
      channelIds: rule.channelIds,
    });
    ElMessage.success(`「${rule.eventLabel}」规则已保存`);
  } catch (error) {
    ElMessage.error(getApiErrorMessage(error, '保存通知规则失败'));
  } finally {
    savingRuleEvent.value = '';
  }
};

/** 点击变量，把 {{变量}} 插入到光标处；没聚焦过输入框时插到第一条规则正文末尾。 */
const insertVariable = (key: string) => {
  const token = `{{${key}}}`;
  const element = activeInput.value;
  if (!element || !element.isConnected) {
    const rule = rules.value.find((item) => item.enabled) ?? rules.value[0];
    if (!rule) return;
    rule.bodyTemplate = `${rule.bodyTemplate}${token}`;
    ElMessage.info(`已插入到「${rule.eventLabel}」正文末尾`);
    return;
  }
  const start = element.selectionStart ?? element.value.length;
  const end = element.selectionEnd ?? start;
  element.setRangeText(token, start, end, 'end');
  element.dispatchEvent(new Event('input', { bubbles: true }));
  void Promise.resolve().then(() => {
    element.focus();
    const cursor = start + token.length;
    element.setSelectionRange(cursor, cursor);
  });
};

onMounted(loadAll);
</script>

<template>
  <div v-loading="loading" class="notification-settings-view">
    <section class="notification-block notification-channels">
      <div class="notification-block-heading">
        <div>
          <h2>推送渠道</h2>
          <p>通知可以同时推送到多个渠道；不配置渠道时消息只进入后台右下角的通知中心。</p>
        </div>
        <el-button round type="primary" :icon="Plus" @click="openCreateDialog">
          新增渠道
        </el-button>
      </div>

      <div v-if="!channels.length" class="notification-empty-card">
        <strong>还没有配置推送渠道</strong>
        <span>先新增一个渠道，例如钉钉群机器人，再回到下面的事件规则里勾选它。</span>
      </div>

      <div v-else class="notification-channel-grid">
        <article
          v-for="channel in channels"
          :key="channel.id"
          class="notification-channel-card"
          :class="{ 'is-disabled': !channel.enabled }"
        >
          <div class="notification-channel-top">
            <span class="notification-channel-icon">
              <el-icon>
                <component :is="channelTypeIcon(channel.type)" />
              </el-icon>
            </span>
            <div class="notification-channel-name">
              <strong>{{ channel.name }}</strong>
              <small>{{ channelTypeLabel(channel.type) }}</small>
            </div>
            <el-tag
              size="small"
              round
              effect="plain"
              :type="channel.enabled ? 'success' : 'info'"
            >
              {{ channel.enabled ? '已启用' : '已停用' }}
            </el-tag>
          </div>
          <p class="notification-channel-endpoint">
            {{ channel.endpoint || '使用默认接口地址' }}
          </p>
          <p v-if="channel.secretConfigured" class="notification-channel-secret">
            密钥已配置
          </p>
          <div class="notification-channel-actions">
            <el-button
              size="small"
              round
              plain
              :loading="testingChannelId === channel.id"
              @click="testChannel(channel)"
            >
              发送测试
            </el-button>
            <el-button
              size="small"
              round
              plain
              :icon="EditPen"
              @click="openEditDialog(channel)"
            >
              编辑
            </el-button>
            <el-button
              size="small"
              round
              plain
              type="danger"
              :icon="Delete"
              @click="removeChannel(channel)"
            >
              删除
            </el-button>
          </div>
        </article>
      </div>
    </section>

    <section class="notification-block notification-rules">
      <div class="notification-block-heading">
        <div>
          <h2>事件规则</h2>
          <p>
            每个事件独立开关与模板，点击右侧变量即可插入标题或正文。
          </p>
        </div>
      </div>

      <div class="notification-rule-list">
        <article
          v-for="rule in rules"
          :key="rule.event"
          class="notification-rule-card"
          :class="{ 'is-disabled': !rule.enabled }"
        >
          <header class="notification-rule-header">
            <div class="notification-rule-title">
              <h3>{{ rule.eventLabel }}</h3>
              <span>{{ eventDescriptions[rule.event] }}</span>
            </div>
            <div class="notification-rule-tools">
              <el-button
                size="small"
                round
                type="primary"
                plain
                :loading="savingRuleEvent === rule.event"
                @click="saveRule(rule)"
              >
                保存
              </el-button>
              <el-switch v-model="rule.enabled" size="small" />
            </div>
          </header>

          <div class="notification-rule-body">
            <el-form label-position="top" class="notification-rule-form">
              <el-form-item label="通知标题">
                <el-input
                  v-model="rule.titleTemplate"
                  placeholder="例如：新报单：{{submitter}} 提交了订单 {{orderNo}}"
                  @focus="rememberInput"
                />
              </el-form-item>
              <el-form-item label="通知正文">
                <el-input
                  v-model="rule.bodyTemplate"
                  type="textarea"
                  :autosize="{ minRows: 5, maxRows: 12 }"
                  placeholder="支持多行内容"
                  @focus="rememberInput"
                />
              </el-form-item>
            </el-form>

            <div class="notification-rule-channels">
                <strong>推送到渠道</strong>
                <el-checkbox-group v-model="rule.channelIds">
                  <el-checkbox
                    v-for="channel in channels"
                    :key="channel.id"
                    :value="channel.id"
                    :disabled="!channel.enabled"
                  >
                    {{ channel.name }}
                  </el-checkbox>
                </el-checkbox-group>
              <span v-if="!channels.length" class="notification-channel-none">
                  还没有渠道，消息只会进入站内通知中心。
              </span>
              </div>
          </div>
        </article>
      </div>
    </section>

    <aside class="notification-variable-panel">
      <div class="notification-variable-head">
        <strong>可用变量</strong>
        <span>点击插入到正在编辑的标题或正文</span>
      </div>
      <div
        v-for="group in variableGroups"
        :key="group.key"
        class="notification-variable-group"
      >
        <small>{{ group.label }}</small>
        <div class="notification-variable-tags">
          <button
            v-for="variable in variables.filter((item) => item.group === group.key)"
            :key="variable.key"
            type="button"
            class="notification-variable-tag"
            :title="variable.description"
            @click="insertVariable(variable.key)"
          >
            {{ variable.label }}
          </button>
        </div>
      </div>
      <p class="notification-variable-foot">
        写法为 <code>{{ VARIABLE_HINT }}</code>，发送时自动替换成真实内容。
      </p>
    </aside>

    <el-dialog
      v-model="dialogVisible"
      :title="dialogMode === 'create' ? '新增通知渠道' : '编辑通知渠道'"
      width="520px"
      round
    >
      <el-form label-position="top">
        <el-form-item label="渠道名称">
          <el-input
            v-model="channelForm.name"
            placeholder="例如：运营群钉钉机器人"
          />
        </el-form-item>
        <el-form-item label="渠道类型">
          <el-select v-model="channelForm.type" class="is-full">
            <el-option
              v-for="option in channelTypeOptions"
              :key="option.value"
              :label="option.label"
              :value="option.value"
            />
          </el-select>
          <small class="notification-form-hint">{{
            currentTypeOption.hint
          }}</small>
        </el-form-item>
        <el-form-item
          :label="
            channelForm.type === 'PUSHPLUS' ? 'PushPlus Token' : '推送地址'
          "
        >
          <el-input
            v-model="channelAddress"
            :placeholder="currentTypeOption.placeholder"
          />
        </el-form-item>
        <el-form-item
          v-if="channelForm.type !== 'PUSHPLUS'"
          label="加签密钥 / 附加密钥（可选）"
        >
          <el-input
            v-model="channelForm.secret"
            placeholder="钉钉加签密钥可留空；自定义渠道会作为 X-Notification-Key 发送"
          />
        </el-form-item>
        <el-form-item label="是否启用">
          <el-switch v-model="channelForm.enabled" active-text="启用" />
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button round @click="dialogVisible = false">取消</el-button>
        <el-button round type="primary" @click="saveChannel">保存</el-button>
      </template>
    </el-dialog>
  </div>
</template>

<style scoped>
.notification-settings-view {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 232px;
  align-items: start;
  gap: 16px;
  padding: 0;
}

.notification-channels {
  grid-column: 1 / -1;
}

.notification-block {
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.notification-block-heading {
  display: flex;
  align-items: flex-end;
  justify-content: space-between;
  gap: 14px;
  flex-wrap: wrap;
}

.notification-block-heading h2 {
  margin: 0 0 4px;
  font-size: 16px;
  color: var(--app-text-strong);
}

.notification-block-heading p {
  margin: 0;
  font-size: 12.5px;
  color: var(--app-muted);
}

.notification-block-heading code {
  padding: 1px 6px;
  border-radius: 6px;
  background: color-mix(in srgb, var(--app-primary) 10%, transparent);
  color: var(--app-primary);
}

.notification-channel-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(280px, 1fr));
  gap: 12px;
}

.notification-channel-card {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 14px;
  border-radius: var(--app-radius-card, 12px);
  border: 1px solid var(--app-border);
  background: var(--app-surface-card);
  transition:
    border-color 0.18s ease,
    box-shadow 0.18s ease;
}

.notification-channel-card:hover {
  border-color: color-mix(in srgb, var(--app-primary) 35%, var(--app-border));
  box-shadow: 0 16px 30px -22px rgba(15, 23, 42, 0.5);
}

.notification-channel-card.is-disabled {
  opacity: 0.68;
}

.notification-channel-top {
  display: flex;
  align-items: center;
  gap: 10px;
}

.notification-channel-icon {
  width: 34px;
  height: 34px;
  flex: none;
  border-radius: 10px;
  display: grid;
  place-items: center;
  color: var(--app-primary);
  background: color-mix(in srgb, var(--app-primary) 12%, transparent);
}

.notification-channel-name {
  flex: 1;
  min-width: 0;
}

.notification-channel-name strong {
  display: block;
  font-size: 14px;
  color: var(--app-text-strong);
}

.notification-channel-name small {
  display: block;
  font-size: 11.5px;
  color: var(--app-muted);
}

.notification-channel-endpoint {
  margin: 0;
  font-size: 12px;
  color: var(--app-muted);
  word-break: break-all;
}

.notification-channel-secret {
  margin: 0;
  font-size: 11.5px;
  color: #12a150;
}

.notification-channel-actions {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
  margin-top: auto;
}

.notification-empty-card {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 26px;
  border-radius: var(--app-radius-card, 12px);
  border: 1px dashed var(--app-border);
  background: var(--app-surface-card);
  text-align: center;
}

.notification-empty-card strong {
  font-size: 14px;
  color: var(--app-text-strong);
}

.notification-empty-card span {
  font-size: 12.5px;
  color: var(--app-muted);
}

.notification-rule-list {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 12px;
  align-items: start;
}

@media (max-width: 1800px) {
  .notification-rule-list {
    grid-template-columns: repeat(3, minmax(0, 1fr));
  }
}

@media (max-width: 1500px) {
  .notification-rule-list {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}

@media (max-width: 1024px) {
  .notification-rule-list {
    grid-template-columns: minmax(0, 1fr);
  }
}

.notification-rule-card {
  border-radius: var(--app-radius-card, 12px);
  border: 1px solid var(--app-border);
  background: var(--app-surface-card);
  overflow: hidden;
}

.notification-rule-card.is-disabled .notification-rule-body {
  opacity: 0.55;
}

.notification-rule-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 10px 14px;
  border-bottom: 1px solid var(--app-border);
  background: transparent;
}

.notification-rule-header h3 {
  margin: 0;
  font-size: 14px;
  color: var(--app-text-strong);
}

.notification-rule-title {
  display: flex;
  align-items: baseline;
  gap: 10px;
  min-width: 0;
  flex-wrap: wrap;
}

.notification-rule-title span {
  font-size: 12px;
  color: var(--app-muted);
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
}

.notification-rule-tools {
  display: flex;
  align-items: center;
  gap: 10px;
  flex: none;
}

.notification-rule-body {
  padding: 12px 14px 14px;
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.notification-rule-body :deep(.el-form-item) {
  margin-bottom: 0;
}

.notification-rule-body :deep(.el-form-item__label) {
  padding-bottom: 3px;
  font-size: 12px;
  color: var(--app-muted);
}

.notification-rule-channels {
  display: flex;
  align-items: center;
  gap: 10px;
}

.notification-rule-channels > strong {
  flex: none;
  font-weight: normal;
  font-size: 12px;
  color: var(--app-text-strong);
}

.notification-channel-none {
  font-size: 12px;
  color: var(--app-muted);
}

.notification-variable-panel {
  position: sticky;
  top: 16px;
  display: flex;
  flex-direction: column;
  gap: 12px;
  max-height: calc(100vh - 32px);
  overflow-y: auto;
  padding: 14px;
  border-radius: var(--app-radius-card, 12px);
  border: 1px solid var(--app-border);
  background: var(--app-surface-card);
}

.notification-variable-head strong {
  display: block;
  font-size: 13.5px;
  color: var(--app-text-strong);
}

.notification-variable-head span {
  display: block;
  margin-top: 3px;
  font-size: 11.5px;
  color: var(--app-muted);
}

.notification-variable-group {
}

.notification-variable-group > small {
  display: block;
  margin-bottom: 6px;
  font-size: 11px;
  color: var(--app-muted);
}

.notification-variable-tags {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 6px;
}

.notification-variable-tag {
  height: 28px;
  padding: 0 8px;
  overflow: hidden;
  border-radius: 6px;
  border: 1px solid var(--app-border);
  background: transparent;
  color: var(--app-primary);
  font-size: 12px;
  white-space: nowrap;
  text-overflow: ellipsis;
  cursor: pointer;
  transition:
    background 0.16s ease,
    border-color 0.16s ease;
}

.notification-variable-tag:hover {
  border-color: color-mix(in srgb, var(--app-primary) 45%, var(--app-border));
  background: color-mix(in srgb, var(--app-primary) 10%, transparent);
}

.notification-variable-foot {
  margin: 0;
  padding-top: 10px;
  border-top: 1px solid var(--app-border);
  font-size: 11.5px;
  line-height: 1.6;
  color: var(--app-muted);
}

.notification-variable-foot code {
  padding: 1px 5px;
  border-radius: 6px;
  background: color-mix(in srgb, var(--app-primary) 10%, transparent);
  color: var(--app-primary);
}

.notification-rule-channels {
}

.notification-rule-channels :deep(.el-checkbox-group) {
  display: flex;
  align-items: center;
  gap: 14px;
  flex-wrap: wrap;
}

.notification-form-hint {
  display: block;
  margin-top: 6px;
  font-size: 12px;
  color: var(--app-muted);
}

@media (max-width: 1200px) {
  .notification-settings-view {
    grid-template-columns: minmax(0, 1fr);
  }

  .notification-variable-panel {
    position: static;
    order: 1;
    max-height: none;
    grid-column: 1 / -1;
  }

  .notification-channels {
    order: 0;
  }

  .notification-rules {
    order: 2;
  }

  .notification-rule-body {
    grid-template-columns: minmax(0, 1fr);
  }
}
</style>

