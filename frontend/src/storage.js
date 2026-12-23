const KEY = 'fomo4d_secrets_v2';

export function loadSecrets() {
  try {
    const list = JSON.parse(localStorage.getItem(KEY));
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}

export function saveSecrets(list) {
  localStorage.setItem(KEY, JSON.stringify(list));
}
