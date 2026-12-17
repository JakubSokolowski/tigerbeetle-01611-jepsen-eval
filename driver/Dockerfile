FROM node:22-bookworm-slim
WORKDIR /app
COPY package.json ./
RUN npm install --omit=dev
COPY sdk ./sdk
COPY driver.mjs ./
ENTRYPOINT ["node", "/app/driver.mjs"]
