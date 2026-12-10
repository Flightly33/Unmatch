# Game + multiplayer server in one container (the Node server also serves the built client).
#
#   docker build -t unmatch .
#   docker run --rm -p 2567:2567 unmatch        then open http://localhost:2567
#
# Works on any container host (Render, Fly.io, Railway, a VPS...). Put it behind HTTPS
# (the hosts above do that for you) so browsers on https pages can open wss:// sockets.

FROM node:22-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
RUN npm run build && npm run build:server

FROM node:22-alpine
WORKDIR /app
ENV NODE_ENV=production PORT=2567 HOST=0.0.0.0 STATIC_DIR=dist
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force
COPY --from=build /app/dist ./dist
COPY --from=build /app/dist-server ./dist-server
USER node
EXPOSE 2567
HEALTHCHECK --interval=30s --timeout=4s --start-period=10s CMD wget -qO- "http://127.0.0.1:${PORT}/health" || exit 1
CMD ["node", "dist-server/index.mjs"]
