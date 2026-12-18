# Hartswake server

This is the server for Hartswake. It handles accounts, rooms, scripts and saved games.

[Playing and writing scripts](scripts/README.md) | [Hosting with HTTPS, LiveKit and TURN](deploy/README.md)

## Local development

You'll need npm and Docker Compose. Run `npm run dev` to start the API and LiveKit. Ctrl+C stops both. Your accounts and rooms will still be there next time.

You can check the API at [127.0.0.1:3100/api/health](http://127.0.0.1:3100/api/health).

Run the client separately. It doesn't matter which you start first. Both use the same Docker network (`hartswake-dev-link`) and either can create it. The client uses `server:3100` for the API and `livekit:7880` for voice signalling. Docker only exposes those ports on localhost.

The first time you run the server it'll create `.env.dev`. Grab `DEV_SETUP_CODE` from there and use it in the client to register your first account. Keep the recovery code somewhere safe offline. The setup code is 12 characters and the recovery code is 16. Both use lowercase letters and numbers. Don't share either.

After editing a bundled script, restart the server and select it again in the lobby. Existing games keep their own copy.

English messages live in [src/locales/en](src/locales/en). To add a language, copy that folder and register it in [src/i18n.ts](src/i18n.ts). Keep keys and `{{placeholders}}` unchanged. The server saves history in the language used when the event happened. Script text stays in the script JSON.

### Local HTTPS and LAN testing

If you're just using `http://localhost:5173` you can skip this. To test on another device, set up HTTPS on the client first. Edit the server's `.env.dev` after the first run and leave the generated secrets alone. Restart with `npm run dev`.

```dotenv
HARTSWAKE_LAN_IP=192.168.1.20
PUBLIC_URL=https://192.168.1.20:5173
LIVEKIT_URL=wss://192.168.1.20:5173
```

Use the server's LAN IP for `HARTSWAKE_LAN_IP`. The other two addresses are the ones your browser uses for the site and voice signalling. Allow UDP 7882 and TCP 7881 for voice. The server doesn't need a copy of the client's certificate or key.

### Without Docker

Use the Node.js version in [`.nvmrc`](.nvmrc). Run `npm ci`, set `SETUP_CODE` to a private random string of 12 lowercase letters and digits, then run `npm run dev:server`. The server listens on `0.0.0.0` by default. If you only want it on localhost, run `HOST=127.0.0.1 npm run dev:server`.

`PUBLIC_URL` must match the browser origin. Only enable `TRUST_PROXY=1` behind a single trusted proxy that replaces forwarding headers. Voice requires `LIVEKIT_URL`, `LIVEKIT_API_KEY` and `LIVEKIT_API_SECRET`. See [server configuration](src/index.ts) for defaults.

### Checks

ESLint flags unexplained numbers and hardcoded messages in application code and scripts. Name limits and timings, and put messages in [the locale files](src/locales/en). Run `npm run lint -- --fix` to add missing braces, then `npm run format`. Prettier aims for 120 columns. EditorConfig and Git keep line endings on LF.

Before committing, run `npm run lint`, `npm run format:check`, `npm run build` and `npm test`.

You only need a copy of the client if you want to compare the shared files. Set `CLIENT_CHECKOUT` to its full path and run `npm test -- tests/shared.test.ts`.

## What the server stores

The server uses SQLite. Set `DB_PATH` to change where it saves the database. Run one server per database as the server keeps track of who's connected in memory. Game data is stored in plain text so keep the database, backups and keys private. Closing a room deletes the saved game but keeps the result.

Your browser encrypts chat and voice. The server keeps track of who's in each room and routes messages without saving their contents. Whoever runs the server can see connection metadata and controls the client code and key directory. The protocol hasn't been independently audited.

### Using another database

Implement [Store](src/storage/store.ts) and pass it to `createServer` in [src/index.ts](src/index.ts). Only [SQLite](src/storage/sqlite) ships with the server. Each database handles its own migrations.

Use a transaction when claiming an invite and creating the account, or replacing someone's password and sessions. Save the room and its result together. Only accept a save if the revision goes up by one.

## Licences

[Code](LICENSE) is AGPL-3.0-only. [Original rules and scripts](LICENSE-CONTENT) are CC BY-SA 4.0. Imported content keeps its own terms. The container serves source at `/api/source`.
