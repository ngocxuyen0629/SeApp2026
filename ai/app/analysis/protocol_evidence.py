"""Tie explicitly requested Cityscapes protocol dimensions to measurements."""

import re


MAPILLARY = "Mapillary Vistas pretraining"
NO_EXTERNAL_DATA = "no external segmentation data"
_NO_EXTRA = re.compile(r"\bwithout (?:using )?(?:any )?(?:extra|external|additional) (?:segmentation )?(?:datasets|training data)\b", re.I)


def requested_cohorts(question, benchmark):
    if benchmark not in (None, "Cityscapes") or not re.search(r"\bCityscapes\b[^.\n]{0,60}\btest\b", question, re.I):
        return ()
    if re.search(r"\bval(?:idation)?\b", question, re.I):
        return ()
    name = r"Mapillary Vistas pre[- ]?training"
    if re.search(rf"\b(?:no|not|without|exclud\w*)\b[^.!?;]{{0,24}}\b{name}\b", question, re.I):
        return ()
    if not re.search(rf"\bon the shared dimension of {name}\b|\busing {name} as the shared (?:evaluation )?dimension\b", question, re.I):
        return ()
    controls = re.search(r"\b(?:no[- ]extra[- ]segmentation[- ]data|without (?:using )?(?:extra|external) segmentation data(?:sets)?)\b", question, re.I)
    return (MAPILLARY, NO_EXTERNAL_DATA) if controls else (MAPILLARY,)


def mapillary_quote(text, caption, header, cells, score):
    """Require the row's dataset marker or its exact backbone as well as its score."""
    number = rf"(?<![\d.]){re.escape(score)}(?![\d.])"
    fields = dict(zip(header, cells, strict=True))
    source = " ".join(text[:150_000].split())
    if "MV" in [token.strip() for token in fields.get("Extra Data", "").split(",")]:
        if not re.search(r"\bMV refer to [^.!?]{0,160}\bMapillary Vistas\b", caption):
            return None
        pattern = rf"\bUsing Mapillary pre[- ]?training,\s+our[^.!?]{{1,120}}?{number}%\s+mIoU\b"
    elif backbone := fields.get("Backbone"):
        pattern = (rf"\bwe (?:further )?apply our methods with (?:a stronger )?backbone\s+"
                   rf"{re.escape(backbone)}(?:\s*\[\d+\])?\s+pre[- ]?trained on (?:the )?Mapillary"
                   rf"(?: Vistas)?[^.!?]{{0,110}}\.\s+Our method achieves\s+{number}\s+in mIoU\b")
    else:
        return None
    for proof in re.finditer(pattern, source, re.I):
        before = source[max(0, proof.start() - 900):proof.start()]
        context = list(re.finditer(r"\b(Cityscapes|Cityscapes-C|ADE20K|COCO-Stuff|BDD100K)\s+(test|val(?:idation)?|dataset)\b", before, re.I))
        if context and tuple(part.casefold() for part in context[-1].groups()) == ("cityscapes", "test"):
            return proof.group()
    return None


def no_external_data_quote(caption):
    match = _NO_EXTRA.search(caption)
    return match.group() if match else None
