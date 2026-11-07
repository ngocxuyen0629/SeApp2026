package com.seapp.dto.evidence;

import java.util.UUID;
import com.seapp.enums.EvidenceOrigin;
import com.seapp.enums.EvidenceType;
import com.seapp.enums.EvidenceVerificationStatus;

public record EvidenceFilterCriteria(
        UUID paperId,
        EvidenceType evidenceType,
        EvidenceOrigin originType,
        EvidenceVerificationStatus verificationStatus,
        String search
) {}
