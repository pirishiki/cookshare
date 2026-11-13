# restore.sh・backup.sh のテストを手元（Windows）で動かすための画像。
# Amazon Linux 2023 は本番（EC2）と同じ作り。bash・coreutils は入っている前提で、足りないものだけ足す。
#   sqlite       … sqlite3 コマンド
#   util-linux   … flock
#   findutils    … find
#   shadow-utils … id などのユーザー関連
# 使い方：bash scripts/test/docker-run.sh
FROM amazonlinux:2023
RUN dnf install -y sqlite util-linux findutils shadow-utils \
    && dnf clean all
WORKDIR /work
