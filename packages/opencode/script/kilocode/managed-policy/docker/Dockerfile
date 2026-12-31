FROM oven/bun:1.4.4-slim

ENV DEBIAN_FRONTEND=noninteractive \
    LANG=C.UTF-8 \
    LC_ALL=C.UTF-8 \
    TERM=xterm-256color

RUN apt-get update && apt-get install -y --no-install-recommends \
    bash \
    ca-certificates \
    dash \
    dbus-x11 \
    fontconfig \
    fonts-dejavu-core \
    fonts-noto-color-emoji \
    fonts-symbola \
    fonts-unifont \
    git \
    imagemagick \
    ksh \
    openbox \
    scrot \
    tmux \
    x11-utils \
    x11-xserver-utils \
    xdotool \
    xterm \
    xvfb \
    xz-utils \
    zsh \
  && fc-cache -f \
  && mkdir -p /tmp/kilo-home \
  && chmod 1777 /tmp/kilo-home \
  && rm -rf /var/lib/apt/lists/*

WORKDIR /opt/kilo
