import { STORAGE_KEYS } from '../shared/constants.js';
import { applyTheme } from '../shared/format-utils.js';
import { getKey, subscribe } from '../shared/storage.js';
import { initPopup } from './popup.controller.js';

async function bootstrap() {
  const settings = await getKey(STORAGE_KEYS.SETTINGS);
  applyTheme(settings?.theme || 'system');

  subscribe([STORAGE_KEYS.SETTINGS], async () => {
    const next = await getKey(STORAGE_KEYS.SETTINGS);
    applyTheme(next?.theme || 'system');
  });

  if (typeof initPopup === 'function') {
    await initPopup();
  }
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', () => void bootstrap(), { once: true });
} else {
  void bootstrap();
}
