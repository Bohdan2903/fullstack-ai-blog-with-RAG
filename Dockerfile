# syntax=docker/dockerfile:1

# API image: Express + RAG + LangGraph agent. The React client is built separately (client/Dockerfile).
# Debian slim, not Alpine: onnxruntime-node and sharp (used by @huggingface/transformers) ship
# prebuilt binaries for glibc only.
ARG NODE_VERSION=22

# ---- deps: production dependencies and the embedding model ----
FROM node:${NODE_VERSION}-bookworm-slim AS deps
WORKDIR /app

COPY package.json package-lock.json ./
RUN --mount=type=cache,target=/root/.npm \
    npm ci --omit=dev --no-audit --no-fund

# Bake the local embedding model into the image (about 90 MB with the tokenizer). transformers.js caches it inside
# node_modules/@huggingface/transformers/.cache, which the runtime stage copies. Without this the
# container downloads it from Hugging Face on every fresh start.
ARG EMBEDDING_MODEL=Xenova/all-MiniLM-L6-v2
RUN node -e "import('@huggingface/transformers') \
      .then(({ pipeline }) => pipeline('feature-extraction', process.argv[1])) \
      .then(() => console.log('Embedding model cached'))" "$EMBEDDING_MODEL"

# ---- runtime ----
FROM node:${NODE_VERSION}-bookworm-slim AS runtime
ENV NODE_ENV=production \
    PORT=5050
WORKDIR /app

# The app runs as the unprivileged "node" user from the base image. It owns node_modules, so a
# different AI_EMBEDDING_MODEL can still be downloaded into the cache at run time, and static/,
# where uploads are written (mounted as a volume in docker-compose).
COPY --from=deps --chown=node:node /app/node_modules ./node_modules
COPY --chown=node:node . .
RUN mkdir -p static && chown node:node static

USER node
EXPOSE 5050

# The slim image has no curl: the check uses Node's fetch. start-period covers the MongoDB connect.
# /api/health/live does not query PostgreSQL, so Neon can still suspend when the site is idle.
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT || 5050) + '/api/health/live').then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"

# Node 22.18+ runs TypeScript directly (type stripping): no build step, no dist/.
# Exec form: node is PID 1 and receives SIGTERM, so src/index.ts shuts down gracefully.
CMD ["node", "src/index.ts"]
