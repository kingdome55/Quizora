export const CONFIG_VERSION = 2;

export const DEFAULT_CONFIG = {
  settingsVersion: CONFIG_VERSION,
  baseUrl: 'https://api.deepseek.com/v1',
  apiKey: '',
  model: 'deepseek-chat',
  minDelay: 1500,
  maxDelay: 3000,
  dryRun: false,
  autoSubmit: true,
  examSkipAnswered: true,
  useCache: true,
  examScrollLoad: false,
  pageHud: false,
  eduMaxAttempts: 3,
  eduUseReference: true,
  eduAutoUnlock: false,
  eduReferenceNoRecord: true
};

const KEY = 'wg_config_v1';

export async function getConfig() {
  const stored = await chrome.storage.local.get(KEY);
  const raw = stored[KEY] || {};
  const version = Number(raw.settingsVersion) || 1;
  if (version < CONFIG_VERSION) {
    // 一次性迁移到新版默认：静默作答、默认 deepseek-chat；
    // 除“跳过已作答”外行为开关全部关闭，保留 API Key/Base URL 等用户数据。
    const migrated = {
      ...DEFAULT_CONFIG,
      ...raw,
      settingsVersion: CONFIG_VERSION,
      model: DEFAULT_CONFIG.model,
      dryRun: false,
      examSkipAnswered: true,
      examScrollLoad: false,
      pageHud: false,
      eduAutoUnlock: false,
      eduReferenceNoRecord: true,
      useCache: true
    };
    await chrome.storage.local.set({ [KEY]: migrated });
    return migrated;
  }
  return { ...DEFAULT_CONFIG, ...raw };
}

export async function saveConfig(patch) {
  const cfg = { ...(await getConfig()), ...patch, settingsVersion: CONFIG_VERSION };
  await chrome.storage.local.set({ [KEY]: cfg });
  return cfg;
}

export function originPattern(baseUrl) {
  try {
    const u = new URL(baseUrl);
    if (u.protocol !== 'https:') return null;
    return `${u.origin}/*`;
  } catch {
    return null;
  }
}

export async function hasOrigin(baseUrl) {
  const pattern = originPattern(baseUrl);
  if (!pattern) return false;
  return chrome.permissions.contains({ origins: [pattern] });
}
