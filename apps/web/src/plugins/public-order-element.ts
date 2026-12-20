import type { App } from 'vue';
import { ElAlert as ElAlertPlugin } from 'element-plus/es/components/alert/index';
import 'element-plus/es/components/alert/style/css';
import { ElButton as ElButtonPlugin } from 'element-plus/es/components/button/index';
import 'element-plus/es/components/button/style/css';
import { ElDatePicker as ElDatePickerPlugin } from 'element-plus/es/components/date-picker/index';
import 'element-plus/es/components/date-picker/style/css';
import { ElDialog as ElDialogPlugin } from 'element-plus/es/components/dialog/index';
import 'element-plus/es/components/dialog/style/css';
import { ElEmpty as ElEmptyPlugin } from 'element-plus/es/components/empty/index';
import 'element-plus/es/components/empty/style/css';
import { ElForm as ElFormPlugin } from 'element-plus/es/components/form/index';
import 'element-plus/es/components/form/style/css';
import { ElInput as ElInputPlugin } from 'element-plus/es/components/input/index';
import 'element-plus/es/components/input/style/css';
import { ElInputNumber as ElInputNumberPlugin } from 'element-plus/es/components/input-number/index';
import 'element-plus/es/components/input-number/style/css';
import { ElLoading as ElLoadingPlugin } from 'element-plus/es/components/loading/index';
import 'element-plus/es/components/loading/style/css';
import 'element-plus/es/components/message/style/css';
import 'element-plus/es/components/message-box/style/css';
import { ElRadioGroup, ElRadioButton } from 'element-plus/es/components/radio/index';
import 'element-plus/es/components/radio/style/css';
import { ElResult as ElResultPlugin } from 'element-plus/es/components/result/index';
import 'element-plus/es/components/result/style/css';
import { ElSegmented as ElSegmentedPlugin } from 'element-plus/es/components/segmented/index';
import 'element-plus/es/components/segmented/style/css';
import {
  ElOption as ElOptionPlugin,
  ElSelect as ElSelectPlugin,
} from 'element-plus/es/components/select/index';
import 'element-plus/es/components/select/style/css';
import { ElSwitch as ElSwitchPlugin } from 'element-plus/es/components/switch/index';
import 'element-plus/es/components/switch/style/css';
import { ElTag as ElTagPlugin } from 'element-plus/es/components/tag/index';
import 'element-plus/es/components/tag/style/css';

export const installPublicOrderUi = (app: App) => {
  app.component('ElRadioGroup', ElRadioGroup);
  app.component('ElRadioButton', ElRadioButton);
  [
    ElLoadingPlugin,
    ElFormPlugin,
    ElSelectPlugin,
    ElAlertPlugin,
    ElButtonPlugin,
    ElDatePickerPlugin,
    ElDialogPlugin,
    ElEmptyPlugin,
    ElInputPlugin,
    ElInputNumberPlugin,
    ElResultPlugin,
    ElSegmentedPlugin,
    ElOptionPlugin,
    ElSwitchPlugin,
    ElTagPlugin,
  ].forEach((plugin) => app.use(plugin));
};
