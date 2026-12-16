FROM node:20-alpine
WORKDIR /app
COPY package.json ./
COPY companion ./companion
USER node
ENTRYPOINT ["node", "companion/stdio.mjs"]






