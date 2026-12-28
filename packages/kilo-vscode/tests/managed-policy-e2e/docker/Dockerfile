# syntax=docker/dockerfile:1

FROM oven/bun:1.4.4-slim

ARG TARGETARCH
ARG VSCODE_VERSION=1.151.1
ARG VSCODE_SHA_ARM64=29b3a13fb1e730602330c96406a97a3afb57f95c9ec5d20e9fb59acd4b639404
ARG VSCODE_SHA_X64=c1deb877948ed2fc6245ed022871e965c75111387ca7a379006008d5386e8255

ENV DEBIAN_FRONTEND=noninteractive \
    LANG=C.UTF-8 \
    LC_ALL=C.UTF-8 \
    DISPLAY=:99 \
    HOME=/tmp/kilo-home \
    XDG_CONFIG_HOME=/tmp/kilo-home/config \
    XDG_CACHE_HOME=/tmp/kilo-home/cache \
    XDG_STATE_HOME=/tmp/kilo-home/state \
    XDG_DATA_HOME=/tmp/kilo-home/data

RUN apt-get update \
    && apt-get install -y --no-install-recommends \
      bash \
      ca-certificates \
      curl \
      dbus-x11 \
      fontconfig \
      fonts-dejavu-core \
      fonts-liberation \
      fonts-noto-color-emoji \
      fonts-symbola \
      git \
      libasound2t64 \
      libatk-bridge2.0-0t64 \
      libatk1.0-0t64 \
      libcairo2 \
      libcups2t64 \
      libdbus-1-3 \
      libdrm2 \
      libexpat1 \
      libgbm1 \
      libglib2.0-0t64 \
      libgtk-3-0t64 \
      libnspr4 \
      libnss3 \
      libpango-1.0-0 \
      libpangocairo-1.0-0 \
      libsecret-1-0 \
      libx11-6 \
      libx11-xcb1 \
      libxcb1 \
      libxcomposite1 \
      libxdamage1 \
      libxext6 \
      libxfixes3 \
      libxkbcommon0 \
      libxrandr2 \
      libxrender1 \
      libxshmfence1 \
      libxtst6 \
      openbox \
      procps \
      unzip \
      x11-utils \
      xvfb \
      xz-utils \
    && rm -rf /var/lib/apt/lists/*

RUN set -eux; \
    case "${TARGETARCH}" in \
      arm64) url="https://update.code.visualstudio.com/${VSCODE_VERSION}/linux-arm64/stable"; sha="${VSCODE_SHA_ARM64}" ;; \
      amd64) url="https://update.code.visualstudio.com/${VSCODE_VERSION}/linux-x64/stable"; sha="${VSCODE_SHA_X64}" ;; \
      *) echo "Unsupported architecture ${TARGETARCH}" >&2; exit 1 ;; \
    esac; \
    curl -fL --retry 5 --retry-delay 2 -o /tmp/vscode.tar.gz "${url}"; \
    echo "${sha}  /tmp/vscode.tar.gz" | sha256sum -c -; \
    mkdir -p /opt/vscode; \
    tar -xzf /tmp/vscode.tar.gz --strip-components=1 -C /opt/vscode; \
    rm -f /tmp/vscode.tar.gz; \
    printf '%s\n' "${VSCODE_VERSION}" > /opt/vscode/version; \
    printf '%s' "${sha}" > /opt/vscode/archive.sha256; \
    test -x /opt/vscode/code; \
    test -x /opt/vscode/bin/code

RUN mkdir -p /tmp/kilo-home/config /tmp/kilo-home/cache /tmp/kilo-home/state /tmp/kilo-home/data /tmp/.X11-unix \
    && chmod 1777 /tmp/kilo-home /tmp/kilo-home/config /tmp/kilo-home/cache /tmp/kilo-home/state /tmp/kilo-home/data /tmp/.X11-unix

WORKDIR /artifacts
CMD ["bun", "/artifacts/driver/driver.js"]
