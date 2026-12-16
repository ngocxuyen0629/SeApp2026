"""Composition root for the Scholia AI service."""
from contextlib import AsyncExitStack, asynccontextmanager
import httpx
from fastapi import FastAPI
from processed_pdf import preload_docling
from .api.analysis import router as analysis_router
from .api.clarification import mount as mount_clarification
from .api.verification import router as verification_router
from .api.papers import router as papers_router
from .api.gaps import router as gaps_router, preserve_validation_contract
from .core.config import settings
from .gaps.runtime import GapRunLimiter, M5BodyLimit

@asynccontextmanager
async def lifespan(app):
    app.state.m5_limiter = GapRunLimiter(settings.m5_max_concurrent_runs)
    async with AsyncExitStack() as clients:
        app.state.paper_analysis_http_client = (
            await clients.enter_async_context(httpx.AsyncClient(http2=True, timeout=settings.llm_timeout_seconds))
            if settings.m4_llm_http2 else None
        )
        await preload_docling(settings.pdf_docling_models_path)
        yield

app = FastAPI(title="Scholia AI service", description="Scholarly search, paper analysis, clarification and gap exploration.", lifespan=lifespan)
app.add_middleware(M5BodyLimit)

@app.get("/health")
def health():
    return {"status": "ok"}

app.include_router(papers_router)
app.include_router(analysis_router)
app.include_router(verification_router)
app.include_router(gaps_router)
mount_clarification(app)
preserve_validation_contract(app)
