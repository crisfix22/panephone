# Panephone

Emuladores Android en el browser. Self-hosted.

Panephone transmite un emulador Android real a Chrome o Edge. Cada emulador lo maneja una persona; el resto espera en la queue. Los users, los APKs y los recordings se quedan en tu máquina.

Código: [github.com/crisfix22/panephone](https://github.com/crisfix22/panephone)

Sitio y docs: [crisfix22.github.io/panephone/es](https://crisfix22.github.io/panephone/es/)

English: [README.md](README.md)

## Requisitos

- Node.js 22.13 o más nuevo
- Android SDK con `platform-tools` y `emulator`
- Al menos un AVD (Android Studio → Device Manager). En Apple silicon, conviene una image arm64.
- Chrome o Edge (WebCodecs). Usá `localhost` o HTTPS.

```bash
git clone https://github.com/crisfix22/panephone.git
cd panephone
npm install
npm run doctor
npm run dev
```

Abrí http://localhost:5173. La primera visita crea el primer admin.

Producción (un solo proceso sirve la UI y la API):

```bash
npm run build
npm start
```

Abrí http://localhost:4300.

`npm install` descarga `scrcpy-server` v3.3.3 del release oficial de Genymobile y verifica su SHA-256. `npm run setup` lo vuelve a bajar.

Config opcional: copiá `.env.example` a `server/.env`.

## Qué hace

- Descubre los AVD locales y arranca uno cuando alguien lo elige
- Transmite H.264 con scrcpy y lo decodifica en el browser con WebCodecs
- Un lease exclusivo por emulador, con una queue por modelo
- Timeouts por idle y por duración máxima de la session
- Reset opcional de la data de la app cuando termina una session
- Users en SQLite, login con cookie httpOnly
- Upload de APK, versión actual y permisos por user
- Recording de pantalla a MP4 sin re-encode
- Share opcional con ngrok (`npm run share`)

## Users

```bash
npm run user -- add you@example.com "Your Name" admin
npm run user -- passwd you@example.com
npm run user -- list
```

Los admins también pueden agregar gente desde la página Admin. `USER_EMAIL_DOMAIN` limita las cuentas nuevas a un dominio. Vacío acepta cualquier email válido.

## APKs

Subí APKs desde **Versions**. El primer upload queda como versión actual y se instala cuando alguien toma un emulador.

- Dejá `APP_PACKAGE` vacío para aceptar cualquier package.
- Definí `APP_PACKAGE` para fijar el lab a una app.
- Los APK debug se aceptan. Un build debug de React Native o Flutter sigue necesitando su dev server; para un install standalone usá un build release.

## Versión

La versión actual de la app es `0.1.0`. Se muestra en el login y en el sidebar. `GET /api/health` devuelve `{ "ok": true, "version": "0.1.0" }`. Los releases se taggean `v0.1.0`, `v0.1.1`, y así, cuando `develop` entra a `main`.

## Docs

- [Landing](site/es/index.html)
- [Documentación](site/es/docs/index.html)
- [Landing EN](site/index.html)
- [Docs EN](site/docs/index.html)

## Comunidad

- [Contributing](CONTRIBUTING.md)
- [Code of Conduct](CODE_OF_CONDUCT.md)
- [Security](SECURITY.md)
- [Accessibility](ACCESSIBILITY.md)

## Licencia

MIT. Ver [LICENSE](LICENSE) y [NOTICE](NOTICE). scrcpy-server es Apache-2.0 y se descarga; no está vendored en git.
