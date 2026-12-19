import { useCallback, useEffect, useState } from "react";
import { api, can, setUnauthorizedHandler, type MyState, type User } from "./api";
import { Admin } from "./components/Admin";
import { DeviceViewer } from "./components/DeviceViewer";
import { Login } from "./components/Login";
import { ModelPicker } from "./components/ModelPicker";
import { Recordings } from "./components/Recordings";
import { Setup } from "./components/Setup";
import { Sidebar, type Page } from "./components/Sidebar";
import { Versions } from "./components/Versions";

const HASHES: Record<Page, string> = {
  lab: "#/",
  recordings: "#/grabaciones",
  versions: "#/versiones",
  admin: "#/admin",
};
const pageFromHash = (): Page =>
  (Object.keys(HASHES) as Page[]).find((p) => p !== "lab" && HASHES[p] === location.hash) ?? "lab";

/** Cada cuánto preguntamos el estado (también mantiene vivo el lugar en la cola). */
const STATE_POLL_MS = 2000;

export function App() {
  const [user, setUser] = useState<User | null | undefined>(undefined);
  const [needsSetup, setNeedsSetup] = useState<boolean | null>(null);
  const [emailDomain, setEmailDomain] = useState("");
  const [state, setState] = useState<MyState>({ state: "none" });
  /** Mensaje para mostrar cuando termina una sesión (inactividad, tiempo máximo, admin…). */
  const [notice, setNotice] = useState<string | null>(null);
  const [page, setPage] = useState<Page>(pageFromHash);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);

  useEffect(() => {
    const onHash = () => setPage(pageFromHash());
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);

  const go = (next: Page) => {
    location.hash = HASHES[next];
  };

  useEffect(() => {
    setUnauthorizedHandler(() => setUser(null));
    void Promise.all([
      api.setupStatus().then((r) => {
        setNeedsSetup(r.needsSetup);
        setEmailDomain(r.userEmailDomain || "");
      }),
      api
        .me()
        .then((r) => setUser(r.user))
        .catch(() => setUser(null)),
    ]).catch(() => {
      setNeedsSetup(false);
      setUser(null);
    });
  }, []);

  const refreshState = useCallback(async () => {
    try {
      setState(await api.state());
    } catch {
      // Un error de red puntual no cambia lo que se está mostrando.
    }
  }, []);

  // Los permisos los puede cambiar un admin en cualquier momento: los refrescamos sin recargar.
  const loggedIn = !!user;
  useEffect(() => {
    if (!loggedIn) return;
    const timer = setInterval(() => {
      api
        .me()
        .then((r) => setUser((prev) => (JSON.stringify(prev) === JSON.stringify(r.user) ? prev : r.user)))
        .catch(() => {});
    }, 15_000);
    return () => clearInterval(timer);
  }, [loggedIn]);

  useEffect(() => {
    if (!user) return;
    void refreshState();
    const timer = setInterval(refreshState, STATE_POLL_MS);
    return () => clearInterval(timer);
  }, [user, refreshState]);

  const logout = async () => {
    await api.leave().catch(() => {});
    await api.logout().catch(() => {});
    setUser(null);
    setState({ state: "none" });
  };

  const leave = useCallback(async (message?: string) => {
    setState(await api.leave().catch(() => ({ state: "none" }) as MyState));
    if (message) setNotice(message);
  }, []);

  const active = state.state === "active" ? state : null;
  const inViewer = page === "lab" && !!active;

  // Viewer o pantalla angosta: menú colapsado (iconos). El usuario puede expandirlo a mano.
  useEffect(() => {
    const mq = window.matchMedia("(max-width: 900px)");
    const sync = () => {
      if (inViewer || mq.matches) setSidebarCollapsed(true);
      else setSidebarCollapsed(false);
    };
    sync();
    mq.addEventListener("change", sync);
    return () => mq.removeEventListener("change", sync);
  }, [inViewer]);

  if (user === undefined || needsSetup === null) return null;
  if (needsSetup) {
    return (
      <Setup
        emailDomain={emailDomain}
        onDone={(u) => {
          setNeedsSetup(false);
          setUser(u);
        }}
      />
    );
  }
  if (user === null) return <Login onLogin={setUser} />;

  return (
    <div className={`app ${sidebarCollapsed ? "app-nav-collapsed" : ""}`}>
      <Sidebar
        user={user}
        page={page}
        collapsed={sidebarCollapsed}
        onToggleCollapse={() => setSidebarCollapsed((v) => !v)}
        onNavigate={go}
        onLogout={() => void logout()}
        sessionActive={!!active}
        recording={!!state.recording}
        showVersions={can(user, "versions.manage")}
        showAdmin={user.role === "admin"}
      />
      <div className="app-main">
        <main className={`content ${inViewer ? "content-viewer" : ""}`}>
          {page === "versions" && can(user, "versions.manage") ? (
            <Versions />
          ) : page === "admin" && user.role === "admin" ? (
            <Admin user={user} />
          ) : page === "recordings" ? (
            <Recordings user={user} />
          ) : active ? (
            <DeviceViewer
              key={active.leaseId}
              avd={active.avd}
              idleDeadline={active.idleDeadline}
              hardDeadline={active.hardDeadline}
              onLeave={() => leave()}
              onEnded={(reason) => {
                setNotice(reason);
                void refreshState();
              }}
              recording={state.recording ?? null}
              onStateChange={setState}
              onOpenRecordings={() => go("recordings")}
              user={user}
              version={state.version ?? null}
              preparing={active.preparing}
              prepareError={active.prepareError}
            />
          ) : (
            <ModelPicker
              user={user}
              myState={state}
              notice={notice}
              onDismissNotice={() => setNotice(null)}
              onStateChange={setState}
              onLeave={() => leave()}
            />
          )}
        </main>
      </div>
    </div>
  );
}
