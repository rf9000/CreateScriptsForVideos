FROM oven/bun:1

WORKDIR /app

# git for the product repo clone operations, curl/bash for Claude Code install,
# libicu for the .NET AL compiler (alc) mounted at runtime — without it alc aborts
# with a globalization/ICU error inside the container.
RUN apt-get update && apt-get install -y git curl bash libicu-dev && rm -rf /var/lib/apt/lists/*

# Non-root user — Claude Code refuses --dangerously-skip-permissions (used by the
# Agent SDK) when running as root, so the watcher must run as an unprivileged user.
# Align claude to UID/GID 1000 so it matches the host user that owns the bind-mounted
# ~/.claude — otherwise the host (1000) and container clash over that shared dir (EACCES).
# The base oven/bun image already holds 1000 for its `bun` user, so renumber it out first.
# Created before anything lands in /app, and /app is handed over while still empty: a
# `chown -R /app` after the install rewrites every file into a new layer and stores
# node_modules twice.
RUN usermod -u 1100 bun && groupmod -g 1100 bun && \
    useradd -m -s /bin/bash -u 1000 -U claude && \
    chown claude:claude /app && \
    mkdir -p /repos /opt/continia && \
    mkdir -p /tmp && chmod 1777 /tmp

# Install Claude Code CLI as the non-root user (auth via ANTHROPIC_API_KEY from the env).
# Before the dependency install, so a lockfile or source change does not rebuild this layer.
USER claude
RUN curl -fsSL https://claude.ai/install.sh | bash

# Install dependencies as claude, so the files are born with the right owner.
# The SDK's platform packages (claude-agent-sdk-linux-x64, -linux-x64-musl) each
# bundle a full Claude Code binary. Sessions run the CLI installed above
# (CLAUDE_CODE_EXECUTABLE_PATH, see src/services/agent-stage.ts), so those copies
# are removed in the same RUN, together with Bun's download cache, or the layer
# keeps them.
COPY --chown=claude:claude package.json bun.lock ./
RUN bun install --frozen-lockfile \
    && find node_modules -maxdepth 3 -type d -name 'claude-agent-sdk-*' -prune -exec rm -rf {} + \
    && bun pm cache rm \
    && test -d node_modules/@anthropic-ai/claude-agent-sdk

# Chromium for the video recorder (Playwright), with its system libraries. Installed
# outside /root so the non-root claude user can launch it. As root: --with-deps
# installs system packages.
USER root
ENV PLAYWRIGHT_BROWSERS_PATH=/ms-playwright
RUN bunx playwright install --with-deps chromium && chmod -R a+rx /ms-playwright

# Copy application source
COPY --chown=claude:claude . .

# /opt/continia holds the continia-linux binary (see below); /home/claude/.local/bin holds `claude`.
# CLAUDE_CODE_EXECUTABLE_PATH: the Claude Code binary every session runs. The SDK's
# own bundled binaries are removed above, so it is required.
ENV PATH="/opt/continia:/home/claude/.local/bin:$PATH" \
    CLAUDE_CODE_EXECUTABLE_PATH=/home/claude/.local/bin/claude

# --- continia CLI (Linux build) -------------------------------------------------
# The binary is gitignored (.tools/, *.exe) and provisioned out of band. The skills
# invoke it as a bare `continia ...`, so it must resolve on PATH at /opt/continia/continia.
# Pick ONE:
#   A) Mount it at runtime (preferred, see docker-compose.yml volumes):
#        /home/azureuser/tools/continia-linux:/opt/continia/continia:ro
#   B) Bake it into the image — drop the linux build at .tools/continia-linux first, then:
#        COPY .tools/continia-linux /opt/continia/continia
#        RUN chmod +x /opt/continia/continia

# --- AL compiler (alc) ----------------------------------------------------------
# `continia compile` / `continia deploy` need a Linux `alc`. Provisioned by mounting the
# AL Language extension's `bin/` from the host (see DEPLOY.md / docker-compose.yml) and
# setting CONTINIA_ALC_PATH=/opt/al/bin/alc (plus the .NET runtime mount and DOTNET_ROOT
# from 18.1 on). The whole bin/ is mounted so the
# analyzer DLLs in bin/Analyzers/ resolve relative to alc. libicu (above) is its runtime dep.

# Persist generated output, the run ledger (.state/cost-ledger.jsonl, read by the
# dashboard) and Claude CLI state across restarts. No processed-item state: the
# work-item tag is the queue, removed after each attempt.
VOLUME /app/output
VOLUME /app/.state
VOLUME /home/claude/.claude

COPY --chmod=755 entrypoint.sh /entrypoint.sh

# Start as root to fix volume ownership, then the entrypoint drops to the claude user
ENTRYPOINT ["/entrypoint.sh"]
