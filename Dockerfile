# ---------- Build stage ----------
FROM node:18-alpine AS builder

WORKDIR /app

# Install build dependencies for native modules (bcrypt, better-sqlite3)
RUN apk add --no-cache python3 make g++ gcc

COPY package.json package-lock.json* ./
RUN npm install --production

# ---------- Runtime stage ----------
FROM node:18-alpine

WORKDIR /app

# Runtime dependency for better-sqlite3
RUN apk add --no-cache libstdc++

# Copy node_modules from builder
COPY --from=builder /app/node_modules ./node_modules

# Copy application code
COPY package.json ./
COPY src/ ./src/
COPY scripts/ ./scripts/
COPY contracts/ ./contracts/
COPY data/ ./data/

# Create data directory if it doesn't exist
RUN mkdir -p /app/data

# Expose port
EXPOSE 3000

# Health check
HEALTHCHECK --interval=30s --timeout=5s --retries=3 \
  CMD wget -qO- http://localhost:3000/metrics || exit 1

# Run seed script then start server 
CMD ["sh", "-c", "node scripts/seed-blocklist.js && node src/server.js"]



#ignore the node_modules directory and any other files that are not needed in the final image