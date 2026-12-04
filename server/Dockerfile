FROM oven/bun:1

WORKDIR /app

COPY package.json bun.lock ./
RUN bun install --frozen-lockfile

COPY . .
RUN bunx prisma generate

EXPOSE 3000
# Apply any pending migrations, then start. migrate deploy only runs
# migrations that are not applied yet, so restarts are safe.
CMD ["sh", "-c", "bunx prisma migrate deploy && bun run src/index.ts"]
