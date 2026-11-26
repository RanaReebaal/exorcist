# Hosted mock demo for judges. Mock mode only: no provider keys are used.
#   docker build -t exorcist .
#   docker run --rm -p 8787:8787 exorcist

# ---- build stage -----------------------------------------------------------
FROM node:24-bookworm-slim AS build
WORKDIR /app

# Toolchain for better-sqlite3's native build.
RUN apt-get update \
 && apt-get install -y --no-install-recommends python3 make g++ \
 && rm -rf /var/lib/apt/lists/*

COPY package.json package-lock.json tsconfig.base.json tsconfig.json ./
COPY packages/server/package.json packages/server/
COPY packages/dashboard/package.json packages/dashboard/
COPY packages/mcp/package.json packages/mcp/
COPY packages/demo/package.json packages/demo/
RUN npm ci \
 && npm rebuild better-sqlite3 --build-from-source

COPY packages ./packages
# Root build: dashboard, server, mcp. The demo agents are compiled too, because
# the hosted demo runs them as a child process of the server.
RUN npm run build \
 && npm run build --workspace=packages/demo \
 && npm prune --omit=dev

# ---- runtime stage ---------------------------------------------------------
FROM node:24-bookworm-slim AS runtime
WORKDIR /app

ENV NODE_ENV=production \
    EXORCIST_MODE=mock \
    EXORCIST_HOSTED_DEMO=1 \
    PORT=8787

COPY --from=build /app/package.json ./
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/packages/server/package.json ./packages/server/
COPY --from=build /app/packages/server/dist ./packages/server/dist
COPY --from=build /app/packages/dashboard/dist ./packages/dashboard/dist
COPY --from=build /app/packages/demo/package.json ./packages/demo/
COPY --from=build /app/packages/demo/dist ./packages/demo/dist

# SQLite lives in /app/data (relative to the working directory).
RUN mkdir -p /app/data && chown node:node /app/data
USER node

EXPOSE 8787

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:'+(process.env.PORT||8787)+'/api/agents').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"]

CMD ["node", "packages/server/dist/index.js"]
