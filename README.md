# Panephone

Android emulators in the browser. Self-hosted.

Panephone streams a real Android emulator to Chrome or Edge. One person drives each emulator; everyone else waits in line. Users, APKs, and recordings stay on your machine.

Code: [github.com/crisfix22/panephone](https://github.com/crisfix22/panephone)

Site and docs: [crisfix22.github.io/panephone](https://crisfix22.github.io/panephone/)

Español: [README.es.md](README.es.md)

## Requirements

- Node.js 22.13 or newer
- Android SDK with `platform-tools` and `emulator`
- At least one AVD (Android Studio → Device Manager). On Apple silicon, prefer an arm64 image.
- Chrome or Edge (WebCodecs). Use `localhost` or HTTPS.

```bash
git clone https://github.com/crisfix22/panephone.git
cd panephone
npm install
npm run doctor
npm run dev
```

Open http://localhost:5173. The first visit creates the first admin.

Production (one process serves the UI and the API):

```bash
npm run build
npm start
```

Open http://localhost:4300.

`npm install` downloads `scrcpy-server` v3.3.3 from the official Genymobile release and checks its SHA-256. Run `npm run setup` to fetch it again.

Optional config: copy `.env.example` to `server/.env`.

## What it does

- Discovers local AVDs and boots one when someone picks it
- Streams H.264 through scrcpy and decodes it in the browser with WebCodecs
- Exclusive lease per emulator, with a queue per model
- Idle and maximum session timeouts
- Optional app-data reset when a session ends
- Users in SQLite, httpOnly cookie login
- APK upload, current version, and per-user permissions
- Screen recording to MP4 without re-encoding
- Optional ngrok share (`npm run share`)

## Users

```bash
npm run user -- add you@example.com "Your Name" admin
npm run user -- passwd you@example.com
npm run user -- list
```

Admins can also add people from the Admin page. `USER_EMAIL_DOMAIN` restricts new accounts to one domain. Empty means any valid email.

## APKs

Upload APKs from **Versions**. The first upload becomes the current version and is installed when someone takes an emulator.

- Leave `APP_PACKAGE` empty to accept any package.
- Set `APP_PACKAGE` to pin the lab to one app.
- Debug APKs are accepted. A React Native or Flutter debug build still needs its dev server; use a release build for a standalone install.

## Version

The current app version is `0.1.0`. It is shown on the login screen and in the sidebar. `GET /api/health` returns `{ "ok": true, "version": "0.1.0" }`. Releases are tagged `v0.1.0`, `v0.1.1`, and so on when `develop` is merged into `main`.

## Docs

- [Landing](https://crisfix22.github.io/panephone/)
- [Documentation](https://crisfix22.github.io/panephone/docs/)

## Community

- [Contributing](CONTRIBUTING.md)
- [Code of Conduct](CODE_OF_CONDUCT.md)
- [Security](SECURITY.md)
- [Accessibility](ACCESSIBILITY.md)

## License

MIT. See [LICENSE](LICENSE) and [NOTICE](NOTICE). scrcpy-server is Apache-2.0 and is downloaded, not vendored in git.
