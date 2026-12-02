# ---- Build the React chat app ----------------------------------------------
FROM node:24-bookworm-slim AS web
WORKDIR /app/web
COPY web/package.json web/package-lock.json ./
RUN npm ci
COPY web/ ./
RUN npm run build

# ---- Runtime: API server + built app -----------------------------------------
FROM node:24-bookworm-slim
ENV NODE_ENV=production \
    # Docker uses a real MongoDB container, so skip the in-memory server's binary download.
    MONGOMS_DISABLE_POSTINSTALL=1 \
    PORT=3001
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force
COPY tsconfig.json ./
COPY src/ ./src/
COPY scripts/ ./scripts/
COPY *_rows.csv ./
COPY --from=web /app/web/dist ./web/dist
USER node
EXPOSE 3001
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 \
  CMD node -e "fetch('http://localhost:'+process.env.PORT+'/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "--import", "tsx", "src/server.ts"]
