// Accès à l'API : cookie de session envoyé automatiquement, jeton anti-CSRF ajouté à chaque écriture.
let csrf = null;
export const setCsrf = (token) => {
  csrf = token;
};

export class ApiError extends Error {
  constructor(status, data) {
    super((data && data.error) || 'Le serveur ne répond pas.');
    this.status = status;
    this.data = data || {};
  }
}

export function buildQuery(query) {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(query || {})) {
    if (v == null || v === '' || (Array.isArray(v) && !v.length)) continue;
    p.set(k, typeof v === 'object' ? JSON.stringify(v) : String(v));
  }
  const s = p.toString();
  return s ? '?' + s : '';
}

export async function api(path, { method = 'GET', body, form, query } = {}) {
  const headers = {};
  if (method !== 'GET' && csrf) headers['X-CSRF-Token'] = csrf;
  let payload;
  if (form) payload = form;
  else if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
    payload = JSON.stringify(body);
  }
  let res;
  try {
    res = await fetch('/api' + path + buildQuery(query), { method, headers, body: payload, credentials: 'same-origin' });
  } catch {
    throw new ApiError(0, null);
  }
  if (res.status === 204) return null;
  const data = await res.json().catch(() => null);
  if (!res.ok) {
    if (res.status === 401 && !path.startsWith('/auth/')) window.dispatchEvent(new Event('crm:unauthorized'));
    throw new ApiError(res.status, data);
  }
  return data;
}

// Options des listes déroulantes de référence, mises en cache le temps de la session de travail.
const optionCache = new Map();
export function loadOptions(entity) {
  if (!optionCache.has(entity)) {
    optionCache.set(entity, api(`/e/${entity}/options`).catch((e) => {
      optionCache.delete(entity);
      throw e;
    }));
  }
  return optionCache.get(entity);
}
export const clearOptions = (entity) => optionCache.delete(entity);
