# syntax=docker/dockerfile:1
# The Wisdom server. The source is only in the build stage: the image has what
# build.ts makes of it. Its one package is Wisdom, for its reader. Its data lives in /data: mount a persistent disk there.
#   npm run image        the image
#   npm run image:maps   its source maps, into maps/, to read an error trace with (trace.ts)
FROM --platform=$BUILDPLATFORM node:24-alpine AS build
WORKDIR /build
COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts --no-audit --no-fund
COPY build.ts ./
COPY src ./src
COPY web ./web
RUN node build.ts /out

FROM --platform=$BUILDPLATFORM node:24-alpine AS packages
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts --no-bin-links --no-audit --no-fund
# What the server needs of it is that its files are modules.
RUN echo '{"private":true,"type":"module"}' > package.json && rm package-lock.json

FROM scratch AS maps
COPY --from=build /out/maps /

FROM node:24-alpine
WORKDIR /app
COPY --from=packages /app ./
COPY --from=build /out/app ./
COPY LICENSE /licenses/wisdom-server-LICENSE
RUN mkdir /data /backups && chown node /data /backups \
 && cp node_modules/@wisdomlayer/wisdom/LICENSE /licenses/wisdom-LICENSE && cp node_modules/@wisdomlayer/wisdom/NOTICE /licenses/wisdom-NOTICE \
 && cp web/fonts/LICENSE /licenses/fonts-LICENSE \
 && printf '#!/bin/sh\nexec node /app/dist/admin.js "$@"\n' > /usr/local/bin/wisdom-admin && chmod 755 /usr/local/bin/wisdom-admin
ENV WISDOM_SERVER_DATA=/data HOST=0.0.0.0 PORT=8787
VOLUME /data
EXPOSE 8787
USER node
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s CMD ["node", "-e", "fetch('http://127.0.0.1:' + process.env.PORT + '/v1/health').then(r => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]
CMD ["node", "dist/main.js"]
