const DEVICE_ID_KEY = 'salar_cloud_device_id';
const LINKED_DEVICE_KEY = 'salar_cloud_device_link';
const ADMIN_GATE_LOCKED_KEY = 'salar_admin_gate_locked';

export interface LinkedCloudDeviceMeta {
  deviceId: string;
  email: string;
  label: string;
  linkedAt: string;
}

export function getDeviceLabel(): string {
  if (typeof navigator === 'undefined') return 'Browser Device';
  const ua = navigator.userAgent || '';
  const browser = /Edg\//i.test(ua)
    ? 'Edge'
    : /OPR\//i.test(ua)
    ? 'Opera'
    : /Chrome\//i.test(ua)
    ? 'Chrome'
    : /Firefox\//i.test(ua)
    ? 'Firefox'
    : /Safari\//i.test(ua)
    ? 'Safari'
    : 'Browser';
  const os = /Android/i.test(ua)
    ? 'Android'
    : /iPhone|iPad|iPod/i.test(ua)
    ? 'iOS'
    : /Windows/i.test(ua)
    ? 'Windows'
    : /Mac OS X|Macintosh/i.test(ua)
    ? 'macOS'
    : /Linux/i.test(ua)
    ? 'Linux'
    : 'Device';
  return `${browser} · ${os}`;
}

export function getOrCreateCloudDeviceId(): string {
  try {
    const existing = window.localStorage.getItem(DEVICE_ID_KEY);
    if (existing && /^[a-zA-Z0-9_-]{8,80}$/.test(existing)) {
      return existing;
    }
    const bytes = new Uint8Array(12);
    window.crypto.getRandomValues(bytes);
    const id =
      'dev_' +
      Array.from(bytes)
        .map((b) => b.toString(16).padStart(2, '0'))
        .join('');
    window.localStorage.setItem(DEVICE_ID_KEY, id);
    return id;
  } catch {
    return 'dev_session';
  }
}

export function getLinkedCloudDeviceMeta(): LinkedCloudDeviceMeta | null {
  try {
    const raw = window.localStorage.getItem(LINKED_DEVICE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<LinkedCloudDeviceMeta>;
    if (
      parsed &&
      typeof parsed.email === 'string' &&
      parsed.email.trim().length > 0 &&
      typeof parsed.deviceId === 'string'
    ) {
      return {
        deviceId: parsed.deviceId,
        email: parsed.email.trim().toLowerCase(),
        label: typeof parsed.label === 'string' && parsed.label ? parsed.label : getDeviceLabel(),
        linkedAt: typeof parsed.linkedAt === 'string' ? parsed.linkedAt : new Date().toISOString(),
      };
    }
    return null;
  } catch {
    return null;
  }
}

export function saveLinkedCloudDeviceMeta(email: string): LinkedCloudDeviceMeta {
  const meta: LinkedCloudDeviceMeta = {
    deviceId: getOrCreateCloudDeviceId(),
    email: email.trim().toLowerCase(),
    label: getDeviceLabel(),
    linkedAt: getLinkedCloudDeviceMeta()?.linkedAt || new Date().toISOString(),
  };
  try {
    window.localStorage.setItem(LINKED_DEVICE_KEY, JSON.stringify(meta));
  } catch {
    // ignore storage quota errors
  }
  return meta;
}

export function clearLinkedCloudDeviceMeta(): void {
  try {
    window.localStorage.removeItem(LINKED_DEVICE_KEY);
  } catch {
    // ignore
  }
}

export function isAdminGateLocked(): boolean {
  try {
    return window.localStorage.getItem(ADMIN_GATE_LOCKED_KEY) === '1';
  } catch {
    return false;
  }
}

export function setAdminGateLocked(locked: boolean): void {
  try {
    if (locked) {
      window.localStorage.setItem(ADMIN_GATE_LOCKED_KEY, '1');
    } else {
      window.localStorage.removeItem(ADMIN_GATE_LOCKED_KEY);
    }
  } catch {
    // ignore
  }
}
