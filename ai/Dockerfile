FROM python:3.12-slim
WORKDIR /app
COPY requirements.txt constraints.txt ./
ENV TIKTOKEN_CACHE_DIR=/opt/tiktoken
RUN pip install --no-cache-dir -r requirements.txt -c constraints.txt && pip check \
    && python -c 'import tiktoken; tiktoken.get_encoding("o200k_base")'
COPY app ./app
COPY processed_pdf ./processed_pdf
EXPOSE 8000
CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8000", "--workers", "1"]
