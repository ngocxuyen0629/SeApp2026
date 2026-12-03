"""Composition root for the SEApp AI service."""
import asyncio
from contextlib import asynccontextmanager
from fastapi import FastAPI
from .api.analysis import router as analysis_router
from .api.clarification import mount as mount_clarification
from .api.verification import router as verification_router
from .api.papers import router as papers_router
from .api.gaps import router as gaps_router, preserve_validation_contract
from .core.config import settings
from .gaps.runtime import GapRunLimiter, M5BodyLimit
from .papers.benchmark_docling import preload

@asynccontextmanager
async def lifespan(app):
    app.state.m5_limiter = GapRunLimiter(settings.m5_max_concurrent_runs)
    app.state.m4_code_mode_slots = asyncio.Semaphore(10)
    await preload()
    yield

app = FastAPI(title="SEApp AI service", description="Scholarly search, paper analysis, clarification and gap exploration.", lifespan=lifespan)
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
