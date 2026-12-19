import {
  LogOut,
  Menu,
  Package,
  PanelLeftClose,
  Settings,
  Smartphone,
  Video,
} from "lucide-react";
import { APP_VERSION } from "../app-version";
import type { User } from "../api";

export type Page = "lab" | "recordings" | "versions" | "admin";

interface Props {
  user: User;
  page: Page;
  collapsed: boolean;
  onToggleCollapse(): void;
  onNavigate(page: Page): void;
  onLogout(): void;
  /** Hay sesión activa con un emulador. */
  sessionActive: boolean;
  /** Hay grabación en curso. */
  recording: boolean;
  showVersions: boolean;
  showAdmin: boolean;
}

function initials(name: string) {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "?";
  if (parts.length === 1) return parts[0]!.slice(0, 2).toUpperCase();
  return `${parts[0]![0] ?? ""}${parts[1]![0] ?? ""}`.toUpperCase();
}

export function Sidebar({
  user,
  page,
  collapsed,
  onToggleCollapse,
  onNavigate,
  onLogout,
  sessionActive,
  recording,
  showVersions,
  showAdmin,
}: Props) {
  const items: { id: Page; label: string; icon: typeof Smartphone; badge?: "session" | "rec"; show: boolean }[] = [
    { id: "lab", label: "Emuladores", icon: Smartphone, badge: sessionActive ? "session" : undefined, show: true },
    { id: "recordings", label: "Grabaciones", icon: Video, badge: recording ? "rec" : undefined, show: true },
    { id: "versions", label: "Versiones", icon: Package, show: showVersions },
    { id: "admin", label: "Admin", icon: Settings, show: showAdmin },
  ];

  return (
    <aside className={`sidebar ${collapsed ? "sidebar-collapsed" : ""}`} aria-label="Navegación">
      <div className="sidebar-top">
        {collapsed ? (
          <button
            type="button"
            className="sidebar-menu-btn"
            onClick={onToggleCollapse}
            title={`Abrir menú · Panephone ${APP_VERSION}`}
            aria-label={`Abrir menú · Panephone ${APP_VERSION}`}
          >
            <Menu size={20} strokeWidth={2} />
          </button>
        ) : (
          <>
            <button type="button" className="sidebar-brand" onClick={() => onNavigate("lab")} title={`Panephone ${APP_VERSION}`}>
              <span className="brand-dot" />
              <span className="sidebar-brand-text">
                <strong>Panephone</strong>
                <span className="muted small">Android lab · {APP_VERSION}</span>
              </span>
            </button>
            <button
              type="button"
              className="sidebar-collapse"
              onClick={onToggleCollapse}
              title="Colapsar menú"
              aria-label="Colapsar menú"
            >
              <PanelLeftClose size={18} />
            </button>
          </>
        )}
      </div>

      <nav className="sidebar-nav">
        {items
          .filter((item) => item.show)
          .map((item) => {
            const Icon = item.icon;
            return (
              <button
                key={item.id}
                type="button"
                className={`sidebar-item ${page === item.id ? "active" : ""}`}
                onClick={() => onNavigate(item.id)}
                title={item.label}
              >
                <Icon size={18} strokeWidth={2} aria-hidden />
                {!collapsed && <span>{item.label}</span>}
                {item.badge === "session" && <span className="nav-dot" title="Tenés un emulador en uso" />}
                {item.badge === "rec" && <span className="rec-dot" title="Grabando" />}
              </button>
            );
          })}
      </nav>

      <div className="sidebar-foot">
        {!collapsed && <p className="sidebar-hint">Self-hosted · keep recordings on this machine</p>}
        <div className={`sidebar-user ${collapsed ? "sidebar-user-collapsed" : ""}`}>
          <span className="sidebar-avatar" aria-hidden>
            {initials(user.name)}
          </span>
          {!collapsed && (
            <div className="sidebar-user-meta">
              <span className="sidebar-user-name">{user.name}</span>
              {user.role === "admin" && <span className="tag">admin</span>}
            </div>
          )}
          <button type="button" className="sidebar-logout" onClick={onLogout} title="Salir">
            <LogOut size={16} />
            {!collapsed && <span>Salir</span>}
          </button>
        </div>
      </div>
    </aside>
  );
}
