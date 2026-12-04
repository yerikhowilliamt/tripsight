# One build of the shared workspace; `--target api` or `--target worker` picks the app.
# Pinned by digest: the tag can be re-pointed, the digest cannot. The index holds linux/amd64 and linux/arm64.
FROM node:24-slim@sha256:f3690d9da7fcdea20facb2f14f08cbd0f6e442164d8b4bae44f11e850597b48f AS base
WORKDIR /app
# Name every workspace api or worker uses twice: its package.json here and its dist/ in runtime. Without
# them `npm ci` still succeeds, so the image builds and then fails at start with a missing module.
COPY package.json package-lock.json ./
COPY apps/api/package.json apps/api/
COPY apps/worker/package.json apps/worker/
COPY packages/db/package.json packages/db/

FROM base AS build
RUN npm ci
COPY . .
RUN npm run build

# Production dependencies only: no compiler, test runner or linter reaches the images.
FROM base AS runtime
# No TripSight code reads it; libraries that do, Express among them, run in their production mode.
# Nest's exception layer, not this variable, keeps stack traces out of responses.
ENV NODE_ENV=production
RUN npm ci --omit=dev && npm cache clean --force
COPY --from=build /app/packages/db/dist packages/db/dist
USER node

FROM runtime AS api
COPY --from=build /app/apps/api/dist apps/api/dist
CMD ["node", "apps/api/dist/main.js"]

# Also runs the migrations as a one-off container: node packages/db/dist/migrate.js
FROM runtime AS worker
COPY --from=build /app/apps/worker/dist apps/worker/dist
CMD ["node", "apps/worker/dist/main.js"]
