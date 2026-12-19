export type EmulatorStatus = "off" | "booting" | "ready" | "stopping";

export type Permission = "versions.switch" | "versions.manage";

export const PERMISSION_LABELS: Record<Permission, string> = {
  "versions.switch": "Cambiar versión",
  "versions.manage": "Administrar versiones",
};

export interface User {
  email: string;
  name: string;
  role: "admin" | "user";
  permissions?: Permission[];
}

/** ¿Puede hacer esto? Los admin pueden todo. */
export const can = (user: User, permission: Permission) =>
  user.role === "admin" || (user.permissions ?? []).includes(permission);

export interface AppVersion {
  id: string;
  name: string;
  notes: string;
  packageName: string;
  versionName: string;
  versionCode: string;
  abis: string[];
  minSdk: number | null;
  sha256: string;
  bytes: number;
  uploadedAt: number;
  uploadedBy: { email: string; name: string };
}

export interface VersionsResponse {
  currentId: string | null;
  versions: AppVersion[];
  maxUploadMb: number;
}

export interface VersionSummary {
  id: string;
  name: string;
  versionName: string;
}

export interface Model {
  id: string;
  displayName: string;
  manufacturer: string | null;
  width: number | null;
  height: number | null;
  density: number | null;
  apiLevel: string | null;
  androidVersion: string | null;
  abi: string | null;
  ramMb: number | null;
  status: EmulatorStatus;
  serial: string | null;
  viewers: number;
  startedByLab: boolean;
  error: string | null;
  /** Nombre de quien lo está usando, o null si está libre. */
  inUseBy: string | null;
  queueLength: number;
}

export interface ModelsResponse {
  models: Model[];
  maxEmulators: number;
  appPackage: string;
  limits: { idleMinutes: number; maxMinutes: number };
}

export interface ActiveRecording {
  id: string;
  startedAt: number;
}

export interface Recording {
  id: string;
  email: string;
  name: string;
  avd: string;
  modelName: string;
  width: number;
  height: number;
  startedAt: number;
  endedAt: number | null;
  durationSeconds: number | null;
  bytes: number | null;
  status: "recording" | "done" | "failed" | "interrupted";
  endReason: string | null;
  appVersion?: VersionSummary | null;
}

export interface RecordingsResponse {
  recordings: Recording[];
  retentionDays: number;
  maxMinutes: number;
}

export type MyState = LeaseState & { recording?: ActiveRecording | null; version?: VersionSummary | null };

type LeaseState =
  | { state: "none" }
  | { state: "queued"; avd: string; position: number; queueLength: number }
  | {
      state: "booting" | "active";
      leaseId: string;
      avd: string;
      idleDeadline: number | null;
      hardDeadline: number | null;
      versionId: string | null;
      /** Qué se está haciendo antes de abrir la app ("Instalando …"). */
      preparing: string | null;
      prepareError: string | null;
    };

export interface AdminSession {
  avd: string;
  modelName: string;
  email: string;
  name: string;
  state: "booting" | "active";
  createdAt: number;
  startedAt: number | null;
  lastInputAt: number;
  idleDeadline: number | null;
  hardDeadline: number | null;
  recording: ActiveRecording | null;
  versionName: string | null;
  preparing: string | null;
}

export interface UsageMetrics {
  days: number;
  sessions: number;
  avgDurationMinutes: number | null;
  uniqueUsers: number;
  loginFails: number;
  byDay: { day: string; sessions: number; minutes: number }[];
  topModels: { avd: string; sessions: number; minutes: number }[];
}

export interface AuditEvent {
  id: number;
  at: number;
  action: string;
  label: string;
  email: string | null;
  actorEmail: string | null;
  detail: Record<string, unknown> | null;
}

export interface AdminOverview {
  models: Model[];
  sessions: AdminSession[];
  queues: { avd: string; modelName: string; entries: { email: string; name: string; joinedAt: number }[] }[];
  users: (User & { createdAt: string; online: boolean })[];
  settings: {
    maxEmulators: number;
    idleMinutes: number;
    maxMinutes: number;
    resetAppOnRelease: boolean;
    appPackage: string;
    recordingRetentionDays: number;
    publicUrl: string | null;
    userEmailDomain: string;
  };
  metrics: UsageMetrics;
  activity: AuditEvent[];
}

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

/** Se llama cuando el servidor dice que no hay sesión (401), para volver al login. */
let onUnauthorized: () => void = () => {};
export const setUnauthorizedHandler = (fn: () => void) => {
  onUnauthorized = fn;
};

async function request<T>(method: string, url: string, body?: unknown): Promise<T> {
  const res = await fetch(url, {
    method,
    credentials: "same-origin",
    headers: body !== undefined ? { "content-type": "application/json" } : undefined,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && !url.startsWith("/api/auth/")) onUnauthorized();
  if (!res.ok) throw new ApiError(data.error || `Error ${res.status}`, res.status);
  return data as T;
}

const avdPath = (avd: string) => `/api/models/${encodeURIComponent(avd)}`;

export const api = {
  me: () => request<{ user: User }>("GET", "/api/auth/me"),
  setupStatus: () => request<{ needsSetup: boolean; userEmailDomain: string }>("GET", "/api/auth/setup-status"),
  setup: (input: { email: string; name: string; password: string }) =>
    request<{ user: User }>("POST", "/api/auth/setup", input),
  login: (email: string, password: string) => request<{ user: User }>("POST", "/api/auth/login", { email, password }),
  logout: () => request<{ ok: true }>("POST", "/api/auth/logout"),

  models: () => request<ModelsResponse>("GET", "/api/models"),
  state: () => request<MyState>("GET", "/api/me/state"),
  claim: (avd: string, versionId?: string | null) =>
    request<MyState>("POST", `${avdPath(avd)}/claim`, versionId ? { versionId } : {}),
  switchVersion: (versionId: string) => request<MyState>("POST", "/api/me/version", { versionId }),

  versions: () => request<VersionsResponse>("GET", "/api/versions"),
  updateVersion: (id: string, patch: { name?: string; notes?: string }) =>
    request<AppVersion>("PATCH", `/api/versions/${encodeURIComponent(id)}`, patch),
  setCurrentVersion: (id: string) =>
    request<{ currentId: string }>("POST", `/api/versions/${encodeURIComponent(id)}/current`),
  deleteVersion: (id: string) => request<{ ok: true }>("DELETE", `/api/versions/${encodeURIComponent(id)}`),
  leave: () => request<MyState>("POST", "/api/me/leave"),

  recordingStart: () => request<MyState>("POST", "/api/me/recording/start"),
  recordingStop: () => request<MyState & { stopped: Recording | null }>("POST", "/api/me/recording/stop"),
  recordings: (all = false) => request<RecordingsResponse>("GET", `/api/recordings${all ? "?all=1" : ""}`),
  deleteRecording: (id: string) => request<{ ok: true }>("DELETE", `/api/recordings/${encodeURIComponent(id)}`),
  recordingUrl: (id: string, download = false) =>
    `/api/recordings/${encodeURIComponent(id)}/file${download ? "?download=1" : ""}`,

  adminOverview: () => request<AdminOverview>("GET", "/api/admin/overview"),
  adminStart: (avd: string) => request<{ ok: true }>("POST", `/api/admin/models/${encodeURIComponent(avd)}/start`),
  adminStop: (avd: string) => request<{ ok: true }>("POST", `/api/admin/models/${encodeURIComponent(avd)}/stop`),
  adminRelease: (avd: string) =>
    request<{ ok: true }>("POST", `/api/admin/leases/${encodeURIComponent(avd)}/release`),
  adminRemoveFromQueue: (avd: string, email: string) =>
    request<{ ok: true }>("POST", `/api/admin/queues/${encodeURIComponent(avd)}/remove`, { email }),
  adminSetPermissions: (email: string, permissions: Permission[]) =>
    request<{ user: User }>("POST", "/api/admin/users/permissions", { email, permissions }),
  adminCreateUser: (input: { email: string; name: string; role: "admin" | "user"; permissions: Permission[] }) =>
    request<{ user: User; password: string }>("POST", "/api/admin/users", input),
  adminResetPassword: (email: string) => request<{ password: string }>("POST", "/api/admin/users/password", { email }),
  adminRemoveUser: (email: string) => request<{ ok: true }>("POST", "/api/admin/users/remove", { email }),
  adminLogoutUser: (email: string) => request<{ ok: true }>("POST", "/api/admin/users/logout", { email }),
};

/**
 * Sube un APK con progreso (fetch no informa el avance de la subida, XMLHttpRequest sí).
 * Los campos van antes del archivo: el servidor los lee junto con él.
 */
export function uploadVersion(
  file: File,
  fields: { name: string; notes: string },
  onProgress: (fraction: number) => void,
): Promise<{ version: AppVersion; currentId: string | null }> {
  return new Promise((resolve, reject) => {
    const form = new FormData();
    form.append("name", fields.name);
    form.append("notes", fields.notes);
    form.append("file", file);
    const xhr = new XMLHttpRequest();
    xhr.open("POST", "/api/versions");
    xhr.upload.onprogress = (e) => e.lengthComputable && onProgress(e.loaded / e.total);
    xhr.onload = () => {
      let data: { error?: string } = {};
      try {
        data = JSON.parse(xhr.responseText);
      } catch {
        // respuesta vacía
      }
      if (xhr.status >= 200 && xhr.status < 300) resolve(data as never);
      else reject(new ApiError(data.error || `Error ${xhr.status}`, xhr.status));
    };
    xhr.onerror = () => reject(new ApiError("Se cortó la subida (¿el archivo supera el máximo?)", 0));
    xhr.send(form);
  });
}
