FROM node:22-alpine AS build
WORKDIR /app
COPY package.json ./
COPY packages/shared/package.json packages/shared/package.json
COPY packages/cli/package.json packages/cli/package.json
COPY packages/web/package.json packages/web/package.json
RUN npm install --no-package-lock --ignore-scripts
COPY tsconfig.base.json ./
COPY packages ./packages
RUN npm run build

FROM node:22-alpine
ENV NODE_ENV=production
WORKDIR /app
COPY --from=build /app/packages/cli/dist ./dist
COPY --from=build /app/packages/cli/package.json ./package.json
RUN node -e "const fs=require('fs'); const p=require('./package.json'); delete p.devDependencies; fs.writeFileSync('package.json', JSON.stringify(p));" \
    && npm install --omit=dev --ignore-scripts --no-package-lock
COPY docker-entrypoint.sh ./docker-entrypoint.sh
USER node
EXPOSE 7788
ENTRYPOINT ["sh", "/app/docker-entrypoint.sh"]
CMD ["demo"]
