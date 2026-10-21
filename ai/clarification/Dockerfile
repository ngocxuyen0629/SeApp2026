FROM ghcr.io/astral-sh/uv:0.13.3-python3.12-trixie-slim
WORKDIR /app
ENV PYTHONUNBUFFERED=1 CLARIFICATION_DATA_DIR=/var/lib/clarification
COPY pyproject.toml uv.lock README.md ./
COPY src ./src
RUN uv sync --frozen --no-dev \
    && useradd --create-home clarification \
    && mkdir -p /var/lib/clarification \
    && chown clarification:clarification /var/lib/clarification
USER clarification
VOLUME ["/var/lib/clarification"]
EXPOSE 8001
CMD ["/app/.venv/bin/python", "-m", "clarification", "--host", "0.0.0.0", "--port", "8001"]
