FROM node:22-bookworm-slim
WORKDIR /app
COPY package*.json ./
RUN npm ci
COPY . .
ARG ASSET_PREFIX
ENV ASSET_PREFIX=${ASSET_PREFIX}
RUN npm run build
USER node
CMD ["node", "node_modules/next/dist/bin/next", "start", "--hostname", "0.0.0.0"]
