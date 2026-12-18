FROM node:26.15.0-bookworm-slim
ENV NODE_ENV=production HOST=0.0.0.0 PORT=3100 DB_PATH=/app/data/hartswake.sqlite
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund \
    && npm cache clean --force \
    && install -d -m 700 -o node -g node /app/data
COPY src ./src
COPY .editorconfig .gitattributes .gitignore .prettierrc.json eslint.config.js ./
COPY scripts ./scripts
COPY deploy ./deploy
COPY tests ./tests
COPY compose.yaml compose.dev.yaml Dockerfile .dockerignore .nvmrc tsconfig.json LICENSE LICENSE-CONTENT README.md ./
RUN tar -czf source.tar.gz src scripts deploy tests compose.yaml compose.dev.yaml package*.json Dockerfile \
    .editorconfig .gitattributes .gitignore .prettierrc.json eslint.config.js \
    .dockerignore .nvmrc tsconfig.json LICENSE LICENSE-CONTENT README.md
USER node
EXPOSE 3100
CMD ["node", "src/index.ts"]
