import {
  useEffect,
  useRef,
  useState,
  type ButtonHTMLAttributes,
  type ClipboardEvent,
  type KeyboardEvent,
  type PointerEvent,
  type ReactNode,
  type WheelEvent,
} from "react";
import { Camera, ChevronLeft, Circle, RotateCcw, Square, X } from "lucide-react";
import { api, can, type ActiveRecording, type Model, type MyState, type User, type VersionSummary } from "../api";
import { useConfirm } from "./ConfirmDialog";
import { useVersions, VersionSelect, versionLabel } from "./VersionSelect";
import { DeviceStream } from "../stream/device-stream";
import type { ClientMessage } from "../stream/protocol";

const ICON = { size: 18, strokeWidth: 2 } as const;

/** Teclas del teclado físico → keycodes de Android. */
const KEYCODES: Record<string, number> = {
  Enter: 66,
  Backspace: 67,
  Tab: 61,
  Escape: 111,
  Delete: 112,
  ArrowUp: 19,
  ArrowDown: 20,
  ArrowLeft: 21,
  ArrowRight: 22,
  Home: 122,
  End: 123,
};

type Scale = "fit" | "real";

interface Props {
  avd: string;
  /** Epoch ms en que se cierra la sesión si no hay actividad. */
  idleDeadline: number | null;
  /** Epoch ms en que se cierra la sesión sí o sí. */
  hardDeadline: number | null;
  /** El usuario terminó la sesión. */
  onLeave(): void;
  /** El servidor cerró la sesión (inactividad, tiempo máximo, admin…). */
  onEnded(reason: string): void;
  /** Grabación en curso de este usuario, si hay. */
  recording: ActiveRecording | null;
  onStateChange(state: MyState): void;
  onOpenRecordings(): void;
  user: User;
  /** Versión de la app de esta sesión. */
  version: VersionSummary | null;
  /** "Instalando …" mientras se prepara la app. */
  preparing: string | null;
  prepareError: string | null;
}

/** Segundos transcurridos desde `since`, actualizado cada segundo. */
function useElapsed(since: number | null) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (since === null) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [since]);
  return since === null ? 0 : Math.max(0, now - since);
}

function formatLeft(ms: number) {
  const total = Math.max(0, Math.round(ms / 1000));
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")}`;
}

/** Toast corto en el stage (captura guardada, grabación, etc.). */
function useToast() {
  const [toast, setToast] = useState<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const show = (message: string) => {
    setToast(message);
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => setToast(null), 3200);
  };
  useEffect(() => () => {
    if (timer.current) clearTimeout(timer.current);
  }, []);
  return { toast, show };
}

/** Tiempo restante de la sesión: el menor entre inactividad y máximo. */
function SessionTimer({ idleDeadline, hardDeadline }: Pick<Props, "idleDeadline" | "hardDeadline">) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  if (!idleDeadline || !hardDeadline) return null;
  const idleLeft = idleDeadline - now;
  const hardLeft = hardDeadline - now;
  const byIdle = idleLeft < hardLeft;
  const left = Math.min(idleLeft, hardLeft);
  const warn = left < 60_000;
  return (
    <div className={`viewer-timer ${warn ? "viewer-timer-warn" : ""}`} title={byIdle ? "Se renueva al usar la pantalla" : "Máximo por sesión"}>
      <span className="viewer-timer-label">{byIdle ? "Inactivo en" : "Fin en"}</span>
      <strong>{formatLeft(left)}</strong>
    </div>
  );
}

/** Indicador visible sobre la pantalla mientras se graba. */
function RecordingBadge({ recording }: { recording: ActiveRecording }) {
  const elapsed = useElapsed(recording.startedAt);
  return (
    <div className="rec-badge" role="status">
      <span className="rec-dot" /> Grabando {formatLeft(elapsed)}
    </div>
  );
}

/** Versión en el header del viewer: se ve qué build se prueba y, con permiso, se cambia. */
function VersionBar({
  user,
  version,
  preparing,
  prepareError,
  onStateChange,
}: Pick<Props, "user" | "version" | "preparing" | "prepareError" | "onStateChange">) {
  const { confirm } = useConfirm();
  const versions = useVersions();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  /** Fuerza a resetear el <select> si el usuario cancela el confirm. */
  const [selectKey, setSelectKey] = useState(0);
  if (!versions || versions.versions.length === 0) {
    return (
      <div className="viewer-version" title="Todavía no hay APKs subidos al lab">
        <span className="viewer-timer-label">Versión</span>
        <strong className="small">{version ? versionLabel(version) : "La del emulador"}</strong>
      </div>
    );
  }

  const canSwitch = can(user, "versions.switch") && versions.versions.length > 1;
  const currentId = version?.id ?? versions.currentId;

  const switchTo = async (id: string) => {
    if (!id || id === version?.id) return;
    const v = versions.versions.find((x) => x.id === id);
    const label = v ? versionLabel(v) : "esa versión";
    const ok = await confirm({
      title: `¿Probar ${label}?`,
      body: "Se reinstala en el emulador y se borran los datos de la app (incluye sesión iniciada). Seguís en esta sesión.",
      confirmLabel: "Probar",
    });
    if (!ok) {
      setSelectKey((k) => k + 1);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      // Mantiene el lease: solo cambia la build instalada.
      onStateChange(await api.switchVersion(id));
    } catch (err) {
      setError((err as Error).message);
      setSelectKey((k) => k + 1);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className={`viewer-version ${preparing || busy ? "viewer-version-busy" : ""}`}>
      <span className="viewer-timer-label">Versión</span>
      {canSwitch ? (
        <VersionSelect
          key={`${currentId}-${selectKey}`}
          data={versions}
          value={currentId}
          onChange={(id) => void switchTo(id)}
          disabled={!!preparing || busy}
        />
      ) : (
        <strong className="small">{version ? versionLabel(version) : "La del emulador"}</strong>
      )}
      {(prepareError || error) && (
        <span className="error small viewer-version-error" title={prepareError ?? error ?? undefined}>
          {prepareError ?? error}
        </span>
      )}
    </div>
  );
}

/** Botón de la barra de tools con tooltip al hover. */
function ToolBtn({
  tip,
  label,
  className,
  children,
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & { tip: string; label: ReactNode }) {
  return (
    <button type="button" className={`toolbtn ${className ?? ""}`} {...props}>
      {children}
      <span className="toolbtn-label">{label}</span>
      <span className="tool-tip" role="tooltip">
        {tip}
      </span>
    </button>
  );
}

export function DeviceViewer({
  avd,
  idleDeadline,
  hardDeadline,
  onLeave,
  onEnded,
  recording,
  onStateChange,
  onOpenRecordings,
  user,
  version,
  preparing,
  prepareError,
}: Props) {
  const screenRef = useRef<HTMLDivElement>(null);
  const streamRef = useRef<DeviceStream | null>(null);
  /** browser pointerId → slot 0..9 (scrcpy los trata como dedos distintos). */
  const pointers = useRef(new Map<number, number>());

  const [model, setModel] = useState<Model | null>(null);
  const [size, setSize] = useState<{ width: number; height: number } | null>(null);
  const [status, setStatus] = useState("Conectando…");
  const [error, setError] = useState<string | null>(null);
  const [live, setLive] = useState(false);
  const [scale, setScale] = useState<Scale>("fit");
  const [attempt, setAttempt] = useState(0);
  const [moreOpen, setMoreOpen] = useState(false);
  const [recBusy, setRecBusy] = useState(false);
  const { toast, show: showToast } = useToast();
  const onEndedRef = useRef(onEnded);
  onEndedRef.current = onEnded;
  const elapsed = useElapsed(recording?.startedAt ?? null);

  useEffect(() => {
    api
      .models()
      .then((r) => setModel(r.models.find((m) => m.id === avd) ?? null))
      .catch(() => {});
  }, [avd]);

  useEffect(() => {
    if (!DeviceStream.isSupported) {
      setError("Este browser no soporta WebCodecs. Usá Chrome o Edge actualizados (y HTTPS o localhost).");
      return;
    }
    setError(null);
    setLive(false);
    setStatus("Conectando…");

    const stream = new DeviceStream(avd, {
      onMeta: (meta) => setSize({ width: meta.width, height: meta.height }),
      onStatus: setStatus,
      onError: setError,
      onClosed: (reason, leaseEnded) => {
        setLive(false);
        if (leaseEnded) onEndedRef.current(reason);
        else setError((prev) => prev ?? `Desconectado: ${reason}`);
      },
      onFirstFrame: () => setLive(true),
    });
    streamRef.current = stream;
    if (import.meta.env.DEV) (window as unknown as { __stream: DeviceStream }).__stream = stream;
    stream.canvas.className = "screen-canvas";
    screenRef.current?.appendChild(stream.canvas);

    return () => {
      stream.dispose();
      stream.canvas.remove();
      streamRef.current = null;
    };
  }, [avd, attempt]);

  const send = (msg: ClientMessage) => streamRef.current?.send(msg);

  const normalized = (e: { clientX: number; clientY: number }) => {
    const rect = streamRef.current!.canvas.getBoundingClientRect();
    return { fx: (e.clientX - rect.left) / rect.width, fy: (e.clientY - rect.top) / rect.height };
  };

  const slotFor = (pointerId: number) => {
    let slot = pointers.current.get(pointerId);
    if (slot === undefined) {
      const used = new Set(pointers.current.values());
      slot = [...Array(10).keys()].find((s) => !used.has(s)) ?? 0;
      pointers.current.set(pointerId, slot);
    }
    return slot;
  };

  const onPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    if (!live || e.button > 0) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    e.currentTarget.focus();
    send({ t: "touch", a: "down", id: slotFor(e.pointerId), ...normalized(e) });
  };

  const onPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    if (!pointers.current.has(e.pointerId)) return;
    send({ t: "touch", a: "move", id: pointers.current.get(e.pointerId)!, ...normalized(e) });
  };

  const onPointerEnd = (e: PointerEvent<HTMLDivElement>, a: "up" | "cancel") => {
    const slot = pointers.current.get(e.pointerId);
    if (slot === undefined) return;
    send({ t: "touch", a, id: slot, ...normalized(e) });
    pointers.current.delete(e.pointerId);
  };

  const onWheel = (e: WheelEvent<HTMLDivElement>) => {
    if (!live) return;
    send({ t: "scroll", ...normalized(e), dx: e.deltaX, dy: e.deltaY });
  };

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (!live) return;
    // Dejamos pasar Cmd/Ctrl+V para que llegue el evento paste.
    if (e.metaKey || e.ctrlKey) return;
    const code = KEYCODES[e.key];
    if (code !== undefined) {
      e.preventDefault();
      send({ t: "keycode", code });
    } else if (e.key.length === 1) {
      e.preventDefault();
      send({ t: "text", text: e.key });
    }
  };

  const onPaste = (e: ClipboardEvent<HTMLDivElement>) => {
    const text = e.clipboardData.getData("text");
    if (text) send({ t: "text", text });
    e.preventDefault();
  };

  const screenshot = async () => {
    const blob = await streamRef.current?.snapshot();
    if (!blob) return;
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `${avd}-${new Date().toISOString().replace(/[:.]/g, "-")}.png`;
    a.click();
    URL.revokeObjectURL(a.href);
    showToast("Captura descargada");
  };

  const toggleRecording = async () => {
    setRecBusy(true);
    try {
      if (recording) {
        const res = await api.recordingStop();
        onStateChange(res);
        if (res.stopped) showToast(`Grabación guardada (${Math.round(res.stopped.durationSeconds ?? 0)} s)`);
        else showToast("No se guardó nada: no llegó ningún cuadro");
      } else {
        onStateChange(await api.recordingStart());
        showToast("Grabando…");
      }
    } catch (err) {
      showToast((err as Error).message);
    } finally {
      setRecBusy(false);
    }
  };

  // Atajos globales del viewer (Cmd/Ctrl+Shift) para no pelear con el teclado de la app.
  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || !e.shiftKey) return;
      const key = e.key.toLowerCase();
      if (key === "r") {
        e.preventDefault();
        if (!recBusy && (live || recording)) void toggleRecording();
      } else if (key === "s") {
        e.preventDefault();
        if (live) void screenshot();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [live, recording, recBusy]);

  // "Tamaño real": el tamaño en dp que tendría el teléfono (px / (dpi / 160)).
  const density = model?.density ?? 160;
  const realStyle =
    scale === "real" && size ? { width: `${size.width / (density / 160)}px`, height: "auto" } : undefined;
  const aspect = size ? `${size.width} / ${size.height}` : model?.width && model.height ? `${model.width} / ${model.height}` : "9 / 20";

  const metaBits = [
    size && `${size.width}×${size.height}`,
    model?.androidVersion && `Android ${model.androidVersion}`,
    model?.density && `${model.density} dpi`,
  ].filter(Boolean);

  return (
    <section className="viewer">
      <header className="viewer-bar">
        <div className="viewer-bar-info">
          <h1 className="viewer-title">{model?.displayName ?? avd}</h1>
          {metaBits.length > 0 && <p className="muted small">{metaBits.join(" · ")}</p>}
        </div>
        <VersionBar
          user={user}
          version={version}
          preparing={preparing}
          prepareError={prepareError}
          onStateChange={onStateChange}
        />
        <SessionTimer idleDeadline={idleDeadline} hardDeadline={hardDeadline} />
        <div className="viewer-bar-actions">
          <span className="tip-wrap">
            <button type="button" className={`btn btn-small ${moreOpen ? "active" : ""}`} onClick={() => setMoreOpen((v) => !v)}>
              Más
            </button>
            <span className="tool-tip tool-tip-below" role="tooltip">
              Tamaño de pantalla y atajos
            </span>
          </span>
          <span className="tip-wrap">
            <button type="button" className="btn btn-small btn-danger" onClick={onLeave}>
              Terminar sesión
            </button>
            <span className="tool-tip tool-tip-below" role="tooltip">
              Liberá el emulador; se borran los datos de la app
            </span>
          </span>
        </div>
      </header>

      {moreOpen && (
        <div className="viewer-more">
          <div className="viewer-more-block">
            <span className="side-label">Vista</span>
            <div className="segmented">
              <button type="button" className={scale === "fit" ? "active" : ""} onClick={() => setScale("fit")}>
                Ajustar
              </button>
              <button type="button" className={scale === "real" ? "active" : ""} onClick={() => setScale("real")}>
                Tamaño real
              </button>
            </div>
          </div>
          <p className="muted small hint-inline">
            Clic en la pantalla para el teclado. Cmd/Ctrl+V pega texto. Cmd/Ctrl+Shift+R graba · Cmd/Ctrl+Shift+S captura.
            Al terminar, los datos de la app se borran.
          </p>
        </div>
      )}

      <div className="stage">
        {recording && <RecordingBadge recording={recording} />}
        {preparing && (
          <div className="prep-badge" role="status">
            <span className="spinner spinner-dark" /> {preparing}
          </div>
        )}
        {toast && (
          <div className="viewer-toast" role="status">
            {toast}
            {toast.startsWith("Grabación guardada") && (
              <>
                {" "}
                <button type="button" className="link inline" onClick={onOpenRecordings}>
                  Ver grabaciones
                </button>
              </>
            )}
          </div>
        )}

        <div className="stage-row">
          <div className={`phone ${scale} ${recording ? "phone-recording" : ""}`} style={realStyle}>
            <div
              ref={screenRef}
              className="screen"
              style={{ aspectRatio: aspect }}
              tabIndex={0}
              onPointerDown={onPointerDown}
              onPointerMove={onPointerMove}
              onPointerUp={(e) => onPointerEnd(e, "up")}
              onPointerCancel={(e) => onPointerEnd(e, "cancel")}
              onWheel={onWheel}
              onKeyDown={onKeyDown}
              onPaste={onPaste}
              onContextMenu={(e) => e.preventDefault()}
            >
              {!live && (
                <div className="screen-overlay">
                  {error ? (
                    <>
                      <p>{error}</p>
                      <button type="button" className="btn btn-primary" onClick={() => setAttempt((n) => n + 1)}>
                        Reconectar
                      </button>
                    </>
                  ) : (
                    <>
                      <div className="spinner" />
                      <p>{status}</p>
                    </>
                  )}
                </div>
              )}
            </div>
          </div>

          <aside className="toolrail" aria-label="Herramientas del emulador">
            <div className="toolrail-group">
              <ToolBtn
                className={recording ? "toolbtn-recording" : ""}
                disabled={recBusy || (!live && !recording)}
                onClick={() => void toggleRecording()}
                label={recording ? formatLeft(elapsed) : "Grabar"}
                tip={
                  recording
                    ? `Detener y guardar el video (⌘⇧R). Llevás ${formatLeft(elapsed)}.`
                    : "Graba la pantalla del emulador en MP4 (⌘⇧R)"
                }
              >
                {recording ? <span className="toolbtn-stop" /> : <span className="toolbtn-rec" />}
              </ToolBtn>
              <ToolBtn
                disabled={!live}
                onClick={() => void screenshot()}
                label="Captura"
                tip="Descarga una imagen PNG del cuadro actual (⌘⇧S)"
              >
                <Camera {...ICON} />
              </ToolBtn>
            </div>

            <div className="toolrail-sep" />

            <div className="toolrail-group">
              <ToolBtn disabled={!live} onClick={() => send({ t: "key", key: "back" })} label="Atrás" tip="Botón Atrás de Android">
                <ChevronLeft {...ICON} />
              </ToolBtn>
              <ToolBtn disabled={!live} onClick={() => send({ t: "key", key: "home" })} label="Inicio" tip="Vuelve a la pantalla de inicio">
                <Circle {...ICON} />
              </ToolBtn>
              <ToolBtn
                disabled={!live}
                onClick={() => send({ t: "key", key: "recents" })}
                label="Recientes"
                tip="Lista de apps recientes (cambiar o cerrar)"
              >
                <Square {...ICON} />
              </ToolBtn>
            </div>

            <div className="toolrail-sep" />

            <div className="toolrail-group">
              <ToolBtn
                disabled={!live}
                onClick={() => send({ t: "launch-app" })}
                label="Reiniciar"
                tip="Cierra la app y la vuelve a abrir (mantiene los datos)"
              >
                <RotateCcw {...ICON} />
              </ToolBtn>
              <ToolBtn
                disabled={!live}
                onClick={() => send({ t: "stop-app" })}
                label="Cerrar"
                tip="Cierra la app y vuelve al inicio, sin borrar datos"
              >
                <X {...ICON} />
              </ToolBtn>
            </div>
          </aside>
        </div>
      </div>
    </section>
  );
}
