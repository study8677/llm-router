FROM node:22-alpine AS build
WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci

COPY tsconfig.json ./
COPY src ./src
COPY test ./test
RUN npm run build

FROM node:22-alpine AS runtime
WORKDIR /app
ENV NODE_ENV=production

COPY package.json package-lock.json ./
COPY --from=build /app/dist ./dist

# Leave the application read-only to the runtime user. Relative configuration
# paths (including the .env.example default) resolve inside the state volume.
RUN mkdir -p /var/lib/llm-router/state && chown node:node /var/lib/llm-router/state
WORKDIR /var/lib/llm-router/state
USER node
EXPOSE 8787
CMD ["node", "/app/dist/src/server.js"]
