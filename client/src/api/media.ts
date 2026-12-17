import { API_BASE_URL } from './http';
import { useAuthStore } from '../stores/authStore';

const blobUrlCache = new Map<string, string>();
const inFlightCache = new Map<string, Promise<string | null>>();

async function fetchAttachmentBlob(attachmentId: string): Promise<Blob | null> {
  const fetchWithToken = (token: string | null) =>
    fetch(`${API_BASE_URL}/api/attachments/${attachmentId}`, {
      method: 'GET',
      credentials: 'include',
      headers: token ? { Authorization: `Bearer ${token}` } : {},
    });

  let token = useAuthStore.getState().accessToken;
  let res = await fetchWithToken(token);

  if (res.status === 401) {
    token = await useAuthStore.getState().refreshSession();
    if (!token) return null;
    res = await fetchWithToken(token);
  }

  if (!res.ok) {
    return null;
  }
  return res.blob();
}

export async function getAuthenticatedMediaUrl(attachmentId: string): Promise<string | null> {
  const cached = blobUrlCache.get(attachmentId);
  if (cached) return cached;

  const existingPromise = inFlightCache.get(attachmentId);
  if (existingPromise) return existingPromise;

  const promise = (async () => {
    try {
      const blob = await fetchAttachmentBlob(attachmentId);
      if (!blob) return null;
      const objectUrl = URL.createObjectURL(blob);
      blobUrlCache.set(attachmentId, objectUrl);
      return objectUrl;
    } catch {
      return null;
    } finally {
      inFlightCache.delete(attachmentId);
    }
  })();

  inFlightCache.set(attachmentId, promise);
  return promise;
}

export async function downloadAuthenticatedAttachment(
  attachmentId: string,
  filename: string
): Promise<boolean> {
  const blob = await fetchAttachmentBlob(attachmentId);
  if (!blob) return false;

  const objectUrl = URL.createObjectURL(blob);
  try {
    const a = document.createElement('a');
    a.href = objectUrl;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    return true;
  } finally {
    setTimeout(() => URL.revokeObjectURL(objectUrl), 1500);
  }
}

export function clearMediaCache(): void {
  for (const url of blobUrlCache.values()) {
    URL.revokeObjectURL(url);
  }
  blobUrlCache.clear();
  inFlightCache.clear();
}

export function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}
