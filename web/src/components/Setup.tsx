import { useState, type FormEvent } from "react";
import { APP_VERSION } from "../app-version";
import { api, type User } from "../api";

interface Props {
  emailDomain: string;
  onDone(user: User): void;
}

/** Primera vez: crea el único admin inicial. Después ya no se muestra. */
export function Setup({ emailDomain, onDone }: Props) {
  const [email, setEmail] = useState("");
  const [name, setName] = useState("");
  const [password, setPassword] = useState("");
  const [password2, setPassword2] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (password !== password2) {
      setError("Las contraseñas no coinciden");
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const { user } = await api.setup({ email, name, password });
      onDone(user);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="login">
      <form className="login-card" onSubmit={submit}>
        <div className="brand login-brand">
          <span className="brand-dot" />
          Panephone
        </div>
        <h1 className="setup-title">Configuración inicial</h1>
        <p className="muted small app-version">v{APP_VERSION}</p>
        <p className="muted small">
          No hay usuarios todavía. Creá el primer administrador para empezar a usar el lab. Después vas a poder dar de
          alta al resto desde Admin.
        </p>

        <label className="field">
          <span>Tu nombre</span>
          <input
            required
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="Nombre Apellido"
            maxLength={80}
            autoFocus
          />
        </label>
        <label className="field">
          <span>Email</span>
          <input
            type="email"
            autoComplete="username"
            required
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder={emailDomain ? `nombre.apellido@${emailDomain}` : "vos@empresa.com"}
          />
        </label>
        <label className="field">
          <span>Contraseña</span>
          <div className="password-input">
            <input
              type={showPassword ? "text" : "password"}
              autoComplete="new-password"
              autoCapitalize="off"
              autoCorrect="off"
              spellCheck={false}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              required
              minLength={10}
            />
            <button
              type="button"
              className="password-toggle"
              onClick={() => setShowPassword((v) => !v)}
              aria-label={showPassword ? "Ocultar contraseña" : "Mostrar contraseña"}
              aria-pressed={showPassword}
              title={showPassword ? "Ocultar contraseña" : "Mostrar contraseña"}
            >
              {showPassword ? (
                <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94" />
                  <path d="M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19" />
                  <path d="M14.12 14.12a3 3 0 1 1-4.24-4.24" />
                  <line x1="1" y1="1" x2="23" y2="23" />
                </svg>
              ) : (
                <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z" />
                  <circle cx="12" cy="12" r="3" />
                </svg>
              )}
            </button>
          </div>
        </label>
        <label className="field">
          <span>Repetí la contraseña</span>
          <input
            type={showPassword ? "text" : "password"}
            autoComplete="new-password"
            autoCapitalize="off"
            autoCorrect="off"
            spellCheck={false}
            value={password2}
            onChange={(e) => setPassword2(e.target.value)}
            required
            minLength={10}
          />
        </label>

        {error && <div className="banner banner-error">{error}</div>}

        <button className="btn btn-primary btn-block" disabled={loading}>
          {loading ? "Creando…" : "Crear administrador"}
        </button>
        <p className="muted small">Mínimo 10 caracteres. Guardá la contraseña: sos el primer acceso al lab.</p>
      </form>
    </div>
  );
}
