FROM caddy:2.11.9-builder-alpine AS build
RUN GOMAXPROCS=3 GOTOOLCHAIN=auto xcaddy build v2.11.9 --with github.com/mholt/caddy-l4@v0.1.3

FROM caddy:2.11.9-alpine
COPY --from=build /usr/bin/caddy /usr/bin/caddy
COPY Caddyfile /etc/caddy/Caddyfile
