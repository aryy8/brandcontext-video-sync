# Production image: one Node process serves the UI, /media and the /ws hub.
FROM node:22-alpine AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci

FROM deps AS build
COPY tsconfig.json vite.config.ts ./
COPY web ./web
COPY shared ./shared
COPY server ./server
RUN npm run build

FROM node:22-alpine
WORKDIR /app
ENV NODE_ENV=production
ENV PORT=8080
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm install --omit=dev tsx
COPY --from=build /app/dist ./dist
COPY server ./server
COPY shared ./shared
COPY media ./media
COPY tsconfig.json ./
EXPOSE 8080
CMD ["npx", "tsx", "server/src/index.ts"]
