FROM docker:28.3.3-cli@sha256:0135662b510037ea581d99c2e5929c5e01185139c0b86986a418bd4da0b98a44 AS dockercli
FROM node:24.14.0-bookworm-slim@sha256:d8e448a56fc63242f70026718378bd4b00f8c82e78d20eefb199224a4d8e33d8 AS dependencies
WORKDIR /opt/softbox
LABEL ai.softbox.protocol="1" ai.softbox.runner-metadata="1" ai.softbox.controller="1"
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates=20230311+deb12u1 git=1:2.39.5-0+deb12u3 ripgrep=13.0.0-4+b2 && rm -rf /var/lib/apt/lists/*
RUN npm install --global pnpm@10.17.1
COPY package.json pnpm-lock.yaml ./
# pnpm 10 interprets PNPM_WORKERS as idle CPUs. Reserve all reported CPUs to
# keep one extraction worker even when nested Docker sees the host CPU count.
RUN PNPM_WORKERS="$(node -p 'require("node:os").availableParallelism()')" pnpm install --frozen-lockfile --prod --network-concurrency=1 --child-concurrency=1
RUN test "$(./node_modules/.bin/codex --version)" = "codex-cli $(node -p 'require("./package.json").dependencies["@openai/codex"]')" && ./node_modules/.bin/claude --version && ./node_modules/.bin/opencode --version
COPY opencode-terminal.mjs opencode-plugin.mjs native-harness.mjs native-hook.mjs build.mjs egress.mjs backend.mjs backend-request.mjs contract.ts release.json ./
COPY starter ./starter
COPY starters ./starters
FROM dependencies AS toolchain
USER 1000:1000
CMD ["node", "--version"]
FROM dependencies AS runner
COPY --from=dockercli /usr/local/bin/docker /usr/local/bin/docker
COPY runner.mjs updater.mjs ./
USER 0:0
ENTRYPOINT ["node", "/opt/softbox/runner.mjs"]
