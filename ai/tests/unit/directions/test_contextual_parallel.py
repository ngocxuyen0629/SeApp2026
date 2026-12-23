import asyncio
import pytest
from app.directions import service as svc
from app.directions.schemas import FoundPaper, GapInput, VerifyGapRequest
from app.papers.schemas import PaperMetadata

@pytest.mark.parametrize("html_insufficient", [False, True])
def test_contextual_reads_parallel_then_assesses_once_per_wave(monkeypatch, html_insufficient):
    engine=svc.VerificationEngine(None,None)
    active=0
    peak=0
    calls=[]
    assessments=[]
    async def assess(state):
        assessments.append(state)
        if "full_text_evidence" not in state:
            return {"verdict":"NEEDS_REVIEW","insufficient":True,"synthesis":{},"reasoning":"",
                    "scope_check":None,"needs_more_search":True}
        source="P4"
        insufficient=html_insufficient and len(assessments)==2
        return {"verdict":"NEEDS_REVIEW" if insufficient else "CONTRADICTED","insufficient":insufficient,
                "synthesis":{},"reasoning":"", "scope_check":{"source_id":source}}
    async def resolve(req,paper):
        return paper
    async def html(factory,req,paper,focus,doc,*,progress=None):
        nonlocal active,peak
        active+=1; peak=max(peak,active);calls.append(("html",paper.external_id))
        await asyncio.sleep(.01);active-=1
        if paper.external_id=="W1":
            raise ValueError("invalid source")
        if paper.external_id=="W4":
            return paper.model_copy(update={"stance":"CONTRADICTING","quote":"evidence"}),"evidence"
        return None
    async def pdf(factory,req,paper,focus,*,progress=None):
        calls.append(("pdf",paper.external_id))
        if paper.external_id=="W4":
            return paper.model_copy(update={"stance":"CONTRADICTING","quote":"pdf evidence"}),"pdf evidence"
        return None
    monkeypatch.setattr(engine,"_assess",assess)
    monkeypatch.setattr(svc,"_resolve_html",resolve)
    monkeypatch.setattr(svc,"_check_html",html)
    monkeypatch.setattr(svc,"_check_pdf",pdf)
    req=VerifyGapRequest(gap=GapInput(title="gap",description=""))
    classified={f"W{i}":FoundPaper(provider="test",external_id=f"W{i}",title=f"paper {i}",url=f"https://example.org/{i}",
                                  stance="CONTEXTUAL",claim="original") for i in range(1,6)}
    state={"req":req,"matches":[(key,None,PaperMetadata(source_provider="test",title=key)) for key in classified],
           "classified":classified,"clef_keys":[]}
    out=asyncio.run(engine.synthesize(state))
    assert peak==3 and out["verdict"]=="CONTRADICTED"
    assert len([c for c in calls if c[0]=="html"])==5
    assert len([c for c in calls if c[0]=="pdf"])==(5 if html_insufficient else 0)
    assert len(assessments)==(3 if html_insufficient else 2)
    assert all(p.claim=="original" for p in classified.values())
