# Stage 1: Build hardened Grand Rapids Observatory Rust binary (pure rustls + bundled SQLite)
FROM rust:1-bookworm AS builder

WORKDIR /build
COPY Cargo.toml Cargo.lock ./
# Pre-build dependencies for fast incremental Docker layer caching
RUN mkdir -p src && echo "fn main() {}" > src/main.rs \
    && cargo build --release \
    && rm -rf src

COPY src ./src
RUN touch src/main.rs \
    && cargo build --release \
    && cargo test --release

# Stage 2: Minimal non-root runtime image (no Node, no Python, no compilers, no curl)
FROM debian:bookworm-slim

# Bump this date to force a fresh OS security upgrade when a Debian fix lands mid-week.
ARG OS_SECURITY_REFRESH=2026-12-31
RUN echo "OS security refresh: ${OS_SECURITY_REFRESH}" \
    && apt-get update \
    && apt-get upgrade -y --no-install-recommends \
    && apt-get install -y --no-install-recommends ca-certificates \
    && rm -rf /var/lib/apt/lists/* \
    && groupadd -g 1000 appuser \
    && useradd -u 1000 -g 1000 -m -s /usr/sbin/nologin appuser

ARG COMMIT=dev
ENV HOST=0.0.0.0 \
    PORT=4190 \
    STATIC_DIR=/app/public \
    DATA_DIR=/data \
    RUST_LOG=gr_observatory=info \
    APP_COMMIT=${COMMIT}

WORKDIR /app

COPY --from=builder /build/target/release/gr-observatory /app/gr-observatory
COPY public /app/public

RUN mkdir -p /data && chown -R 1000:1000 /app /data

USER 1000:1000

EXPOSE 4190
VOLUME ["/data"]

HEALTHCHECK --interval=15s --timeout=5s --start-period=5s --retries=3 \
    CMD ["/app/gr-observatory", "--healthcheck"]

CMD ["/app/gr-observatory"]
