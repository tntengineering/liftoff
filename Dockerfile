FROM node:24-bookworm-slim AS builder

WORKDIR /src
COPY package*.json tsconfig*.json ./
COPY src ./src
RUN if [ -f package-lock.json ]; then npm ci; else npm install --no-package-lock; fi && npm run build

FROM node:24-bookworm-slim

ARG INSTALL_AGENT_CLIS=false

RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates git openssh-client bubblewrap \
    && if [ "${INSTALL_AGENT_CLIS}" = "true" ]; then \
         npm install -g @anthropic-ai/claude-code@latest @openai/codex@latest @google/gemini-cli@latest; \
       fi \
    && rm -rf /var/lib/apt/lists/* \
    && useradd -m -u 10001 -s /bin/bash agent

WORKDIR /app
COPY --from=builder /src/package.json /app/package.json
COPY --from=builder /src/dist /app/dist
COPY agent /app/agent
COPY deploy /app/deploy

ENV AGENT_REPO_DIR=/app
ENV NODE_ENV=production
ENV UI_ENABLED=true
ENV PORT=8080

USER agent
EXPOSE 8080

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||8080)+'/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node", "/app/dist/cli.js", "daemon"]
