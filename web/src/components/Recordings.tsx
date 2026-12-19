import { useCallback, useEffect, useState } from "react";
import { api, type Recording, type RecordingsResponse, type User } from "../api";
import { useConfirm } from "./ConfirmDialog";

const STATUS_LABEL: Record<Recording["status"], string> = {
  recording: "Grabando…",
  done: "Lista",
  failed: "Falló",
  interrupted: "Interrumpida",
};

function formatDuration(seconds: number | null) {
  if (seconds === null) return "—";
  const s = Math.round(seconds);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

function formatBytes(bytes: number | null) {
  if (bytes === null) return "—";
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

const dateFormat = new Intl.DateTimeFormat("es-AR", { dateStyle: "short", timeStyle: "short" });

export function Recordings({ user }: { user: User }) {
  const { confirm } = useConfirm();
  const [data, setData] = useState<RecordingsResponse | null>(null);
  const [all, setAll] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [playing, setPlaying] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setData(await api.recordings(all));
      setError(null);
    } catch (err) {
      setError((err as Error).message);
    }
  }, [all]);

  useEffect(() => {
    void load();
    const timer = setInterval(load, 5000);
    return () => clearInterval(timer);
  }, [load]);

  const remove = async (rec: Recording) => {
    const whose = rec.email === user.email ? "tu grabación" : `la grabación de ${rec.name}`;
    const ok = await confirm({
      title: `¿Borrar ${whose}?`,
      body: `Del ${dateFormat.format(rec.startedAt)}. No se puede deshacer.`,
      confirmLabel: "Borrar",
      danger: true,
    });
    if (!ok) return;
    try {
      await api.deleteRecording(rec.id);
      if (playing === rec.id) setPlaying(null);
      await load();
    } catch (err) {
      setError((err as Error).message);
    }
  };

  return (
    <section className="recordings">
      <div className="picker-head">
        <div>
          <h1>Grabaciones</h1>
          <p className="muted">
            {all ? "Todas las grabaciones del lab." : "Tus grabaciones."}
            {data && ` Se borran solas a los ${data.retentionDays} días. Cada grabación dura hasta ${data.maxMinutes} min.`}
          </p>
        </div>
        {user.role === "admin" && (
          <div className="segmented">
            <button className={!all ? "active" : ""} onClick={() => setAll(false)}>
              Mías
            </button>
            <button className={all ? "active" : ""} onClick={() => setAll(true)}>
              Todas
            </button>
          </div>
        )}
      </div>

      {error && <div className="banner banner-error">{error}</div>}
      {!data && !error && <p className="muted">Cargando…</p>}
      {data && data.recordings.length === 0 && (
        <div className="banner">Todavía no hay grabaciones. Usá “● Grabar” desde un emulador.</div>
      )}

      {data && data.recordings.length > 0 && (
        <div className="rec-list">
          {data.recordings.map((rec) => {
            const ready = rec.status !== "recording" && rec.bytes !== null;
            return (
              <article key={rec.id} className="rec-item">
                <div className="rec-main">
                  <div>
                    <div>
                      <strong>{rec.modelName}</strong>
                      <span className="muted small">
                        {" · "}
                        {dateFormat.format(rec.startedAt)}
                        {all && ` · ${rec.name}`}
                      </span>
                    </div>
                    <div className="muted small">
                      {rec.appVersion && `${rec.appVersion.name} · `}
                      {formatDuration(rec.durationSeconds)} · {formatBytes(rec.bytes)} · {rec.width}×{rec.height}
                      {" · "}
                      <span className={`rec-status rec-status-${rec.status}`}>{STATUS_LABEL[rec.status]}</span>
                      {rec.endReason && ` · ${rec.endReason}`}
                    </div>
                  </div>
                  <div className="btn-row">
                    <button
                      className="btn"
                      disabled={!ready}
                      onClick={() => setPlaying(playing === rec.id ? null : rec.id)}
                    >
                      {playing === rec.id ? "Cerrar" : "Ver"}
                    </button>
                    <a className={`btn ${ready ? "" : "disabled"}`} href={ready ? api.recordingUrl(rec.id, true) : undefined}>
                      Descargar
                    </a>
                    <button className="btn btn-danger" disabled={rec.status === "recording"} onClick={() => remove(rec)}>
                      Borrar
                    </button>
                  </div>
                </div>
                {playing === rec.id && (
                  <video
                    className="rec-player"
                    src={api.recordingUrl(rec.id)}
                    style={{ aspectRatio: `${rec.width} / ${rec.height}` }}
                    controls
                    autoPlay
                    playsInline
                  />
                )}
              </article>
            );
          })}
        </div>
      )}
    </section>
  );
}
