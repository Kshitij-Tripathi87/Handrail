FROM python:3.12-slim AS runtime

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1
WORKDIR /app

COPY --from=ghcr.io/astral-sh/uv:0.13.7 /uv /uvx /bin/
COPY pyproject.toml uv.lock README.md ./
COPY handrail ./handrail
COPY config.example.yaml ./config.example.yaml
RUN uv sync --frozen --no-dev --no-install-project \
    && uv sync --frozen --no-dev

RUN groupadd --system handrail && useradd --system --gid handrail --home-dir /app handrail
USER handrail
EXPOSE 8765
ENTRYPOINT ["uv", "run", "--frozen", "handrail"]
CMD ["--config", "/etc/handrail/handrail.yaml", "serve", "--transport", "http"]
