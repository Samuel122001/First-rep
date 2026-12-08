FROM node:22-bookworm-slim

# LibreOffice (PowerPoint → PDF previews), poppler (thumbnails, text for search), unzip (file checks)
RUN apt-get update \
 && apt-get install -y --no-install-recommends libreoffice-impress poppler-utils unzip fonts-dejavu fonts-liberation fonts-crosextra-carlito \
 && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY src ./src
COPY public ./public
COPY scripts ./scripts

ENV NODE_ENV=production PORT=3000 HOME=/tmp
USER node
EXPOSE 3000
HEALTHCHECK --interval=60s --timeout=5s CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "src/server.js"]
