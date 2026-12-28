FROM node:24-trixie-slim
RUN apt-get update \
  && apt-get install -y --no-install-recommends strace \
  && rm -rf /var/lib/apt/lists/*
RUN install -d -o node -g node /work
