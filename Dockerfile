FROM node:24-bookworm-slim AS build
WORKDIR /build
COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts --no-audit --no-fund
COPY assets/ assets/
COPY public/ public/
COPY src/ src/
COPY scripts/build.mjs scripts/build.mjs
COPY index.html vite.config.ts tsconfig.json ./
RUN npm run build && mkdir -p /runtime/node_modules/@duckdb && \
    cp -r "node_modules/@duckdb/node-bindings-linux-$(node -p 'process.arch')" /runtime/node_modules/@duckdb/ && \
    cp -r dist/ui dist/web.cjs dist/child.cjs /runtime/

FROM node:24-bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends openssl ca-certificates && \
    rm -rf /var/lib/apt/lists/* && mkdir -p /data && chown node:node /data
WORKDIR /opt/dbsail
COPY --from=build /runtime/ ./
COPY scripts/docker/start.mjs ./
ENV NODE_ENV=production DBSAIL_HOME=/data/workspace DBSAIL_PORT=7443 DBSAIL_HOST=0.0.0.0
EXPOSE 7443
USER node
HEALTHCHECK --interval=20s --timeout=6s --start-period=10s --retries=3 CMD ["node","start.mjs","health"]
CMD ["node","start.mjs"]
