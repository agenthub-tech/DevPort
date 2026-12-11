FROM node:22-bookworm-slim
ARG CODEX_VERSION=0.153.4
RUN apt-get -o Acquire::Retries=2 -o Acquire::http::Timeout=30 update && apt-get -o Acquire::Retries=2 -o Acquire::http::Timeout=30 install -y --no-install-recommends git ca-certificates python3 python3-venv ripgrep openjdk-17-jdk-headless maven curl unzip && ln -s "$(dirname "$(dirname "$(readlink -f /usr/bin/javac)")")" /opt/java && rm -rf /var/lib/apt/lists/*
RUN npm install --global @openai/codex@${CODEX_VERSION} && npm cache clean --force
RUN apt-get -o Acquire::Retries=2 -o Acquire::http::Timeout=30 update && apt-get -o Acquire::Retries=2 -o Acquire::http::Timeout=30 install -y --no-install-recommends xz-utils && rm -rf /var/lib/apt/lists/*
RUN case "$(dpkg --print-architecture)" in amd64) arch=x64; sha=9501e2f4379c876c11040f56d7d0d954230ae950795e6454d943b3748b063276 ;; arm64) arch=arm64; sha=756df5651b8211eeb2038d15b5d1d320ac970e4bbb7f5e116cc27e55d6ed5440 ;; *) exit 1 ;; esac && curl --http1.1 --fail --silent --show-error --location --retry 2 --retry-all-errors --max-time 600 "https://github.com/jdx/mise/releases/download/v2026.11.15/mise-v2026.11.15-linux-${arch}.tar.xz" -o /tmp/mise.tar.xz && echo "${sha}  /tmp/mise.tar.xz" | sha256sum --check && tar -xJf /tmp/mise.tar.xz -C /tmp && cp /tmp/mise/bin/mise /usr/local/bin/mise && rm -rf /tmp/mise /tmp/mise.tar.xz
COPY runtime/toolchain-exec.mjs /opt/devport/toolchain-exec.mjs
RUN mkdir -p /opt/devport/shims /opt/devport/empty /opt/devport/java/bin && chmod 755 /opt/devport/toolchain-exec.mjs && for command in node npm npx python python3 pip pip3 java javac jar mvn; do ln -s ../toolchain-exec.mjs /opt/devport/shims/$command; done && for command in java javac jar; do ln -s ../../toolchain-exec.mjs /opt/devport/java/bin/$command; done
COPY runtime/git-askpass.sh /usr/local/bin/devport-git-askpass
COPY LICENSE NOTICE THIRD_PARTY_NOTICES.md /usr/share/doc/devport/
RUN chmod 755 /usr/local/bin/devport-git-askpass
ENV HOME=/home/node CODEX_HOME=/home/node/.codex
ENV LANG=C.UTF-8 LC_ALL=C.UTF-8
ENV JAVA_HOME=/opt/java MAVEN_USER_HOME=/workspace/.cache/maven GRADLE_USER_HOME=/workspace/.cache/gradle
ENV MAVEN_OPTS="-Duser.home=/workspace/.cache/java -Dmaven.repo.local=/workspace/.cache/maven/repository"
USER node
WORKDIR /workspace
CMD ["/usr/local/bin/node", "-e", "setInterval(() => {}, 2147483647)"]
