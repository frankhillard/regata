FROM node:22-bookworm-slim

WORKDIR /app

COPY package.json server.js ./
COPY lib ./lib
COPY public ./public
COPY polars ./polars

RUN mkdir -p data && chown -R node:node /app

USER node

ENV PORT=3000
EXPOSE 3000
VOLUME ["/app/data"]

CMD ["node", "server.js"]
