FROM node:24-bookworm-slim AS base
RUN apt-get update \
 && apt-get install -y --no-install-recommends \
      libreoffice-writer-nogui qpdf ghostscript poppler-utils imagemagick img2pdf \
      fonts-liberation fonts-crosextra-carlito fonts-crosextra-caladea fonts-noto-core \
 && rm -rf /var/lib/apt/lists/*
WORKDIR /app

FROM base AS test
COPY package.json package-lock.json tsconfig.json ./
RUN npm ci
COPY src src
COPY test test
USER node
CMD ["sh", "-c", "npm run check && npm test"]

FROM base AS runtime
ENV NODE_ENV=production
COPY package.json ./
COPY src src
COPY public public
RUN mkdir /data && chown node:node /data
USER node
CMD ["node", "src/main.ts"]
