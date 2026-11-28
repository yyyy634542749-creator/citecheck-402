FROM node:22-alpine
WORKDIR /app
COPY package*.json ./
RUN npm ci --omit=dev --registry=https://registry.npmmirror.com && mkdir data && chown node:node data
COPY . .
USER node
EXPOSE 7860
CMD ["node", "bin/start.js"]
