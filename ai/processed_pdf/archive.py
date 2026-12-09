"""Store the exact bytes used for page citations from downloaded PDFs."""
from hashlib import sha256
from pathlib import Path
from tempfile import NamedTemporaryFile

from app.core.config import settings


def archived_pdf_path(digest: str) -> Path | None:
    return (settings.fulltext_cache_path.parent / "citation-pdfs" / f"{digest}.pdf"
            if settings.fulltext_cache_path is not None else None)


def archive_pdf(data: bytes) -> str | None:
    digest = sha256(data).hexdigest()
    path = archived_pdf_path(digest)
    if path is None:
        return None
    if not path.is_file():
        path.parent.mkdir(parents=True, exist_ok=True)
        temporary = None
        try:
            with NamedTemporaryFile(dir=path.parent, delete=False) as file:
                temporary = Path(file.name)
                file.write(data)
            temporary.replace(path)
        finally:
            if temporary is not None:
                temporary.unlink(missing_ok=True)
    return digest
