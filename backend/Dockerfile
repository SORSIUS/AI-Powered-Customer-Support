FROM python:3.12-slim
ENV PYTHONUNBUFFERED=1 PYTHONDONTWRITEBYTECODE=1
WORKDIR /app
COPY requirements.txt ./
COPY requirements-local-embeddings.txt ./
ARG WITH_LOCAL_EMBEDDINGS=1
RUN pip install --no-cache-dir --upgrade 'pip>=26.2,<27' \
    && pip install --no-cache-dir -r requirements.txt \
    && if [ "$WITH_LOCAL_EMBEDDINGS" = "1" ]; then pip install --no-cache-dir -r requirements-local-embeddings.txt; fi \
    && useradd --system --create-home relay \
    && install -d -o relay -g relay /home/relay/models
COPY alembic.ini ./
COPY migrations ./migrations
COPY app ./app
USER relay
EXPOSE 8000
CMD ["sh", "-c", "uvicorn app.main:app --host 0.0.0.0 --port ${PORT:-8000} --proxy-headers --forwarded-allow-ips=\"*\" --ws-max-size 2048 --no-access-log"]
