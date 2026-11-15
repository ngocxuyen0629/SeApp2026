"""Only known source IDs and DOI identifiers can be sent to scholarly APIs."""
import re


def source_identifier(provider: str, value: str) -> str:
    if provider == "openalex" and re.fullmatch(r"W\d+", value):
        return value
    if provider == "semanticscholar" and re.fullmatch(r"[a-fA-F0-9]{40}", value):
        return value
    doi = value.removeprefix("DOI:")
    if re.fullmatch(r"10\.\d{4,9}/[^\s?#]+", doi) and len(doi) <= 255:
        return f"https://doi.org/{doi}" if provider == "openalex" else f"DOI:{doi}"
    raise ValueError("Unsupported source identifier; use a source ID or DOI")
