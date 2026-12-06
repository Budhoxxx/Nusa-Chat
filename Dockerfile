# syntax=docker/dockerfile:1
FROM node:22.21.1-slim AS base
WORKDIR /app
ENV NODE_ENV=production

FROM base AS build
RUN apt-get update -qq && apt-get install --no-install-recommends -y build-essential node-gyp pkg-config python-is-python3

COPY . .
RUN npm ci --include=dev
RUN npm run build
RUN npm prune --omit=dev

FROM base AS app
COPY --from=build /app /app
EXPOSE 3001
CMD ["npm", "run", "start"]
