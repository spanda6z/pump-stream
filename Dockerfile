FROM node:22-bookworm-slim

RUN apt-get update \
 && apt-get install -y --no-install-recommends ffmpeg fonts-dejavu-core ca-certificates python3 make g++ \
 && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY package*.json ./
RUN npm install --omit=dev --no-audit --no-fund
COPY tsconfig.json ./
COPY src ./src

RUN mkdir -p /app/data /app/media && chown -R node:node /app/data /app/media \
 && printf '%s\n' '#!/bin/sh' 'set -eu' 'mkdir -p /app/persist/data /app/persist/media' 'chown -R node:node /app/persist' 'exec su -s /bin/sh node -c "exec node --import tsx src/bot.ts"' > /usr/local/bin/pump-stream-entrypoint \
 && chmod +x /usr/local/bin/pump-stream-entrypoint

ENV NODE_ENV=production
ENV DATA_DIR=/app/persist/data
ENV MEDIA_DIR=/app/persist/media
USER root
CMD ["/usr/local/bin/pump-stream-entrypoint"]
