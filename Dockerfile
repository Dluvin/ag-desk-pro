FROM node:22-alpine

WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci

COPY . .

# Render may inject DATABASE_URL (Postgres or a path without file:). This app uses SQLite.
ENV DATABASE_URL="file:/data/prod.db"
ARG RENDER_GIT_COMMIT
RUN DATABASE_URL="file:./build.db" npx prisma generate \
  && DATABASE_URL="file:./build.db" npx prisma db push \
  && DATABASE_URL="file:./build.db" NEXT_DEPLOYMENT_ID="${RENDER_GIT_COMMIT:-$(date -u +%Y%m%d%H%M%S)}" npm run build

RUN mkdir -p /data /data/uploads

ENV NODE_ENV=production
EXPOSE 3000

# MidSouth import is best-effort so a missing org / transient failure does not block boot.
CMD ["sh", "-c", "export DATABASE_URL=file:/data/prod.db && npx prisma db push && node scripts/seed-ed-bullard.cjs && node scripts/assign-americus.cjs && node scripts/import-live-oak-pivots.cjs && node scripts/merge-live-oak-customers.cjs && node scripts/import-live-oak-wo.cjs && node scripts/import-rbia-wo-americus.cjs && node scripts/import-fitzgerald-wo.cjs && node scripts/import-unadilla-wo.cjs && node scripts/import-moultrie-wo.cjs && (node scripts/restore-ai-wo-status-20261204.cjs || echo 'AI WO status restore failed') && (node scripts/import-midsouth-staff.cjs || echo 'Midsouth staff import failed or skipped') && (node scripts/import-midsouth-wo.cjs || echo 'Midsouth WO import failed or skipped') && (node scripts/probe-moultrie-reveal.cjs || echo 'moultrie-reveal-probe failed') && (node scripts/probe-moultrie-vehicle-store.cjs || echo 'moultrie-vehicle-store-probe failed') && (node scripts/probe-reveal-vehicle-fields.cjs || echo 'reveal-fields-probe failed') && (node scripts/probe-reveal-opaque-names.cjs || echo 'reveal-opaque-probe failed') && (node scripts/repair-reveal-opaque-names.cjs || echo 'reveal-opaque-repair failed') && npx next start -p ${PORT:-3000}"]
