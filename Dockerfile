# syntax=docker/dockerfile:1
# Liminal Homelab application image: the API, the bundled UI and a pinned Trivy.
# The last stage is the app; the stage `demo` is the demo of item 44 (docker-compose.demo.yml).

ARG NODE_IMAGE=node:22-trixie-slim

# ---- build ---------------------------------------------------------------
FROM ${NODE_IMAGE} AS build
WORKDIR /src
COPY package.json package-lock.json ./
COPY server/package.json server/
COPY web/package.json web/
RUN npm ci --no-audit --no-fund
# brand.json holds the visible product name and names the mark and favicon in brand/; both bundles embed it (docs/rebrand.md).
COPY brand.json ./
COPY brand brand
COPY server server
COPY web web
RUN npm run build -w web && npm run build -w server

# ---- production dependencies only -----------------------------------------
FROM ${NODE_IMAGE} AS deps
WORKDIR /app
COPY package.json package-lock.json ./
COPY server/package.json server/
COPY web/package.json web/
RUN npm ci --omit=dev --no-audit --no-fund

# ---- trivy (pinned version, checksum verified) ----------------------------
# Version choice and the reason for it: decisions.md (D-018).
FROM debian:trixie-slim AS trivy
ARG TRIVY_VERSION=0.76.2
ARG TRIVY_SHA256_AMD64=bc0fc726e017b8927a62b2d3531d7a84ee01769daf5c99ed866dced54089fdbf
ARG TRIVY_SHA256_ARM64=ab9d51f86e6a5fb936f605faff6b593ac51bc378fff4d3e8b9d58358b9c367c3
ARG TARGETARCH
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates curl && rm -rf /var/lib/apt/lists/*
RUN set -eu; \
    case "${TARGETARCH:-amd64}" in \
      amd64) asset="Linux-64bit"; sum="${TRIVY_SHA256_AMD64}" ;; \
      arm64) asset="Linux-ARM64"; sum="${TRIVY_SHA256_ARM64}" ;; \
      *) echo "unsupported arch ${TARGETARCH}"; exit 1 ;; \
    esac; \
    curl -fsSL -o /tmp/trivy.tgz "https://github.com/aquasecurity/trivy/releases/download/v${TRIVY_VERSION}/trivy_${TRIVY_VERSION}_${asset}.tar.gz"; \
    echo "${sum}  /tmp/trivy.tgz" | sha256sum -c -; \
    tar -xzf /tmp/trivy.tgz -C /usr/local/bin trivy; \
    /usr/local/bin/trivy --version

# ---- runtime, without Trivy -------------------------------------------------
FROM ${NODE_IMAGE} AS runtime
ENV NODE_ENV=production \
    LIMINAL_WEB_DIR=/app/web \
    LIMINAL_MIGRATIONS_DIR=/app/server/drizzle
# Item 38 (D-199): the app's own scan found high CVEs with fixes in two places it can leave behind.
# Debian's security updates newer than the base image are taken at build time (libzstd1 then), and
# the npm, npx and corepack the Node image bundles are removed: the app never runs them, and their
# own dependencies (pacote, sigstore, ip-address, picomatch, brace-expansion) carried the rest.
RUN apt-get update && apt-get upgrade -y --no-install-recommends \
    && apt-get install -y --no-install-recommends ca-certificates tini \
    && rm -rf /var/lib/apt/lists/* \
    && rm -rf /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/corepack \
       /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack \
    && mkdir -p /data && chown node:node /data
WORKDIR /app
COPY --from=deps /app/node_modules node_modules
COPY --from=deps /app/package.json package.json
COPY server/package.json server/package.json
COPY server/drizzle server/drizzle
COPY deploy/windows deploy/windows
COPY --from=build /src/server/dist server/dist
COPY --from=build /src/web/dist web
EXPOSE 8443
VOLUME ["/data"]
HEALTHCHECK --interval=30s --timeout=5s --start-period=60s --retries=3 \
  CMD node -e "const p=process.env.LIMINAL_TLS_CERT?require('https'):require('http');p.get({host:'127.0.0.1',port:8443,path:'/api/v1/health',rejectUnauthorized:false},r=>process.exit(r.statusCode===200?0:1)).on('error',()=>process.exit(1))"
ENTRYPOINT ["/usr/bin/tini", "--"]
CMD ["node", "server/dist/index.js"]

# ---- the demo (item 44, D-206): a pretend home, no Trivy, never a normal installation -------
# LIMINAL_DEMO is part of this image: it starts nothing but the demo, whatever its database.
FROM runtime AS demo
ENV LIMINAL_DEMO=1
ARG LIMINAL_COMMIT=""
ARG LIMINAL_BUILT_AT=""
ENV LIMINAL_COMMIT=${LIMINAL_COMMIT} \
    LIMINAL_BUILT_AT=${LIMINAL_BUILT_AT}
USER node

# ---- the app (the default target) ------------------------------------------
FROM runtime
ENV LIMINAL_TRIVY_PATH=/usr/local/bin/trivy
COPY --from=trivy /usr/local/bin/trivy /usr/local/bin/trivy
# Item 38: what this image was built from, shown in Settings, This app (deploy/update.sh passes them).
# Last, so a new commit changes only this layer.
ARG LIMINAL_COMMIT=""
ARG LIMINAL_BUILT_AT=""
ENV LIMINAL_COMMIT=${LIMINAL_COMMIT} \
    LIMINAL_BUILT_AT=${LIMINAL_BUILT_AT}
USER node
