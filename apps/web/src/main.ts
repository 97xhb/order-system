import { createApp, nextTick } from 'vue';
import App from './App.vue';
import { installPublicOrderUi } from './plugins/public-order-element';
import router from './router';
import { pinia } from './stores/pinia';
import './style.css';

const app = createApp(App);
app.use(pinia);
const isPublicOrderEntry = document.documentElement.dataset.publicEntry === 'form';
const systemSettingsLoading = import('./stores/system').then(async ({ useSystemStore }) => {
  const system = useSystemStore(pinia);
  await system.loadPublicSettings();
  return system;
});

if (isPublicOrderEntry) {
  installPublicOrderUi(app);
  app.use(router);
  await router.isReady();
  const system = await systemSettingsLoading;
  const formTitle = system.systemName || '在线报单';
  document.title = `填写下单信息 - ${formTitle}`;
  const entryShell = document.getElementById('public-entry-shell');
  if (entryShell) {
    const brandMark = entryShell.querySelector<HTMLElement>('.entry-brand');
    const title = entryShell.querySelector<HTMLElement>('.entry-header strong');
    const headerPill = entryShell.querySelector<HTMLElement>('.entry-header-pill');
    if (brandMark) {
      brandMark.textContent = system.brandMarkText || '浪姐';
      brandMark.style.background = system.themePrimary || '#4f7ef0';
    }
    if (title) title.textContent = formTitle;
    if (headerPill) {
      headerPill.style.color = system.themePrimary || '#4f7ef0';
      headerPill.style.borderColor = `${system.themePrimary || '#4f7ef0'}2e`;
    }
  }
  app.mount('#app');
  await nextTick();
  document.documentElement.removeAttribute('data-public-entry');
  if (entryShell) entryShell.hidden = true;
} else {
  await import('./plugins/admin-ui').then(({ installAdminUi }) => installAdminUi(app));
  app.use(router);
  await router.isReady();
  await systemSettingsLoading;
  app.mount('#app');
}
