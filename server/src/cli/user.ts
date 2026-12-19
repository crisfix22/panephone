/**
 * Administración de usuarios desde la terminal.
 *
 *   npm run user -- add <email> "<Nombre>" [admin|user]   (pide la contraseña)
 *   npm run user -- passwd <email>
 *   npm run user -- list
 *   npm run user -- remove <email>
 *   npm run user -- grant <email> <permiso>     (versions.switch, versions.manage)
 *   npm run user -- revoke <email> <permiso>
 *   npm run user -- seed-dev        (solo desarrollo: crea admin@lab.test y user@lab.test)
 */
import { randomBytes } from "node:crypto";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { config } from "../config.js";
import { MIN_PASSWORD_LENGTH, PERMISSIONS, UserStore, isPermission, type Role } from "../auth/users.js";

function askHidden(question: string): Promise<string> {
  return new Promise((resolve) => {
    const rl = createInterface({ input: process.stdin, output: process.stdout, terminal: true });
    const output = rl as unknown as { _writeToOutput: (s: string) => void; output: NodeJS.WriteStream };
    let prompted = false;
    output._writeToOutput = (s: string) => {
      if (!prompted) {
        output.output.write(s);
        prompted = true;
      }
    };
    rl.question(question, (answer) => {
      rl.close();
      process.stdout.write("\n");
      resolve(answer);
    });
  });
}

async function askPassword(): Promise<string> {
  const password = await askHidden(`Contraseña (mínimo ${MIN_PASSWORD_LENGTH} caracteres): `);
  const again = await askHidden("Repetila: ");
  if (password !== again) throw new Error("Las contraseñas no coinciden");
  return password;
}

const usage = `Uso:
  npm run user -- add <email> "<Nombre>" [admin|user]
  npm run user -- passwd <email>
  npm run user -- list
  npm run user -- remove <email>
  npm run user -- grant <email> <permiso>
  npm run user -- revoke <email> <permiso>

Permisos: ${Object.entries(PERMISSIONS)
  .map(([k, v]) => `${k} (${v})`)
  .join(", ")}. Los admin los tienen todos.`;

async function main() {
  const [cmd, email, name, roleArg] = process.argv.slice(2);
  const store = new UserStore();

  switch (cmd) {
    case "add": {
      if (!email) throw new Error(usage);
      if (roleArg !== undefined && roleArg !== "admin" && roleArg !== "user") {
        throw new Error(
          `Rol inválido: "${roleArg}" (tiene que ser admin o user). Si el nombre tiene espacios, ponelo entre comillas.`,
        );
      }
      const role: Role = roleArg === "admin" ? "admin" : "user";
      const user = await store.upsert({ email, name: name ?? email, role, password: await askPassword() });
      console.log(`Usuario guardado: ${user.email} (${user.role})`);
      return;
    }
    case "passwd": {
      const existing = email && store.get(email);
      if (!existing) throw new Error(`No existe el usuario ${email}`);
      await store.upsert({ ...existing, password: await askPassword() });
      console.log("Contraseña actualizada");
      return;
    }
    case "seed-dev": {
      // Usuarios de prueba para desarrollo local. Las contraseñas quedan en data/dev-credentials.json
      // (ignorado por git, permisos 600). No usar en un servidor compartido.
      const creds = [
        { email: "admin@lab.test", name: "Admin de prueba", role: "admin" as Role },
        { email: "user@lab.test", name: "Usuario de prueba", role: "user" as Role },
      ].map((u) => ({ ...u, password: randomBytes(12).toString("base64url") }));
      for (const c of creds) await store.upsert(c);
      const file = join(config.dataDir, "dev-credentials.json");
      writeFileSync(file, JSON.stringify(creds, null, 2), { mode: 0o600 });
      console.log(`Usuarios de prueba creados. Credenciales en ${file}`);
      return;
    }
    case "list":
      console.table(
        store.list().map((u) => ({
          email: u.email,
          name: u.name,
          role: u.role,
          permisos: u.role === "admin" ? "todos" : (u.permissions ?? []).join(", ") || "—",
        })),
      );
      return;
    case "grant":
    case "revoke": {
      const permission = name;
      const user = email && store.get(email);
      if (!user) throw new Error(`No existe el usuario ${email}\n\n${usage}`);
      if (!permission || !isPermission(permission)) throw new Error(`Permiso inválido: "${permission ?? ""}"\n\n${usage}`);
      if (user.role === "admin") console.log("Es admin: ya tiene todos los permisos.");
      const current = user.permissions ?? [];
      const next = cmd === "grant" ? [...current, permission] : current.filter((p) => p !== permission);
      const saved = store.setPermissions(user.email, next);
      console.log(`${saved.email}: ${(saved.permissions ?? []).join(", ") || "sin permisos extra"}`);
      return;
    }
    case "remove":
      if (!email) throw new Error(usage);
      console.log(store.remove(email) ? "Usuario borrado" : "No existía");
      return;
    default:
      console.log(usage);
  }
}

main().catch((err) => {
  console.error((err as Error).message);
  process.exit(1);
});
