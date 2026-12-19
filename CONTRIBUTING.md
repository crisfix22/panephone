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
- Add or update a test when you change behavior that can be checked without an emulator.
- Do not commit `.env`, `server/data/`, APKs, recordings, or `server/vendor/`.
- Docs live in `site/`, `README.md`, and `README.es.md`. Update both languages when behavior or config changes. In Spanish, keep commands, flags, env vars, and developer terms in English.
