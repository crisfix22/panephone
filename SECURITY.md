# Security

Panephone is meant to run on a machine you control. The default bind address is `127.0.0.1`.

## Do not expose it casually

- Put HTTPS in front of the lab before sharing it beyond localhost.
- `npm run share` opens an ngrok tunnel to the lab login. Anyone with the link can reach that login.
- Recordings and uploaded APKs stay in `server/data/`. Treat that directory as private.

## Report a vulnerability

Open a private security advisory on the GitHub repository, or email the maintainer listed there. Do not file a public issue for an unfixed vulnerability.

Include the version, how to reproduce it, and the impact you observed.
