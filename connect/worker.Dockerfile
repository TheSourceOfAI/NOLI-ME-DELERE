FROM node:24-bookworm-slim
WORKDIR /srv/source
COPY connect/package*.json ./connect/
RUN npm ci --prefix connect --omit=dev --ignore-scripts
COPY src/engine/scoring.js src/engine/rules.js ./src/engine/
COPY connect/worker.mjs connect/common.mjs connect/attest.mjs ./connect/
COPY package.json .
USER node
EXPOSE 8080
CMD ["node", "connect/worker.mjs"]
