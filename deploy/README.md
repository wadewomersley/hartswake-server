# Hosting Hartswake

You'll need Docker Engine, Docker Compose v2 or newer, OpenSSL, a public IPv4 address you can reach from outside your network and three DNS names you control.

Run these commands from the server repo. You'll need to run the client separately. Each server has its own accounts, rooms, secrets, database and certificates.

## 1. Set up the network

Point the game, voice and TURN names at this server using DNS A records. If you're using a CDN, turn off proxying for all three records. Only add AAAA records if the server is reachable over IPv6. Open these ports on your firewall and forward them to the same ports on the server if you're behind a router.

| Port     | Destination                                      |
| -------- | ------------------------------------------------ |
| TCP 80   | Caddy certificate validation and HTTPS redirects |
| TCP 443  | Caddy HTTPS, secure WebSockets and TURN over TLS |
| TCP 7881 | LiveKit media fallback                           |
| UDP 7882 | LiveKit primary media                            |
| UDP 3478 | LiveKit STUN and TURN                            |

Keep the database, game server, Caddy admin API and LiveKit signalling port private.

If your IP changes, update all three DNS records, change `PUBLIC_IP` and recreate LiveKit. Dynamic DNS can handle the records for you, but it won't get you through carrier-grade NAT. Make sure you've got enough upload bandwidth for everyone playing.

## 2. First run

Replace these examples with your own three hostnames and public address. Use names only, without protocols or paths. This won't overwrite an existing `.env`. Keep a safe copy. Don't share the output of `docker compose config` or `docker inspect` as both can include secrets.

```sh
(
  set -euC
  umask 077
  cat > .env <<END
SITE_HOST=game.example.com
VOICE_HOST=voice.example.com
TURN_HOST=turn.example.com
PUBLIC_IP=192.0.2.7
SETUP_CODE=$(openssl rand -base64 96 | LC_ALL=C tr -dc 'a-z0-9' | head -c 12)
LIVEKIT_API_KEY=hw$(openssl rand -hex 12)
LIVEKIT_API_SECRET=$(openssl rand -hex 32)
END
)
docker compose config --quiet
docker compose up -d --build
docker compose ps
```

Caddy requests and renews trusted certificates for all three names. The first build compiles Caddy with the [Layer 4 plugin](https://github.com/mholt/caddy-l4) so that a single TCP port can serve both web and TURN connections. Keep the certificates volume so Caddy doesn't have to request them again. The browser-facing site and signalling routes require TLS 1.3. Caddy uses Go's default supported groups, which include hybrid key exchange. If you want to see which group your server actually uses, there's a check below.

At this point `/api/*` works but the rest of the site returns 404. That's expected until you set `WEB_UPSTREAM`. Point it at the client on a trusted network so the site and API share the same HTTPS origin.

If the client is on the same Docker host, create the network once with `docker network create hartswake-site`. Set `WEB_NETWORK=hartswake-site` and `WEB_NETWORK_EXTERNAL=true` in both projects' `.env` files. Set `WEB_UPSTREAM=web:8080` in the server's `.env`. Run `docker compose up -d --build` in each checkout in either order. Only the gateway joins the client's network. The database and LiveKit stay private.

Open the site and use `SETUP_CODE` from `.env` to register your first account. Keep the 16-character recovery code somewhere safe offline. Invite everyone else individually.

Only the public game server should issue LiveKit credentials. Players have to trust whoever runs the server with the game state. LiveKit and the reverse proxy process network addresses and connection metadata. Tell players who runs the site and use builds you trust and have reviewed. Keep private data and local settings out of the source you publish.

The server image serves its source at `/api/source` and the web image serves its own at `/source/`. Include any additional source files your changes require in the build and source archive.

## 3. Check the installation

- Open the site from another network. Check the browser trusts the certificate and `/api/health` responds. Create a room and join it from a second browser.
- Try public and private voice, first on normal broadband and then from a network restricting UDP. Verify a TURN relay in the browser's WebRTC diagnostics on the restricted connection. Check the game still reconnects after a refresh.
- If the browser doesn't trust the certificate, check all DNS names, inbound validation ports and Caddy's persistent storage. If players join but voice fails, check `PUBLIC_IP`, NAT loopback, media ports and the TURN hostname. Verify that the host can reach its own advertised media address.
- To check hybrid key agreement with an OpenSSL client supporting ML-KEM, run `openssl s_client -connect game.example.com:443 -servername game.example.com -verify_return_error -tls1_3 -groups X25519MLKEM768 -brief </dev/null` with your hostname. Repeat for voice. This verifies that handshake only, independently of media encryption and certificate signing.

## Existing reverse proxy

A TCP proxy can pass the original TLS connection for all three server names to Caddy, plus HTTP validation traffic on port 80. Forward media ports directly. If the proxy changes client addresses, configure source preservation for accurate rate limits.

If your proxy already handles TLS on this machine, put this in `compose.override.yaml` next to `compose.yaml`. Only start the server and LiveKit. Leave the bundled Caddy service stopped.

```yaml
services:
  server:
    ports: ['127.0.0.1:13100:3100']
  livekit:
    ports: ['127.0.0.1:17880:7880', '127.0.0.1:15443:443']
```

```sh
docker compose up -d --build server livekit
```

Use [the supplied Caddyfile](Caddyfile) as the routing and header reference. Provision trusted certificates for the three names. Forward site `/api/*` to 13100 and all other site requests to the separately deployed web service on 18080, preserving paths, origin and WebSocket upgrades. Overwrite any client-provided forwarding headers with the actual client address because the server trusts one proxy hop. Route only the voice `/rtc` and `/rtc/*` endpoints to 17880. Disable logging of query strings, cookies and tokens.

The TURN hostname requires a TCP listener that terminates TLS on 443 and forwards decrypted bytes to 15443. Use SNI routing or a separate public IP. A regular HTTP reverse proxy won't handle TURN. Keep the decrypted endpoint reachable only from the trusted terminator. For DNS validation, configure automated [DNS-01](https://letsencrypt.org/docs/challenge-types/#dns-01-challenge) at that terminator using narrowly scoped DNS credentials.

## Backups and updates

Stop the game server before copying the entire `game` volume, including SQLite sidecar files. Protect backups, `.env` and Caddy's certificate data as secrets. Test the restore somewhere separate.

Before upgrading, check the client and server protocols are compatible, make a note of the commit you're on and take a backup. Run `docker compose up -d --build` again. Keep the volumes when recreating containers. If you need to roll back, go back to that commit and restore the matching database backup.

See [Caddy automatic HTTPS](https://caddyserver.com/docs/automatic-https) and [LiveKit network requirements](https://docs.livekit.io/transport/self-hosting/ports-firewall/).
