# zhgc-patch 更新服务器：自己从 GitHub 拉代码、打包签名，给 App 的「检查更新」提供新版。见 server/README.md
FROM debian:bookworm-slim

# 国内服务器：DEBIAN_MIRROR 换 Debian 软件源（比如 http://mirrors.tencent.com），
# APKTOOL_URL 换 apktool 的下载地址（GitHub 下不动的时候）。在 .env 里写，docker compose 会传进来
ARG DEBIAN_MIRROR=
ARG APKTOOL_VERSION=3.0.3
ARG APKTOOL_URL=https://github.com/iBotPeaches/Apktool/releases/download/v${APKTOOL_VERSION}/apktool_${APKTOOL_VERSION}.jar

ENV TZ=Asia/Shanghai LANG=C.UTF-8 PYTHONUNBUFFERED=1 BUILD_TOOLS=/usr/bin

# build.sh 要用：java（apktool、keytool）、zipalign、apksigner、python3、git、shasum（perl 里）
RUN if [ -n "$DEBIAN_MIRROR" ]; then sed -i "s|http://deb.debian.org|$DEBIAN_MIRROR|g" /etc/apt/sources.list.d/debian.sources; fi \
 && apt-get -o Acquire::Retries=5 update \
 && apt-get -o Acquire::Retries=5 install -y --no-install-recommends \
      openjdk-17-jre-headless zipalign apksigner python3 git ca-certificates curl perl tzdata \
 && rm -rf /var/lib/apt/lists/*

RUN curl -fsSL -o /opt/apktool.jar "$APKTOOL_URL" \
 && printf '#!/bin/sh\nexec java -jar /opt/apktool.jar "$@"\n' > /usr/local/bin/apktool \
 && chmod +x /usr/local/bin/apktool \
 && apktool --version

COPY server.py page.html admin.html icon.png zdelta.py /app/
VOLUME /data
EXPOSE 8090
HEALTHCHECK --interval=60s --timeout=5s CMD curl -s -o /dev/null http://127.0.0.1:8090/ || exit 1
CMD ["python3", "/app/server.py"]
