FROM node:22-alpine
WORKDIR /app

# The only npm package is the optional AI SDK. If it can't be installed,
# the app still starts and runs fully on its built-in parser.
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund || echo "Optional AI SDK not installed; continuing without it"

COPY server.js ./
COPY public ./public

ENV PORT=3000 DATA_DIR=/app/data
EXPOSE 3000
CMD ["node", "server.js"]
