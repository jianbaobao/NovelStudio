# 墨引 · AI 小说工坊 —— 飞牛 fnOS Docker 应用
# 多阶段构建，最终镜像只带二进制与运行库
FROM golang:1.24-bookworm AS build
WORKDIR /src
COPY go.mod go.sum ./
RUN go env -w GOPROXY=https://goproxy.cn,direct && go mod download
COPY . .
RUN CGO_ENABLED=0 go build -trimpath -ldflags "-s -w" -o /out/moyin-fnos ./cmd/fnosapp

FROM debian:bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends \
      ca-certificates tzdata curl \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY --from=build /out/moyin-fnos /app/moyin-fnos
ENV PORT=18080 \
    MOYIN_HOME=/data \
    GATEWAY_PREFIX="" \
    TZ=Asia/Shanghai
VOLUME ["/data"]
EXPOSE 18080
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s \
  CMD curl -fsS "http://127.0.0.1:18080/api/health" || exit 1
ENTRYPOINT ["/app/moyin-fnos"]
