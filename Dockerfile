FROM node:22-bookworm-slim

RUN apt-get update \
 && apt-get install -y --no-install-recommends ffmpeg fonts-dejavu-core ca-certificates python3 make g++ \
 && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY package*.json ./
RUN npm install --omit=dev --no-audit --no-fund
COPY tsconfig.json ./
COPY src ./src

RUN mkdir -p /app/data /app/media && chown -R node:node /app/data /app/media
ENV NODE_ENV=production
USER node
CMD ["node", "--import", "tsx", "src/bot.ts"]
