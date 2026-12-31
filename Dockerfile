# Multi-stage build for TeslaMap (native cross-compilation for multi-arch speed)
FROM --platform=$BUILDPLATFORM golang:1.25-alpine3.21 AS builder

ARG TARGETOS=linux
ARG TARGETARCH
ARG TARGETVARIANT

WORKDIR /src

RUN apk add --no-cache git ca-certificates tzdata

COPY go.mod go.sum ./
RUN go mod download

COPY . .

# Build statically linked binary without CGO
RUN GOARM="${TARGETVARIANT#v}" CGO_ENABLED=0 GOOS=$TARGETOS GOARCH=$TARGETARCH \
    go build -trimpath -ldflags="-s -w" -o /app/teslamap ./cmd/teslamap

# Final lightweight production image
FROM alpine:3.25

RUN apk add --no-cache ca-certificates tzdata \
 && adduser -D -H -u 1000 teslamap \
 && mkdir -p /data \
 && chown teslamap:teslamap /data

WORKDIR /app

COPY --from=builder /app/teslamap /app/teslamap

# Storage directory for SQLite database
VOLUME ["/data"]

ENV PORT=8080
ENV DATABASE_PATH=/data/teslamap.db
ENV MQTT_BROKER=tcp://mosquitto:1883
ENV TESLAMATE_CAR_ID=1

EXPOSE 8080

USER teslamap

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD wget -qO- "http://127.0.0.1:${PORT}/login" >/dev/null || exit 1

ENTRYPOINT ["/app/teslamap"]
