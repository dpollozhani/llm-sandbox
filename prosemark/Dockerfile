FROM python:3.12-slim

WORKDIR /app

COPY pyproject.toml README.md ./
COPY prosemark ./prosemark

RUN pip install --no-cache-dir ".[api]" \
    https://github.com/explosion/spacy-models/releases/download/en_core_web_sm-3.8.0/en_core_web_sm-3.8.0-py3-none-any.whl

RUN useradd --no-create-home app
USER app

EXPOSE 8000

# One worker, because jobs are kept in memory. No access log, because only the
# length, status and duration of a job may be logged. $PORT is set by Render.
CMD exec uvicorn prosemark.api:app --host 0.0.0.0 --port ${PORT:-8000} --workers 1 --no-access-log
