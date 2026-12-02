FROM node:24-alpine
WORKDIR /app
COPY package.json server.js ./
COPY public ./public
# Starts as root only to fix /data ownership, then drops to PUID:PGID (Unraid default 99:100 = nobody:users).
ENV NODE_ENV=production DATA_DIR=/data PORT=3000 PUID=99 PGID=100
RUN mkdir -p /data
VOLUME /data
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s CMD wget -qO- http://127.0.0.1:3000/api/config >/dev/null || exit 1
CMD ["node","server.js"]
