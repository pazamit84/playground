# One image for both process roles. It starts the api by default; the worker runs the same image
# with the command `node dist/worker/main.js`.

FROM node:26-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY tsconfig.json tsconfig.build.json ./
COPY src ./src
RUN npm run build

FROM node:26-alpine AS runtime
ENV NODE_ENV=production
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force
COPY --from=build /app/dist ./dist
# Migrations run as a one-off task with the migrator credentials:
#   npx node-pg-migrate up --migrations-dir migrations
COPY migrations ./migrations
USER node
EXPOSE 8080
CMD ["node", "dist/api/main.js"]
