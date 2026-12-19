import { useEffect, useState } from "react";
import { api, type AppVersion, type VersionsResponse } from "../api";

/** Versiones disponibles (el servidor devuelve solo la vigente a quien no puede elegir). */
export function useVersions() {
  const [data, setData] = useState<VersionsResponse | null>(null);
  useEffect(() => {
    let alive = true;
    const load = () =>
      api
        .versions()
        .then((d) => alive && setData(d))
        .catch(() => {});
    void load();
    const timer = setInterval(load, 15_000);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, []);
  return data;
}

export const versionLabel = (v: Pick<AppVersion, "name" | "versionName">) =>
  v.name === v.versionName || v.name.includes(v.versionName) ? v.name : `${v.name} (${v.versionName})`;

interface Props {
  data: VersionsResponse;
  value: string | null;
  onChange(id: string): void;
  disabled?: boolean;
}

export function VersionSelect({ data, value, onChange, disabled }: Props) {
  return (
    <select className="select" value={value ?? ""} disabled={disabled} onChange={(e) => onChange(e.target.value)}>
      {data.versions.map((v) => (
        <option key={v.id} value={v.id}>
          {versionLabel(v)}
          {v.id === data.currentId ? " · vigente" : ""}
        </option>
      ))}
    </select>
  );
}
