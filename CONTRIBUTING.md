# Contributing

Panephone is a self-hosted Android emulator lab. Changes should keep the lab runnable on one machine with the Android SDK.

By participating, you agree to follow the [Code of Conduct](CODE_OF_CONDUCT.md).

## Setup

```bash
npm install
npm run doctor
npm test
npm run typecheck
npm run dev
```

## Pull requests

- Keep the change focused.
- Open the pull request against `develop`.
- Add or update a test when you change behavior that can be checked without an emulator.
- Do not commit `.env`, `server/data/`, APKs, recordings, or `server/vendor/`.
- Docs live in `site/`, `README.md`, and `README.es.md`. Update both languages when behavior or config changes. In Spanish, keep commands, flags, env vars, and developer terms in English.
- After a pull request is merged, its work branch is deleted. `main` and `develop` stay.

## Versioning

Panephone uses semantic versioning. The version lives in the root `package.json`, and `server/package.json` and `web/package.json` must match it. The current version is `0.1.0`. The app shows it on the login screen and in the sidebar, and `/api/health` returns it.

- Patch (`0.1.1`): bug fix
- Minor (`0.2.0`): compatible feature. While the version is `0.x`, a minor release may include a breaking change.
- Major (`1.0.0`): breaking change

A release tag is created only when `develop` is merged into `main` and `package.json` has a version that does not already have a `v*` tag. The tag matches that version, for example `v0.1.0`. A pull request into `develop` does not create a release.
