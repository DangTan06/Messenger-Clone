import type { ApiErrorPayload, AuthResponse } from '../types/auth';

export const API_BASE_URL =
  (import.meta.env.VITE_API_URL as string | undefined)?.replace(/\/+$/, '') ||
  'http://localhost:3001';

export class ApiError extends Error {
  public readonly status: number;
  public readonly code: string;

  constructor(status: number, message: string, code = 'API_ERROR') {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
  }
}

type TokenGetter = () => string | null;
type RefreshHandler = () => Promise<string | null>;

let getTokenFn: TokenGetter = () => null;
let refreshHandlerFn: RefreshHandler = async () => null;

export function configureApiAuth(getter: TokenGetter, refresher: RefreshHandler): void {
  getTokenFn = getter;
  refreshHandlerFn = refresher;
}

let inFlightRefresh: Promise<AuthResponse | null> | null = null;

/**
 * Single-flight refresh call to prevent concurrent refresh requests
 * from triggering refresh-token reuse detection on the server.
 */
export async function requestRefreshToken(): Promise<AuthResponse | null> {
  if (inFlightRefresh) {
    return inFlightRefresh;
  }

  inFlightRefresh = (async () => {
    try {
      const response = await fetch(`${API_BASE_URL}/api/auth/refresh`, {
        method: 'POST',
        credentials: 'include',
        headers: {
          Accept: 'application/json',
        },
      });
      if (!response.ok) {
        return null;
      }
      return (await response.json()) as AuthResponse;
    } catch {
      return null;
    } finally {
      inFlightRefresh = null;
    }
  })();

  return inFlightRefresh;
}

export async function apiRequest<T>(
  path: string,
  options: RequestInit & { skipAuthRetry?: boolean } = {}
): Promise<T> {
  const { skipAuthRetry, headers, ...rest } = options;
  const reqHeaders = new Headers(headers);
  reqHeaders.set('Accept', 'application/json');

  const isFormData = rest.body instanceof FormData;
  if (rest.body && !isFormData && !reqHeaders.has('Content-Type')) {
    reqHeaders.set('Content-Type', 'application/json');
  }

  const token = getTokenFn();
  if (token && !reqHeaders.has('Authorization')) {
    reqHeaders.set('Authorization', `Bearer ${token}`);
  }

  let response: Response;
  try {
    response = await fetch(`${API_BASE_URL}${path}`, {
      ...rest,
      headers: reqHeaders,
      credentials: 'include',
    });
  } catch {
    throw new ApiError(
      0,
      'Không thể kết nối đến máy chủ. Hãy kiểm tra xem server đang chạy hay chưa.',
      'NETWORK_ERROR'
    );
  }

  if (response.status === 401 && !skipAuthRetry) {
    const newToken = await refreshHandlerFn();
    if (newToken) {
      reqHeaders.set('Authorization', `Bearer ${newToken}`);
      response = await fetch(`${API_BASE_URL}${path}`, {
        ...rest,
        headers: reqHeaders,
        credentials: 'include',
      });
    }
  }

  const contentType = response.headers.get('content-type') || '';
  const isJson = contentType.includes('application/json');
  const payload = isJson ? ((await response.json()) as T & ApiErrorPayload) : null;

  if (!response.ok) {
    const message =
      (payload && typeof payload.error === 'string' && payload.error) ||
      'Đã xảy ra lỗi khi xử lý yêu cầu';
    const code = (payload && typeof payload.code === 'string' && payload.code) || 'API_ERROR';
    throw new ApiError(response.status, message, code);
  }

  return payload as T;
}
