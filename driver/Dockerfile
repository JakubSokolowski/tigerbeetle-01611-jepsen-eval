FROM node:22-bookworm-slim
WORKDIR /app
COPY package.json ./
RUN npm install --omit=dev
COPY jakubsokolowski-savescum-0.1.0.tgz /tmp/savescum-sdk.tgz
RUN mkdir -p /app/node_modules/@jakubsokolowski/savescum \
    && tar -xzf /tmp/savescum-sdk.tgz --strip-components=1 -C /app/node_modules/@jakubsokolowski/savescum \
    && rm -f /tmp/savescum-sdk.tgz
COPY driver.mjs ./
ENTRYPOINT ["node", "/app/driver.mjs"]
