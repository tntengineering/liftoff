FROM node:24-bookworm-slim AS builder

WORKDIR /src
COPY package.json package-lock.json tsconfig.json tsconfig.build.json ./
RUN npm ci

COPY src ./src
RUN npm run build

FROM node:24-bookworm-slim

ARG INSTALL_AGENT_CLIS=false

RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates git openssh-client \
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

CMD ["node", "/app/dist/cli.js", "daemon"]
