# Toolchains for apps that have no Dockerfile of their own.
FROM ubuntu:26.04

RUN apt-get update \
  && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
    ca-certificates curl git build-essential pkg-config libssl-dev \
    nodejs npm python3-venv python3-pip python3-dev \
    golang-go cargo rustc default-jdk-headless maven \
  && rm -rf /var/lib/apt/lists/* \
  && npm install -g pnpm yarn serve \
  && mkdir -p /home/app \
  && chown 1000:1000 /home/app

ENV HOME=/home/app
USER 1000
WORKDIR /app
