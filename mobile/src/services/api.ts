// REST client. Every failure becomes an ApiError with a message that can be spoken as-is.
import { app } from '../state/app';
import { settings } from '../state/settings';
import type { Destination, Feature, Lang, LonLat, ObstacleProps, RegionBundle, RoutePlan } from '../types';

export class ApiError extends Error {
  constructor(
    public userMessage: string,
    public status: number,
    public code: string,
  ) {
    super(userMessage);
  }
}

const NETWORK_MESSAGE = 'Не удалось связаться с сервером. Проверьте подключение к интернету.';

export async function request<T>(path: string, init: RequestInit & { timeoutMs?: number; auth?: boolean } = {}): Promise<T> {
  const base = settings().serverUrl.replace(/\/$/, '');
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), init.timeoutMs ?? 12_000);
  const headers: Record<string, string> = { Accept: 'application/json', ...(init.headers as Record<string, string>) };
  if (init.body && !(init.body instanceof FormData)) headers['Content-Type'] = 'application/json';
  const token = app().token;
  if (token && init.auth !== false) headers.Authorization = `Bearer ${token}`;
  let res: Response;
  try {
    res = await fetch(`${base}${path}`, { ...init, headers, signal: controller.signal });
  } catch {
    app().set({ serverReachable: false });
    throw new ApiError(NETWORK_MESSAGE, 0, 'network');
  } finally {
    clearTimeout(timer);
  }
  app().set({ serverReachable: true });
  const text = await res.text();
  let data: any = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = null;
  }
  if (!res.ok) {
    const msg = data?.error?.message ?? (res.status >= 500 ? 'Сервер временно недоступен. Попробуйте позже.' : 'Запрос не выполнен.');
    throw new ApiError(msg, res.status, data?.error?.code ?? `http_${res.status}`);
  }
  return data as T;
}

const post = <T>(path: string, body: unknown, extra: RequestInit & { timeoutMs?: number } = {}) => request<T>(path, { method: 'POST', body: JSON.stringify(body), ...extra });

export const api = {
  health: () => request<{ status: string; vision: Record<string, boolean> }>('/health', { timeoutMs: 5000, auth: false }),
  login: (email: string, password: string) => post<{ access_token: string; user: any }>('/auth/login', { email, password }),
  me: () => request<any>('/users/me'),
  shareLocation: (body: Record<string, unknown>) => post('/users/me/location', body, { timeoutMs: 6000 }),
  bundleVersion: () => request<{ region: string; data_version: number }>('/sync/version', { timeoutMs: 6000 }),
  bundle: () => request<RegionBundle>('/sync/bundle', { timeoutMs: 30_000 }),
  obstaclesSince: (since: string) => request<{ features: Feature<ObstacleProps>[]; server_time: string }>(`/map/obstacles?since=${encodeURIComponent(since)}`, { timeoutMs: 8000 }),
  where: (lat: number, lon: number) => request<{ in_coverage: boolean; street: string | null; street_distance_m: number | null; landmark: { name: string; distance_m: number } | null }>(`/map/where?lat=${lat}&lon=${lon}`, { timeoutMs: 6000 }),
  calculate: (start: LonLat, destination: Destination, lang: Lang, isDemo: boolean, preference: 'main' | 'side' = 'main', startLabel?: string) =>
    post<RoutePlan>('/routes/calculate', { start: { lon: start[0], lat: start[1] }, destination, lang, is_demo: isDemo, entrance_preference: preference, start_label: startLabel }, { timeoutMs: 15_000 }),
  recalculate: (routeId: number | null, position: LonLat, reason: string, lang: Lang, isDemo: boolean, destination?: Destination, preference: 'main' | 'side' = 'main') =>
    post<RoutePlan>('/routes/recalculate', { route_id: routeId, position: { lon: position[0], lat: position[1] }, reason, lang, is_demo: isDemo, destination, entrance_preference: preference }, { timeoutMs: 15_000 }),
  routeEvent: (id: number, body: Record<string, unknown>) => post(`/routes/${id}/events`, body, { timeoutMs: 6000 }),
  routeTrack: (id: number, points: Record<string, unknown>[]) => post(`/routes/${id}/track`, { points }, { timeoutMs: 8000 }),
  finishRoute: (id: number, status: 'completed' | 'cancelled') => post(`/routes/${id}/finish`, { status }, { timeoutMs: 8000 }),
  history: () => request<any[]>('/routes/history'),
  report: (body: object) => post<{ id: number; message: string }>('/reports', body),
  sos: (body: Record<string, unknown>) =>
    post<{ id: number; accepted: boolean; caregivers_linked: number; delivered_online: number; push_accepted: number; delivery_text: string; message: string; map_url: string | null }>('/sos', body, { timeoutMs: 10_000 }),
  aiStatus: () => request<{ real_provider_available: boolean; providers: Record<string, boolean> }>('/ai/status', { timeoutMs: 5000 }),
  analyzeImage: (uri: string, lang: Lang, demo: boolean, extra: Record<string, string> = {}) => {
    const form = new FormData();
    form.append('image', { uri, name: 'frame.jpg', type: 'image/jpeg' } as any);
    form.append('lang', lang);
    form.append('demo', demo ? 'true' : 'false');
    for (const [k, v] of Object.entries(extra)) form.append(k, v);
    return request<AiResult>('/ai/analyze-image', { method: 'POST', body: form, timeoutMs: 30_000 });
  },
  activateDemoObstacle: (id: number) => post(`/demo/obstacles/${id}/activate`, {}, { timeoutMs: 6000 }),
  resetDemo: () => post('/demo/reset', {}, { timeoutMs: 6000 }),

  // --- account -------------------------------------------------------------------------------
  register: (body: { email: string; password: string; full_name: string; role: 'USER' | 'CAREGIVER'; phone?: string | null; language: Lang }) =>
    post<{ access_token: string; user: any }>('/auth/register', body),
  updateMe: (body: Record<string, unknown>) => request<any>('/users/me', { method: 'PATCH', body: JSON.stringify(body), timeoutMs: 8000 }),
  presence: (clientState: 'foreground' | 'background') => post('/users/me/presence', { client_state: clientState }, { timeoutMs: 5000 }),
  registerPush: (token: string, platform: string, deviceName?: string | null) => post('/users/me/push-tokens', { token, platform, device_name: deviceName ?? null }, { timeoutMs: 8000 }),
  unregisterPush: (token: string) => request('/users/me/push-tokens', { method: 'DELETE', body: JSON.stringify({ token }), timeoutMs: 5000 }),

  // --- trusted contacts (assisted user) --------------------------------------------------------
  contacts: () => request<TrustedContacts>('/trusted/contacts', { timeoutMs: 8000 }),
  createInvite: (relation?: string | null) => post<Invite & { share_text: string }>('/trusted/invites', { relation: relation ?? null }),
  invites: () => request<Invite[]>('/trusted/invites', { timeoutMs: 8000 }),
  confirmInvite: (id: number, perms: { can_view_location: boolean; can_view_routes: boolean; notify_routes: boolean }) => post<TrustedContact>(`/trusted/invites/${id}/confirm`, perms),
  declineInvite: (id: number) => post(`/trusted/invites/${id}/decline`, {}),
  updateContact: (id: number, patch: Partial<Pick<TrustedContact, 'can_view_location' | 'can_view_routes' | 'notify_routes'>>) =>
    request<TrustedContact>(`/trusted/contacts/${id}`, { method: 'PATCH', body: JSON.stringify(patch) }),
  removeContact: (id: number) => request(`/trusted/contacts/${id}`, { method: 'DELETE' }),

  // --- helper (caregiver) ----------------------------------------------------------------------
  acceptInvite: (code: string) => post<{ status: string; user_name: string; message: string }>('/trusted/accept', { code }),
  assisted: () => request<any[]>('/caregiver/users', { timeoutMs: 10_000 }),
  assistedRoute: (userId: number) => request<any>(`/caregiver/users/${userId}/active-route`, { timeoutMs: 10_000 }),
  helperEvents: () => request<{ has_unread: boolean; events: any[] }>('/caregiver/events?limit=30', { timeoutMs: 10_000 }),
  markEventsRead: () => post('/caregiver/events/read', {}),
  ackSos: (id: number, status: 'acknowledged' | 'resolved') => request<any>(`/sos/${id}`, { method: 'PATCH', body: JSON.stringify({ status }) }),
  leaveUser: (userId: number) => request(`/caregiver/links/${userId}`, { method: 'DELETE' }),
  sosStatus: (id: number) => request<any>(`/sos/${id}`, { timeoutMs: 6000 }),
};

export interface Invite {
  id: number;
  code: string;
  spoken_code: string;
  status: 'pending' | 'awaiting_confirmation' | 'active' | 'declined' | 'revoked' | 'expired';
  expires_at: string;
  link: string;
  web_link: string;
  helper: { name: string; email: string; phone: string | null } | null;
}

export interface TrustedContact {
  id: number;
  caregiver_id: number;
  name: string;
  email: string;
  phone: string | null;
  relation: string | null;
  can_view_location: boolean;
  can_view_routes: boolean;
  notify_routes: boolean;
  notify_sos: boolean;
  shared_now: string[];
}

export interface TrustedContacts {
  location_sharing: boolean;
  route_notifications: boolean;
  contacts: TrustedContact[];
}

export interface AiResult {
  provider: string;
  model: string;
  is_demo: boolean;
  speech: string;
  warnings: string[];
  scene: string | null;
  free_path: string | null;
  objects: { label: string; label_text: string; confidence: number; position: string; distance: string; hazard: boolean }[];
  latency_ms: number;
  notes: string[];
}
