# syntax=docker/dockerfile:1
# Build from the repository root:
#   docker build -f apps/relay/Dockerfile -t squirmy-relay .

FROM golang:1.24-alpine AS builder

WORKDIR /src

COPY packages/relay-go/go.mod packages/relay-go/go.sum ./packages/relay-go/
COPY apps/relay/go.mod apps/relay/go.sum ./apps/relay/

WORKDIR /src/apps/relay
RUN go mod download

WORKDIR /src
COPY packages/relay-go ./packages/relay-go
COPY apps/relay ./apps/relay

ARG VERSION=dev
WORKDIR /src/apps/relay
RUN CGO_ENABLED=0 go build -trimpath -ldflags="-s -w -X main.version=${VERSION}" -o /out/squirmy-relay ./cmd/squirmy-relay
RUN mkdir -p /data

FROM gcr.io/distroless/static-debian12:nonroot

COPY --from=builder /out/squirmy-relay /usr/local/bin/squirmy-relay
COPY --from=builder --chown=65532:65532 /data /data

ENV RELAY_DATA_DIR=/data
ENV RELAY_LISTEN_ADDR=:8080

EXPOSE 8080

HEALTHCHECK --interval=30s --timeout=5s --start-period=5s --retries=3 \
  CMD ["/usr/local/bin/squirmy-relay", "healthcheck"]

ENTRYPOINT ["/usr/local/bin/squirmy-relay"]
CMD ["serve"]
