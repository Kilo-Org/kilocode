# syntax=docker/dockerfile:1.7
# Reusable headful IntelliJ IDEA lab for the JetBrains managed-policy matrix.
# Pins mirror .kilo/skills/jetbrains-sandbox/script/setup.ts and support native arm64 and x64.
FROM oven/bun:1.4.4 AS bun

FROM debian:trixie-slim

ARG TARGETARCH
ARG IDEA_VERSION=2026.1
ARG IDEA_SHA_ARM64=c235f664c35c20422c3ab28c850b86ea4ab7a05d9df9c027581a3a8c98be401b
ARG IDEA_SHA_X64=f57d3dba9970c774cf377583629aea540418e677ec6365570e76dea9cb2f3f9b
ARG STEROID_SHA=e5d5b3330f8473fa015d8c18756e687d8ed7f72c6af42a8ccb1bc6706af63bd5

ENV DEBIAN_FRONTEND=noninteractive \
    LANG=C.UTF-8 \
    LC_ALL=C.UTF-8 \
    DISPLAY=:99 \
    IDEA_HOME=/opt/idea \
    PATH=/opt/idea/jbr/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin

RUN apt-get update && apt-get install -y --no-install-recommends \
      bash \
      ca-certificates \
      coreutils \
      curl \
      dbus-x11 \
      fonts-dejavu-core \
      fonts-liberation \
      git \
      imagemagick \
      libasound2t64 \
      libcups2t64 \
      libfontconfig1 \
      libfreetype6 \
      libgbm1 \
      libgtk-3-0t64 \
      libnss3 \
      libx11-6 \
      libxi6 \
      libxrender1 \
      libxtst6 \
      novnc \
      openbox \
      passwd \
      procps \
      scrot \
      tar \
      tigervnc-standalone-server \
      unzip \
      util-linux \
      wmctrl \
      x11-utils \
      xdotool \
      xz-utils \
      zip \
      zsh \
    && rm -rf /var/lib/apt/lists/*

COPY --from=bun /usr/local/bin/bun /usr/local/bin/bun
RUN bun --version

# IntelliJ IDEA 2026.1 (single download containing the Runtime and Kotlin compiler).
RUN set -eux; \
    case "$TARGETARCH" in \
      arm64) url="https://download.jetbrains.com/idea/idea-${IDEA_VERSION}-aarch64.tar.gz"; sha="$IDEA_SHA_ARM64" ;; \
      amd64) url="https://download.jetbrains.com/idea/idea-${IDEA_VERSION}.tar.gz"; sha="$IDEA_SHA_X64" ;; \
      *) echo "Unsupported architecture: $TARGETARCH" >&2; exit 1 ;; \
    esac; \
    curl -fL --retry 5 --retry-delay 2 -o /tmp/idea.tar.gz "$url"; \
    echo "$sha  /tmp/idea.tar.gz" | sha256sum -c -; \
    mkdir -p /opt/idea; \
    tar -xzf /tmp/idea.tar.gz --strip-components=1 -C /opt/idea; \
    rm /tmp/idea.tar.gz; \
    echo "$sha" > /opt/idea.sha256; \
    test -f /opt/idea/product-info.json; \
    grep -q '"version": "2026.1"' /opt/idea/product-info.json

# MCP Steroid 0.102.0 (optional inspection/screenshot control channel; lab also drives X11 directly).
RUN set -eux; \
    curl -fL --retry 5 --retry-delay 2 -o /opt/mcp-steroid.zip \
      https://github.com/jonnyzzz/devrig-website/releases/download/v0.102/mcp-steroid-0.102.0-r-c68d8f15d.zip; \
    echo "$STEROID_SHA  /opt/mcp-steroid.zip" | sha256sum -c -; \
    unzip -Z1 /opt/mcp-steroid.zip | awk -F/ '$1 != "mcp-steroid" { exit 1 }'; \
    unzip -q /opt/mcp-steroid.zip -d /opt

RUN useradd --create-home --uid 1000 --shell /bin/bash ideuser \
    && mkdir -p /state /lab /input \
    && chown -R ideuser:ideuser /state /lab /input

COPY entrypoint.sh /lab/entrypoint.sh
COPY consent.ts /lab/consent.ts
COPY vnc.ts /lab/vnc.ts
COPY lab.ts /lab/lab.ts
COPY package.ts /lab/package.ts
COPY HeadfulLab.kt /lab/HeadfulLab.kt
COPY plugin.xml /lab/plugin.xml
RUN chmod +x /lab/entrypoint.sh && chown -R ideuser:ideuser /lab

USER ideuser
ENV HOME=/state/home
WORKDIR /state
ENTRYPOINT ["/lab/entrypoint.sh"]
