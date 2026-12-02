FROM python:3.11-slim
ENV PYTHONUNBUFFERED=1 U2NET_HOME=/opt/models OMP_NUM_THREADS=1 NUMBA_CACHE_DIR=/tmp/numba-cache XDG_CACHE_HOME=/tmp/worker-cache
WORKDIR /app
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt
# Explicit Apache-licensed U-2-Net; never use a package's changing default model.
RUN python -c "from rembg import new_session; new_session('u2net', providers=['CPUExecutionProvider'])"
COPY licenses /app/licenses
COPY main.py test_main.py test_runtime_cache.py ./
RUN useradd --system --uid 1001 worker && chmod -R a+rX /opt/models && rm -rf /tmp/numba-cache /tmp/worker-cache && mkdir -p /tmp/numba-cache /tmp/worker-cache && chown -R worker:worker /tmp/numba-cache /tmp/worker-cache
USER worker
RUN HOME=/nonexistent python -m unittest -v test_main test_runtime_cache
CMD exec uvicorn main:app --host 0.0.0.0 --port ${PORT:-8080} --workers 1
