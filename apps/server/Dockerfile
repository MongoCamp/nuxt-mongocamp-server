# MongoCamp server (Nitro 3) — build from the root of the repository:
#   docker build -f apps/server/Dockerfile -t mongocamp-nitro-server .
# The env variables are the ones of the Scala image (CONNECTION_*, AUTH_*, SERVER_PORT, ...).

FROM node:24-slim AS build
WORKDIR /workspace
RUN corepack enable
COPY . .
RUN pnpm install --frozen-lockfile --filter mongocamp-nitro-server... \
  && pnpm --filter mongocamp-nitro-server build

# .output holds the whole server (bundled dependencies, no node_modules)
FROM gcr.io/distroless/nodejs24-debian12:nonroot
WORKDIR /opt/mongocamp
COPY --from=build /workspace/apps/server/.output ./
ENV NODE_ENV=production \
  SERVER_INTERFACE=0.0.0.0 \
  SERVER_PORT=8080
EXPOSE 8080
CMD ["server/index.mjs"]
