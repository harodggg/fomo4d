const KEY = 'fomo4d_secrets_v2';
const PRIVACY_KEY = 'fomo4d_privacy_secrets_v1';

function load(key) {
  try {
    const list = JSON.parse(localStorage.getItem(key));
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}

function save(key, list) {
  localStorage.setItem(key, JSON.stringify(list));
}

export const loadSecrets = () => load(KEY);
export const saveSecrets = (list) => save(KEY, list);
export const loadPrivacySecrets = () => load(PRIVACY_KEY);
export const savePrivacySecrets = (list) => save(PRIVACY_KEY, list);
