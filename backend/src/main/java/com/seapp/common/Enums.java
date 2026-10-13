package com.seapp.common;

/** Shared domain enums. Names mirror the vocabulary used in the product spec. */
public final class Enums {
    private Enums() {}

    /** Research Journey stages (spec 3.2). */
    public enum Stage { DEFINE_IDEA, CLARIFY_PROBLEM, EXPLORE_LITERATURE, UNDERSTAND_PAPERS, EXPLORE_GAPS, VALIDATE_GAPS, SELECT_DIRECTION }

    public enum StageStatus { NOT_STARTED, IN_PROGRESS, NEEDS_REVIEW, COMPLETED }

    /** Per-field state in a Problem Profile (spec 4.2). */
    public enum FieldStatus { MISSING, INFERRED, TENTATIVE, CONFIRMED }

    public enum ClarificationStatus { IN_PROGRESS, READY_TO_SEARCH, CONFIRMED }

    public enum RelevanceStatus { CANDIDATE, SELECTED, EXCLUDED }

    public enum ReadingStatus { UNREAD, NEEDS_REREAD, READ }

    /** How much of the paper the analysis was actually based on. */
    public enum ContentScope { METADATA_ONLY, ABSTRACT, FULL_TEXT }

    public enum ExtractionStatus { COMPLETE, PARTIAL, FAILED }

    public enum GapType { POPULATION, CONTEXT, METHODOLOGICAL, EVALUATION_OUTCOME, DATASET, REPLICATION, EXTENSION }

    /** EXPLICIT_LIMITATION = stated by authors; POTENTIAL = inferred by the system (spec 3.6). */
    public enum GapOrigin { EXPLICIT_LIMITATION, POTENTIAL }

    public enum GapStatus { CANDIDATE, NEEDS_VERIFICATION, EVIDENCE_SUPPORTED, NOT_SUPPORTED }

    public enum RelationshipType { SUPPORTING, CONTRADICTING, CONTEXTUAL }

    public enum SelectionStatus { PROPOSED, SELECTED, REJECTED }

    public enum RunStatus { RUNNING, WAITING_FOR_USER, COMPLETED, STOPPED_LIMIT, FAILED, CANCELLED }
}
