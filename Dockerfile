# Runs Social Media Management on an always-on computer or server. See docs/DEPLOYMENT.md.
FROM node:26-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY web ./web
COPY server ./server
COPY tsconfig.json ./
RUN npm run build && npm prune --omit=dev

FROM node:26-slim
# Fonts are needed for the text in graphics.
RUN apt-get update && apt-get install -y --no-install-recommends fontconfig fonts-dejavu-core && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/web/dist ./web/dist
COPY package.json ./
COPY server ./server
ENV NODE_ENV=production SMM_HOST=0.0.0.0 SMM_DATA=/data/app SMM_BACKUPS=/data/backups PORT=4820
RUN mkdir /data && chown node:node /data
VOLUME /data
USER node
EXPOSE 4820
HEALTHCHECK CMD node -e "fetch('http://127.0.0.1:4820/api/health').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"
CMD ["node", "server/main.ts"]
