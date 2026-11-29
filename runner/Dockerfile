FROM node:24-bookworm-slim
RUN apt-get update \
    && apt-get install --yes --no-install-recommends git python3 ripgrep \
    && rm -rf /var/lib/apt/lists/*
COPY runner/worker.mjs /runner/worker.mjs
USER node
ENTRYPOINT ["node", "/runner/worker.mjs"]
