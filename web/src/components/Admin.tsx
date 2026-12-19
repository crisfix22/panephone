import { useCallback, useEffect, useState, type FormEvent } from "react";
import { api, PERMISSION_LABELS, type AdminOverview, type Model, type Permission, type User } from "../api";
import { useConfirm } from "./ConfirmDialog";

const STATUS_LABEL: Record<Model["status"], string> = {
  off: "Apagado",
  booting: "Encendiendo…",
  ready: "Encendido",
  stopping: "Apagando…",
};

/** "3 min", "45 s", "1 h 05 min". */
function since(ms: number) {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s} s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m} min`;
  return `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, "0")} min`;
}

/** "hace 2 min" o fecha corta si es de otro día. */
function formatWhen(at: number, now: number) {
  const ago = now - at;
  if (ago < 86_400_000) return `hace ${since(ago)}`;
  const d = new Date(at);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(d.getDate())}/${pad(d.getMonth() + 1)} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function formatDetail(detail: Record<string, unknown> | null) {
  if (!detail) return "—";
  const parts: string[] = [];
  if (typeof detail.avd === "string") parts.push(detail.avd);
  if (typeof detail.reason === "string") parts.push(detail.reason);
  if (typeof detail.name === "string") parts.push(detail.name);
  if (typeof detail.role === "string") parts.push(detail.role);
  if (typeof detail.durationMs === "number") parts.push(`${Math.round(detail.durationMs / 60_000)} min`);
  if (Array.isArray(detail.permissions)) parts.push(`perms: ${detail.permissions.join(", ") || "ninguno"}`);
  return parts.length ? parts.join(" · ") : "—";
}

export function Admin({ user }: { user: User }) {
  const { confirm } = useConfirm();
  const [data, setData] = useState<AdminOverview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [now, setNow] = useState(Date.now());
  /** Contraseña recién generada: se muestra una sola vez. */
  const [issued, setIssued] = useState<Issued | null>(null);

  const load = useCallback(async () => {
    try {
      setData(await api.adminOverview());
      setNow(Date.now());
    } catch (err) {
      setError((err as Error).message);
    }
  }, []);

  useEffect(() => {
    void load();
    const timer = setInterval(load, 3000);
    return () => clearInterval(timer);
  }, [load]);

  /** Corre una acción, con confirmación opcional, y recarga. */
  const act = async (key: string, fn: () => Promise<unknown>, confirmText?: string) => {
    if (
      confirmText &&
      !(await confirm({
        title: confirmText,
        confirmLabel: /borrar|echar|terminar/i.test(confirmText) ? "Confirmar" : "Aceptar",
        danger: /borrar|echar|terminar/i.test(confirmText),
      }))
    ) {
      return;
    }
    setBusy(key);
    setError(null);
    try {
      await fn();
      await load();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(null);
    }
  };

  if (!data) {
    return (
      <section className="admin">
        <h1>Admin</h1>
        {error ? <div className="banner banner-error">{error}</div> : <p className="muted">Cargando…</p>}
      </section>
    );
  }

  const { settings } = data;
  const running = data.models.filter((m) => m.status !== "off").length;

  return (
    <section className="admin">
      <div className="picker-head">
        <div>
          <h1>Admin</h1>
          <p className="muted">
            {running} / {settings.maxEmulators} emuladores encendidos · sesiones de hasta {settings.maxMinutes} min (
            {settings.idleMinutes} min sin uso) · {settings.resetAppOnRelease ? "reset de la app al liberar" : "sin reset de la app"} ·
            grabaciones por {settings.recordingRetentionDays} días
          </p>
        </div>
      </div>

      {settings.publicUrl && (
        <div className="banner banner-info">
          Link público (ngrok): <a href={settings.publicUrl}>{settings.publicUrl}</a>
        </div>
      )}
      {error && <div className="banner banner-error">{error}</div>}

      <h2 className="admin-title">Uso (últimos {data.metrics.days} días)</h2>
      <div className="metrics-row">
        <div className="metric">
          <strong>{data.metrics.sessions}</strong>
          <span className="muted small">Sesiones</span>
        </div>
        <div className="metric">
          <strong>{data.metrics.avgDurationMinutes ?? "—"}</strong>
          <span className="muted small">Min promedio</span>
        </div>
        <div className="metric">
          <strong>{data.metrics.uniqueUsers}</strong>
          <span className="muted small">Personas</span>
        </div>
        <div className="metric">
          <strong>{data.metrics.loginFails}</strong>
          <span className="muted small">Logins fallidos</span>
        </div>
      </div>
      {data.metrics.topModels.length > 0 && (
        <p className="muted small metrics-top">
          Más usados:{" "}
          {data.metrics.topModels
            .slice(0, 5)
            .map((m) => `${m.avd} (${m.sessions})`)
            .join(" · ")}
        </p>
      )}

      <h2 className="admin-title">Emuladores</h2>
      <div className="table-wrap">
        <table className="table">
          <thead>
            <tr>
              <th>Modelo</th>
              <th>Estado</th>
              <th>Uso</th>
              <th>Fila</th>
              <th>Viewers</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {data.models.map((m) => (
              <tr key={m.id}>
                <td>
                  <strong>{m.displayName}</strong>
                  <div className="muted small">
                    {m.id}
                    {m.androidVersion && ` · Android ${m.androidVersion}`}
                    {m.width && m.height && ` · ${m.width}×${m.height}`}
                  </div>
                </td>
                <td>
                  <span className={`dot dot-${m.status}`} /> {STATUS_LABEL[m.status]}
                  <div className="muted small">
                    {m.serial ?? ""}
                    {m.status !== "off" && !m.startedByLab && " · abierto fuera del lab"}
                  </div>
                  {m.error && <div className="error small">{m.error}</div>}
                </td>
                <td>{m.inUseBy ?? <span className="muted">Libre</span>}</td>
                <td>{m.queueLength || <span className="muted">—</span>}</td>
                <td>{m.viewers}</td>
                <td className="actions">
                  {m.status === "off" && (
                    <button className="btn btn-small" disabled={busy !== null} onClick={() => act(`start:${m.id}`, () => api.adminStart(m.id))}>
                      {busy === `start:${m.id}` ? "Encendiendo…" : "Encender"}
                    </button>
                  )}
                  {m.inUseBy && (
                    <button
                      className="btn btn-small"
                      disabled={busy !== null}
                      onClick={() =>
                        act(`release:${m.id}`, () => api.adminRelease(m.id), `¿Terminar la sesión de ${m.inUseBy} en ${m.displayName}?`)
                      }
                    >
                      Terminar sesión
                    </button>
                  )}
                  {m.startedByLab && m.status === "ready" && (
                    <button
                      className="btn btn-small btn-danger"
                      disabled={busy !== null}
                      onClick={() =>
                        act(
                          `stop:${m.id}`,
                          () => api.adminStop(m.id),
                          `¿Apagar ${m.displayName}?${m.inUseBy ? ` Se corta la sesión de ${m.inUseBy}.` : ""}`,
                        )
                      }
                    >
                      Apagar
                    </button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <h2 className="admin-title">Sesiones activas</h2>
      {data.sessions.length === 0 ? (
        <p className="muted">Nadie está usando un emulador.</p>
      ) : (
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th>Persona</th>
                <th>Emulador</th>
                <th>Desde</th>
                <th>Último uso</th>
                <th>Se cierra en</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {data.sessions.map((s) => {
                const closesAt =
                  s.idleDeadline && s.hardDeadline ? Math.min(s.idleDeadline, s.hardDeadline) : null;
                return (
                  <tr key={s.avd}>
                    <td>
                      <strong>{s.name}</strong>
                      <div className="muted small">{s.email}</div>
                    </td>
                    <td>
                      {s.modelName}
                      {s.versionName && <div className="muted small">{s.versionName}</div>}
                      {s.preparing && <div className="muted small">{s.preparing}</div>}
                      {s.recording && (
                        <div className="rec-inline small">
                          <span className="rec-dot" /> Grabando {since(now - s.recording.startedAt)}
                        </div>
                      )}
                    </td>
                    <td>{s.state === "booting" ? "Encendiendo…" : since(now - (s.startedAt ?? s.createdAt))}</td>
                    <td>{s.state === "active" ? `hace ${since(now - s.lastInputAt)}` : "—"}</td>
                    <td>{closesAt ? since(closesAt - now) : "—"}</td>
                    <td className="actions">
                      <button
                        className="btn btn-small"
                        disabled={busy !== null}
                        onClick={() =>
                          act(`release:${s.avd}`, () => api.adminRelease(s.avd), `¿Terminar la sesión de ${s.name} en ${s.modelName}?`)
                        }
                      >
                        Terminar sesión
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      <h2 className="admin-title">Filas</h2>
      {data.queues.length === 0 ? (
        <p className="muted">Nadie está esperando.</p>
      ) : (
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th>Modelo</th>
                <th>#</th>
                <th>Persona</th>
                <th>Esperando</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {data.queues.flatMap((q) =>
                q.entries.map((e, i) => (
                  <tr key={`${q.avd}:${e.email}`}>
                    <td>{i === 0 ? q.modelName : ""}</td>
                    <td>{i + 1}°</td>
                    <td>
                      <strong>{e.name}</strong>
                      <div className="muted small">{e.email}</div>
                    </td>
                    <td>{since(now - e.joinedAt)}</td>
                    <td className="actions">
                      <button
                        className="btn btn-small"
                        disabled={busy !== null}
                        onClick={() => act(`queue:${q.avd}:${e.email}`, () => api.adminRemoveFromQueue(q.avd, e.email))}
                      >
                        Sacar de la fila
                      </button>
                    </td>
                  </tr>
                )),
              )}
            </tbody>
          </table>
        </div>
      )}

      <h2 className="admin-title">Actividad reciente</h2>
      {data.activity.length === 0 ? (
        <p className="muted">Todavía no hay eventos registrados.</p>
      ) : (
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th>Cuándo</th>
                <th>Qué</th>
                <th>Quién</th>
                <th>Detalle</th>
              </tr>
            </thead>
            <tbody>
              {data.activity.map((e) => (
                <tr key={e.id}>
                  <td className="muted small">{formatWhen(e.at, now)}</td>
                  <td>{e.label}</td>
                  <td>
                    {e.email ?? <span className="muted">—</span>}
                    {e.actorEmail && e.actorEmail !== e.email && (
                      <div className="muted small">por {e.actorEmail}</div>
                    )}
                  </td>
                  <td className="muted small">{formatDetail(e.detail)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <h2 className="admin-title">Usuarios</h2>
      <p className="muted small">
        Al crear un usuario o pedir una contraseña nueva, el lab la genera y la muestra una sola vez: pasásela a la persona
        por un canal privado.
      </p>

      {issued && <IssuedPassword issued={issued} onClose={() => setIssued(null)} />}

      <AddUserForm
        domain={data.settings.userEmailDomain}
        onCreated={(created) => {
          setIssued({ ...created, kind: "new" });
          void load();
        }}
      />
      <div className="table-wrap">
        <table className="table">
          <thead>
            <tr>
              <th>Persona</th>
              <th>Rol</th>
              <th>Permisos</th>
              <th>Conectado</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {data.users.map((u) => (
              <tr key={u.email}>
                <td>
                  <strong>{u.name}</strong>
                  <div className="muted small">{u.email}</div>
                </td>
                <td>{u.role === "admin" ? <span className="tag">admin</span> : "usuario"}</td>
                <td>
                  {u.role === "admin" ? (
                    <span className="muted small">Todos</span>
                  ) : (
                    <div className="perm-list">
                      {(Object.keys(PERMISSION_LABELS) as Permission[]).map((p) => {
                        const has = (u.permissions ?? []).includes(p);
                        return (
                          <label key={p} className="perm">
                            <input
                              type="checkbox"
                              checked={has}
                              disabled={busy !== null}
                              onChange={() =>
                                act(`perm:${u.email}`, () =>
                                  api.adminSetPermissions(
                                    u.email,
                                    has ? (u.permissions ?? []).filter((x) => x !== p) : [...(u.permissions ?? []), p],
                                  ),
                                )
                              }
                            />
                            {PERMISSION_LABELS[p]}
                          </label>
                        );
                      })}
                    </div>
                  )}
                </td>
                <td>
                  {u.online ? (
                    <>
                      <span className="dot dot-ready" /> Sí
                    </>
                  ) : (
                    <span className="muted">No</span>
                  )}
                </td>
                <td className="actions">
                  <button
                    className="btn btn-small"
                    disabled={busy !== null}
                    onClick={() =>
                      act(
                        `password:${u.email}`,
                        async () => {
                          const { password } = await api.adminResetPassword(u.email);
                          setIssued({ name: u.name, email: u.email, password, kind: "reset" });
                        },
                        u.email === user.email
                          ? "¿Generar una contraseña nueva para vos? La actual deja de funcionar."
                          : `¿Generar una contraseña nueva para ${u.name}? La actual deja de funcionar y se cierra su sesión.`,
                      )
                    }
                  >
                    Nueva contraseña
                  </button>
                  {u.email !== user.email && (
                    <button
                      className="btn btn-small btn-danger"
                      disabled={busy !== null}
                      onClick={() =>
                        act(
                          `remove:${u.email}`,
                          () => api.adminRemoveUser(u.email),
                          `¿Borrar a ${u.name} (${u.email})? Pierde el acceso al lab. Sus grabaciones quedan.`,
                        )
                      }
                    >
                      Borrar
                    </button>
                  )}
                  {u.online && u.email !== user.email && (
                    <button
                      className="btn btn-small btn-danger"
                      disabled={busy !== null}
                      onClick={() =>
                        act(
                          `logout:${u.email}`,
                          () => api.adminLogoutUser(u.email),
                          `¿Echar a ${u.name}? Se termina su sesión con el emulador, sale de la fila y tiene que volver a loguearse.`,
                        )
                      }
                    >
                      Echar
                    </button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

interface Issued {
  name: string;
  email: string;
  password: string;
  kind: "new" | "reset";
}

/** Muestra la contraseña generada una sola vez, con botón para copiar. */
function IssuedPassword({ issued, onClose }: { issued: Issued; onClose(): void }) {
  const [copied, setCopied] = useState(false);
  const text = `Lab: ${window.location.origin}\nUsuario: ${issued.email}\nContraseña: ${issued.password}`;
  return (
    <div className="issued-card">
      <div>
        <strong>
          {issued.kind === "new" ? `Se creó el usuario de ${issued.name}` : `Contraseña nueva para ${issued.name}`}
        </strong>
        <div className="muted small">Copiala ahora: cuando cierres este cuadro no se puede volver a ver.</div>
      </div>
      <div className="issued-row">
        <code className="issued-password">{issued.password}</code>
        <button
          className="btn btn-small btn-primary"
          onClick={() => {
            void navigator.clipboard.writeText(text).then(() => setCopied(true));
          }}
        >
          {copied ? "Copiado ✓" : "Copiar usuario y contraseña"}
        </button>
        <button className="btn btn-small" onClick={onClose}>
          Listo
        </button>
      </div>
    </div>
  );
}

function AddUserForm({
  domain,
  onCreated,
}: {
  domain: string;
  onCreated(created: { name: string; email: string; password: string }): void;
}) {
  const [open, setOpen] = useState(false);
  const [email, setEmail] = useState("");
  const [name, setName] = useState("");
  const [role, setRole] = useState<"user" | "admin">("user");
  const [permissions, setPermissions] = useState<Permission[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  if (!open) {
    return (
      <div className="btn-row add-user-toggle">
        <button className="btn btn-primary btn-small" onClick={() => setOpen(true)}>
          + Agregar usuario
        </button>
      </div>
    );
  }

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setError(null);
    try {
      const { user, password } = await api.adminCreateUser({ email, name, role, permissions });
      onCreated({ name: user.name, email: user.email, password });
      setEmail("");
      setName("");
      setRole("user");
      setPermissions([]);
      setOpen(false);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <form className="upload-card add-user" onSubmit={submit}>
      <strong>Agregar usuario</strong>
      <div className="upload-fields">
        <label className="field">
          <span>Email</span>
          <input
            type="email"
            required
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder={domain ? `nombre.apellido@${domain}` : "persona@empresa.com"}
            autoFocus
          />
        </label>
        <label className="field">
          <span>Nombre</span>
          <input required value={name} onChange={(e) => setName(e.target.value)} placeholder="Nombre Apellido" maxLength={80} />
        </label>
        <label className="field field-narrow">
          <span>Rol</span>
          <select className="select" value={role} onChange={(e) => setRole(e.target.value as "user" | "admin")}>
            <option value="user">Usuario</option>
            <option value="admin">Admin</option>
          </select>
        </label>
      </div>
      {role === "user" ? (
        <div className="perm-row">
          <span className="muted small">Permisos:</span>
          {(Object.keys(PERMISSION_LABELS) as Permission[]).map((p) => (
            <label key={p} className="perm">
              <input
                type="checkbox"
                checked={permissions.includes(p)}
                onChange={() =>
                  setPermissions((prev) => (prev.includes(p) ? prev.filter((x) => x !== p) : [...prev, p]))
                }
              />
              {PERMISSION_LABELS[p]}
            </label>
          ))}
        </div>
      ) : (
        <span className="muted small">Un admin puede todo: emuladores, versiones, usuarios y el panel de admin.</span>
      )}
      {error && <div className="banner banner-error">{error}</div>}
      <div className="btn-row">
        <button className="btn btn-primary btn-small" disabled={saving}>
          {saving ? "Creando…" : "Crear y generar contraseña"}
        </button>
        <button type="button" className="btn btn-small" onClick={() => setOpen(false)}>
          Cancelar
        </button>
      </div>
    </form>
  );
}
