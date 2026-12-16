# Una sola imagen para todos los servicios: cada uno arranca con su propio comando (ver docker-compose.yml).
FROM node:24-alpine
WORKDIR /app

COPY backend/package.json backend/package-lock.json backend/
RUN cd backend && npm ci --omit=dev

COPY backend backend
COPY frontend frontend
COPY simulator simulator

# Carpeta de logs escribible por el usuario sin privilegios (los contenedores comparten el volumen).
RUN mkdir -p backend/logs && chown node:node backend/logs
USER node
WORKDIR /app/backend
# Las redes de Docker suelen tener IPv6 sin salida: sin esto, las llamadas a OSRM (HTTPS) fallan por tiempo de espera.
ENV NODE_OPTIONS=--no-network-family-autoselection
CMD ["node", "server.js"]
