# The SurveyJS AI server as a service (README, "Run in a container"): POST /step for the application's backend,
# GET /healthz for the container runtime. Configured by its environment only.
ARG NODE_VERSION=22

FROM node:${NODE_VERSION}-alpine AS build
WORKDIR /app
# survey-core and survey-creator-core: a version or range on npm (3.4.0) or a tarball of `npm run pack:vendor`
ARG SURVEY_CORE=file:vendor/survey-core.tgz
ARG SURVEY_CREATOR_CORE=file:vendor/survey-creator-core.tgz
COPY package.json tsconfig.json ./
COPY vendor ./vendor
# the libraries and the Anthropic SDK become runtime dependencies; the sibling checkouts and the test tools are left out.
# The image is an application: its peer ranges would win over the specs below.
RUN npm pkg delete peerDependencies peerDependenciesMeta \
 && npm pkg delete devDependencies.survey-core devDependencies.survey-creator-core devDependencies.jsdom devDependencies.vitest \
 && npm pkg set "dependencies.survey-core=${SURVEY_CORE#survey-core@}" "dependencies.survey-creator-core=${SURVEY_CREATOR_CORE#survey-creator-core@}" \
      "dependencies.@anthropic-ai/sdk=$(npm pkg get devDependencies.@anthropic-ai/sdk | tr -d '"')" \
 && npm pkg delete devDependencies.@anthropic-ai/sdk \
 && npm install --no-package-lock --no-audit --no-fund
COPY scripts ./scripts
COPY src ./src
RUN npm run build && npm prune --omit=dev --no-audit --no-fund

FROM node:${NODE_VERSION}-alpine
ENV NODE_ENV=production PORT=8080
WORKDIR /app
COPY --from=build /app/package.json ./
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
USER node
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=3s --start-period=10s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:' + (process.env.PORT || 8080) + '/healthz').then(r => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]
CMD ["node", "dist/server/main.js"]
