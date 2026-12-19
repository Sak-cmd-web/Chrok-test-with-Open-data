FROM python:3.12-slim-bookworm AS builder

RUN apt-get update && apt-get install -y --no-install-recommends \
    curl build-essential pkg-config libssl-dev \
    && rm -rf /var/lib/apt/lists/*

ENV RUSTUP_HOME=/usr/local/rustup \
    CARGO_HOME=/usr/local/cargo \
    PATH="/usr/local/cargo/bin:${PATH}" \
    CARGO_BUILD_JOBS=2

RUN curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh -s -- -y --profile minimal --default-toolchain stable

RUN pip install --no-cache-dir maturin

WORKDIR /build
COPY rust_core ./rust_core
RUN cd rust_core && maturin build --release -o /wheels

FROM python:3.12-slim-bookworm

WORKDIR /app
COPY requirements.txt ./requirements.txt
COPY --from=builder /wheels/*.whl /wheels/
RUN pip install --no-cache-dir /wheels/*.whl -r requirements.txt && rm -rf /wheels

COPY app ./app
COPY models ./models

EXPOSE 8000
CMD ["sh", "-c", "uvicorn app.main:app --host 0.0.0.0 --port ${PORT:-8000}"]
