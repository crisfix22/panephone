import { useCallback, useEffect, useState } from "react";
import { Power, Smartphone } from "lucide-react";
import { api, can, type Model, type ModelsResponse, type MyState, type User } from "../api";
import { useVersions, VersionSelect, versionLabel } from "./VersionSelect";

const STATUS_LABEL: Record<Model["status"], string> = {
  off: "Apagado",
  booting: "Encendiendo…",
  ready: "Encendido",
  stopping: "Apagando…",
};

interface Props {
  user: User;
  myState: MyState;
  notice: string | null;
  onDismissNotice(): void;
  onStateChange(state: MyState): void;
  onLeave(): void;
}

export function ModelPicker({ user, myState, notice, onDismissNotice, onStateChange, onLeave }: Props) {
  const [data, setData] = useState<ModelsResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [claiming, setClaiming] = useState<string | null>(null);
  const versions = useVersions();
  const canSwitch = can(user, "versions.switch");
  /** Versión elegida para la próxima sesión (null = la vigente). */
  const [versionId, setVersionId] = useState<string | null>(null);
  const chosen = versionId ?? versions?.currentId ?? null;
  const currentVersion = versions?.versions.find((v) => v.id === versions.currentId) ?? null;

  const load = useCallback(async () => {
    try {
      setData(await api.models());
      setError(null);
    } catch (err) {
      setError((err as Error).message);
    }
  }, []);

  useEffect(() => {
    void load();
    const timer = setInterval(load, 3000);
    return () => clearInterval(timer);
  }, [load]);

  // El aviso de sesión terminada se oculta solo.
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(onDismissNotice, 5000);
    return () => clearTimeout(timer);
    // onDismissNotice es estable en la práctica (setState); solo reaccionamos al mensaje.
  }, [notice]);

  const claim = async (model: Model) => {
    setClaiming(model.id);
    setError(null);
    onDismissNotice();
    try {
      onStateChange(await api.claim(model.id, canSwitch ? chosen : null));
      await load();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setClaiming(null);
    }
  };

  const stop = async (model: Model) => {
    try {
      await api.adminStop(model.id);
      await load();
    } catch (err) {
      setError((err as Error).message);
    }
  };

  const running = data?.models.filter((m) => m.status !== "off").length ?? 0;
  const busyElsewhere = myState.state !== "none";

  return (
    <section className="picker">
      <div className="picker-head">
        <div>
          <h1>Elegí un modelo</h1>
          <p className="muted">Una persona por emulador. Si está ocupado, hacés fila y entrás al liberarse.</p>
        </div>
        <div className="picker-head-meta">
          {data && (
            <span className="pill" title={`Sesión: ${data.limits.idleMinutes} min idle · ${data.limits.maxMinutes} min máx`}>
              {running} / {data.maxEmulators} encendidos
            </span>
          )}
          {versions && versions.versions.length > 0 && (
            <div className="version-chip">
              <span className="side-label">Versión</span>
              {canSwitch && versions.versions.length > 1 ? (
                <VersionSelect data={versions} value={chosen} onChange={setVersionId} disabled={myState.state !== "none"} />
              ) : (
                currentVersion && <strong className="small">{versionLabel(currentVersion)}</strong>
              )}
            </div>
          )}
        </div>
      </div>

      {notice && (
        <div className="banner banner-info">
          {notice}
          <button type="button" className="link" onClick={onDismissNotice}>
            Cerrar
          </button>
        </div>
      )}

      {myState.state === "queued" && (
        <div className="banner banner-queue">
          <div className="spinner spinner-dark" />
          <div>
            <strong>
              Estás en la fila de {modelName(data, myState.avd)}: {myState.position}° de {myState.queueLength}.
            </strong>
            <p className="muted small">No cierres esta pestaña: cuando se libere, entrás automáticamente.</p>
          </div>
          <button type="button" className="btn" onClick={onLeave}>
            Salir de la fila
          </button>
        </div>
      )}

      {myState.state === "booting" && (
        <div className="banner banner-queue">
          <div className="spinner spinner-dark" />
          <div>
            <strong>Encendiendo {modelName(data, myState.avd)}…</strong>
            <p className="muted small">Tarda entre 20 y 60 segundos la primera vez. Se abre solo cuando esté listo.</p>
          </div>
          <button type="button" className="btn" onClick={onLeave}>
            Cancelar
          </button>
        </div>
      )}

      {error && <div className="banner banner-error">{error}</div>}
      {!data && !error && (
        <div className="grid">
          <div className="card card-skeleton" />
          <div className="card card-skeleton" />
        </div>
      )}
      {data && data.models.length === 0 && (
        <div className="banner">
          No hay AVDs instalados. Creá uno desde Android Studio (Device Manager) o con <code>avdmanager</code>.
        </div>
      )}

      <div className="grid">
        {data?.models.map((m) => {
          const mine = "avd" in myState && myState.avd === m.id;
          const free = !m.inUseBy && m.status !== "booting" && m.status !== "stopping";
          const statusText = m.inUseBy
            ? `En uso por ${m.inUseBy}`
            : m.status === "ready"
              ? "Libre"
              : STATUS_LABEL[m.status];
          return (
            <article key={m.id} className={`card status-${m.status} ${mine ? "card-mine" : ""} ${free && !m.inUseBy ? "card-free" : ""}`}>
              <div className="card-phone" style={{ aspectRatio: m.width && m.height ? `${m.width} / ${m.height}` : "9 / 19.5" }}>
                <Smartphone size={22} strokeWidth={1.6} aria-hidden />
                <span>{m.width && m.height ? `${m.width}×${m.height}` : "?"}</span>
              </div>
              <div className="card-body">
                <div className="card-title-row">
                  <h2>{m.displayName}</h2>
                  <span className={`status-badge ${m.inUseBy ? "busy" : m.status}`}>
                    <span className={`dot dot-${m.inUseBy ? "busy" : m.status}`} />
                    {m.status === "ready" && !m.inUseBy ? "Libre" : m.inUseBy ? "Ocupado" : STATUS_LABEL[m.status]}
                  </span>
                </div>
                <p className="muted small">
                  {[m.androidVersion && `Android ${m.androidVersion}`, m.density && `${m.density} dpi`]
                    .filter(Boolean)
                    .join(" · ") || m.id}
                </p>
                <p className="card-status-detail muted small">
                  {statusText}
                  {m.queueLength > 0 && ` · ${m.queueLength} en la fila`}
                  {m.status === "off" && !m.inUseBy && " · Se enciende al elegirlo"}
                </p>
                {m.error && <p className="error small">{m.error}</p>}
                <div className="card-actions">
                  <button
                    type="button"
                    className="btn btn-primary btn-card"
                    disabled={claiming !== null || busyElsewhere}
                    onClick={() => claim(m)}
                    title={busyElsewhere && !mine ? "Ya tenés una sesión o lugar en la fila" : undefined}
                  >
                    {claiming === m.id ? "Pidiendo…" : m.inUseBy || m.queueLength > 0 ? "Hacer fila" : "Usar"}
                  </button>
                  {user.role === "admin" && m.startedByLab && m.status === "ready" && (
                    <button type="button" className="btn btn-icon" onClick={() => stop(m)} title="Apagar emulador">
                      <Power size={16} />
                      Apagar
                    </button>
                  )}
                </div>
              </div>
            </article>
          );
        })}
      </div>
    </section>
  );
}

function modelName(data: ModelsResponse | null, avd: string) {
  return data?.models.find((m) => m.id === avd)?.displayName ?? avd;
}
