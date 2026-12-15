FROM node:24-bookworm AS web
WORKDIR /src
RUN npm install -g pnpm@11.5.1
COPY admin-frontend/ admin-frontend/
COPY user-frontend/ user-frontend/
COPY script/build-frontends.sh script/
COPY frontend-shared/ frontend-shared/
RUN bash script/build-frontends.sh

FROM golang:1.26.6-bookworm AS build
WORKDIR /src
COPY go.mod go.sum ./
COPY third_party/myweb-sso/ third_party/myweb-sso/
RUN go mod download
COPY . .
COPY --from=web /src/cmd/dashboard/ cmd/dashboard/
RUN sha256sum -c protocol/SHA256SUMS && CGO_ENABLED=1 go build -trimpath -o /dashboard ./cmd/dashboard

FROM debian:bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates tzdata && rm -rf /var/lib/apt/lists/* && mkdir -p /app/data-v2 && chown 10001:10001 /app/data-v2
COPY --from=build /dashboard /usr/local/bin/wushang-dashboard
WORKDIR /app
USER 10001:10001
VOLUME ["/app/data-v2"]
EXPOSE 8008 8443
ENTRYPOINT ["/usr/local/bin/wushang-dashboard"]
