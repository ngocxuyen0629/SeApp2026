"""Composition root for the SEApp AI service."""
from fastapi import FastAPI

from .api.analysis import router as analysis_router
from .api.clarification import mount as mount_clarification
from .api.verification import router as verification_router
from .api.papers import router as papers_router

app = FastAPI(title="SEApp AI service", description="Scholarly search, paper analysis and project clarification.")


@app.get("/health")
def health():
    return {"status": "ok"}


app.include_router(papers_router)
app.include_router(analysis_router)
app.include_router(verification_router)


mount_clarification(app)
