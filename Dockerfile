# One image, two roles: `serve` answers requests, `worker` drains the ingest queue.
#
# Python is here because PyMuPDF is the only irreplaceable dependency in the stack, and the
# language boundary doubles as the boundary the PDF parser runs behind.
FROM node:24-bookworm-slim

# build-essential and python3-dev: better-sqlite3 compiles from source, because npm runs an
# implicit `node-gyp rebuild` for any package carrying a binding.gyp whatever prebuilds it
# ships. ca-certificates: model weights and Gutenberg are fetched over TLS.
#
# ForceIPv4 because the deploy host advertises IPv6 and cannot route it. apt tried the AAAA
# record first and sat on a connect timeout per package, which is not an error and never
# fails the build, it just stalls: this same install measured 276s by default against 7s with
# the flag, and one deployment spent 989 seconds inside a single package fetch. Drop the line
# if the host ever gets working IPv6, it costs nothing but it is a lie about the network.
RUN echo 'Acquire::ForceIPv4 "true";' > /etc/apt/apt.conf.d/99force-ipv4 \
 && apt-get update && apt-get install -y --no-install-recommends \
      build-essential python3 python3-venv python3-dev ca-certificates \
 && rm -rf /var/lib/apt/lists/*

ARG ENGINE_DIR=.
ENV GURU_ENGINE_DIR=${ENGINE_DIR}
WORKDIR /app

# Dependencies first so a source edit does not rebuild better-sqlite3 or reinstall PyMuPDF.
COPY ${ENGINE_DIR}/package.json ${ENGINE_DIR}/package-lock.json ./
RUN npm ci --omit=dev

COPY ${ENGINE_DIR}/ingest/requirements.txt /tmp/requirements.txt
RUN python3 -m venv .venv && .venv/bin/pip install --no-cache-dir -r /tmp/requirements.txt

COPY . .

# Bake the embedding model into the image. Left to first use it downloads ~100MB while a
# reader waits, and every replacement container pays it again.
ENV TRANSFORMERS_CACHE=/app/.cache/huggingface HF_HOME=/app/.cache/huggingface
RUN node -e "const {embed}=await import('./'+process.env.GURU_ENGINE_DIR+'/src/embed.ts'); await embed(['warm the model cache']); console.log('embedder cached');"

ENV NODE_ENV=production PORT=8080
EXPOSE 8080

RUN mkdir -p /app/data /app/.cache && chown -R node:node /app/data /app/.cache \
    && install -d -m 0700 -o node -g node /run/guru
USER node
HEALTHCHECK --interval=30s --timeout=10s --start-period=120m \
    CMD node "$GURU_ENGINE_DIR/deploy/healthcheck.mjs"

# `serve` and `worker` are the two roles; the entrypoint builds the starter library once.
ENTRYPOINT ["sh", "-c", "exec \"$GURU_ENGINE_DIR/deploy/entrypoint.sh\" \"$@\"", "guru"]
CMD ["serve"]
