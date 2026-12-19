import { useCallback, useEffect, useRef, useState, type DragEvent, type FormEvent } from "react";
import { api, uploadVersion, type AppVersion, type VersionsResponse } from "../api";
import { useConfirm } from "./ConfirmDialog";

const dateFormat = new Intl.DateTimeFormat("es-AR", { dateStyle: "short", timeStyle: "short" });
const mb = (bytes: number) => `${(bytes / 1024 / 1024).toFixed(1)} MB`;

/** Sección para subir APKs release, marcar la vigente y borrar (permiso "Administrar versiones"). */
export function Versions() {
  const { confirm } = useConfirm();
  const [data, setData] = useState<VersionsResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setData(await api.versions());
    } catch (err) {
      setError((err as Error).message);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const act = async (key: string, fn: () => Promise<unknown>, confirmText?: string) => {
    if (
      confirmText &&
      !(await confirm({
        title: confirmText,
        confirmLabel: /borrar/i.test(confirmText) ? "Borrar" : "Aceptar",
        danger: /borrar/i.test(confirmText),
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

  return (
    <section className="admin">
      <div className="picker-head">
        <div>
          <h1>Versiones de la app</h1>
          <p className="muted">
            APKs que se instalan en los emuladores. La <strong>vigente</strong> es la que
            se usa por defecto; quien tenga permiso puede elegir otra. Los APKs no se pueden descargar desde el lab.
          </p>
        </div>
      </div>

      <UploadForm maxMb={data?.maxUploadMb ?? 500} onUploaded={load} />

      {error && <div className="banner banner-error">{error}</div>}

      <h2 className="admin-title">Subidas</h2>
      {!data && <p className="muted">Cargando…</p>}
      {data && data.versions.length === 0 && <p className="muted">Todavía no hay versiones. Subí el primer APK.</p>}
      <div className="rec-list">
        {data?.versions.map((v) => (
          <VersionItem
            key={v.id}
            version={v}
            current={v.id === data.currentId}
            busy={busy}
            onSetCurrent={() => act(`current:${v.id}`, () => api.setCurrentVersion(v.id))}
            onSave={(patch) => act(`save:${v.id}`, () => api.updateVersion(v.id, patch))}
            onDelete={() =>
              act(`delete:${v.id}`, () => api.deleteVersion(v.id), `¿Borrar "${v.name}"? No se puede deshacer.`)
            }
          />
        ))}
      </div>
    </section>
  );
}

function UploadForm({ maxMb, onUploaded }: { maxMb: number; onUploaded: () => void }) {
  const [file, setFile] = useState<File | null>(null);
  const [name, setName] = useState("");
  const [notes, setNotes] = useState("");
  const [progress, setProgress] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const input = useRef<HTMLInputElement>(null);

  const pick = (f: File | undefined) => {
    setError(null);
    setMessage(null);
    if (!f) return;
    if (!f.name.toLowerCase().endsWith(".apk")) {
      setError("Tiene que ser un archivo .apk");
      return;
    }
    if (f.size > maxMb * 1024 * 1024) {
      setError(`El archivo pesa ${mb(f.size)} y el máximo es ${maxMb} MB`);
      return;
    }
    setFile(f);
  };

  const onDrop = (e: DragEvent) => {
    e.preventDefault();
    setDragging(false);
    pick(e.dataTransfer.files[0]);
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!file) return;
    setError(null);
    setMessage(null);
    setProgress(0);
    try {
      const { version } = await uploadVersion(file, { name, notes }, setProgress);
      setMessage(`Se subió "${version.name}" (${version.versionName}, versionCode ${version.versionCode}).`);
      setFile(null);
      setName("");
      setNotes("");
      if (input.current) input.current.value = "";
      onUploaded();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setProgress(null);
    }
  };

  const uploading = progress !== null;

  return (
    <form className="upload-card" onSubmit={submit}>
      <div
        className={`dropzone ${dragging ? "dragging" : ""} ${file ? "has-file" : ""}`}
        onDragOver={(e) => {
          e.preventDefault();
          setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={onDrop}
        onClick={() => !uploading && input.current?.click()}
      >
        <input
          ref={input}
          type="file"
          accept=".apk,application/vnd.android.package-archive"
          hidden
          onChange={(e) => pick(e.target.files?.[0])}
        />
        {file ? (
          <>
            <strong>{file.name}</strong>
            <span className="muted small">{mb(file.size)} · clic para cambiar</span>
          </>
        ) : (
          <>
            <strong>Arrastrá un APK o hacé clic</strong>
            <span className="muted small">
              Hasta {maxMb} MB. Un APK debug de React Native o Flutter necesita Metro/tooling; sin eso no abre.
            </span>
          </>
        )}
      </div>

      <div className="upload-fields">
        <label className="field">
          <span>Nombre</span>
          <input
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="Por ejemplo: 5.0.0 QA – fix login (vacío = versión del APK)"
            maxLength={80}
          />
        </label>
        <label className="field">
          <span>Notas</span>
          <input value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Qué cambia, qué probar" maxLength={1000} />
        </label>
        <button className="btn btn-primary" disabled={!file || uploading}>
          {uploading ? (progress! < 1 ? `Subiendo ${Math.round(progress! * 100)}%…` : "Validando…") : "Subir versión"}
        </button>
      </div>

      {uploading && (
        <div className="progress">
          <div style={{ width: `${Math.round(progress! * 100)}%` }} />
        </div>
      )}
      {error && <div className="banner banner-error">{error}</div>}
      {message && <div className="banner banner-info">{message}</div>}
    </form>
  );
}

function VersionItem({
  version: v,
  current,
  busy,
  onSetCurrent,
  onSave,
  onDelete,
}: {
  version: AppVersion;
  current: boolean;
  busy: string | null;
  onSetCurrent(): void;
  onSave(patch: { name: string; notes: string }): void;
  onDelete(): void;
}) {
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState(v.name);
  const [notes, setNotes] = useState(v.notes);

  return (
    <article className={`rec-item ${current ? "version-current" : ""}`}>
      <div className="rec-main">
        <div>
          {editing ? (
            <div className="upload-fields">
              <label className="field">
                <span>Nombre</span>
                <input value={name} onChange={(e) => setName(e.target.value)} maxLength={80} />
              </label>
              <label className="field">
                <span>Notas</span>
                <input value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={1000} />
              </label>
            </div>
          ) : (
            <>
              <div>
                <strong>{v.name}</strong> {current && <span className="tag tag-ok">vigente</span>}
              </div>
              {v.notes && <div className="small">{v.notes}</div>}
            </>
          )}
          <div className="muted small">
            {v.versionName} (versionCode {v.versionCode}) · {mb(v.bytes)} · {v.abis.join(", ") || "sin código nativo"}
            {v.minSdk && ` · Android API ${v.minSdk}+`}
          </div>
          <div className="muted small">
            Subida por {v.uploadedBy.name} · {dateFormat.format(v.uploadedAt)} · sha256 {v.sha256.slice(0, 12)}
          </div>
        </div>
        <div className="btn-row">
          {editing ? (
            <>
              <button
                className="btn btn-small btn-primary"
                disabled={busy !== null}
                onClick={() => {
                  onSave({ name, notes });
                  setEditing(false);
                }}
              >
                Guardar
              </button>
              <button
                className="btn btn-small"
                onClick={() => {
                  setName(v.name);
                  setNotes(v.notes);
                  setEditing(false);
                }}
              >
                Cancelar
              </button>
            </>
          ) : (
            <>
              {!current && (
                <button className="btn btn-small" disabled={busy !== null} onClick={onSetCurrent}>
                  Marcar vigente
                </button>
              )}
              <button className="btn btn-small" onClick={() => setEditing(true)}>
                Editar
              </button>
              <button
                className="btn btn-small btn-danger"
                disabled={busy !== null || current}
                title={current ? "Marcá otra como vigente antes de borrarla" : undefined}
                onClick={onDelete}
              >
                Borrar
              </button>
            </>
          )}
        </div>
      </div>
    </article>
  );
}
