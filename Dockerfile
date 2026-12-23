# syntax=docker/dockerfile:1

# 1) Build del frontend (Vite)
FROM node:24-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY index.html vite.config.js ./
COPY src ./src
COPY public ./public
RUN npm run build

# 2) Dependencias de producción (solo express, cors, unpdf)
FROM node:24-alpine AS prod-deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --omit=optional && npm cache clean --force

# 3) Runtime
FROM node:24-alpine AS runtime
WORKDIR /app
ENV NODE_ENV=production \
    PORT=3001 \
    TITLES_FILE=/data/titles.json

COPY --from=prod-deps /app/node_modules ./node_modules
COPY package.json start.js ./
COPY lib ./lib
COPY api ./api
COPY titles.json ./titles.json
COPY --from=build /app/dist ./dist

RUN mkdir -p /data && cp titles.json /data/titles.json && chown -R node:node /app /data
USER node

EXPOSE 3001
VOLUME ["/data"]

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT || 3001) + '/api/health').then(r => { if (!r.ok) process.exit(1); }).catch(() => process.exit(1))"

CMD ["node", "start.js"]
