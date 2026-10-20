package com.seapp.enums;

import static org.assertj.core.api.Assertions.assertThat;

import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

/**
 * Khoa gia tri cua enum dung voi database (PostgreSQL named enum).
 * Neu doi mot gia tri trong code, phai co migration tuong ung.
 */
class EnumValuesTest {

    @Test
    @DisplayName("UserRole")
    void userRole() {
        assertThat(UserRole.values()).containsExactly(UserRole.USER, UserRole.ADMIN);
    }

    @Test
    @DisplayName("ProjectStatus")
    void projectStatus() {
        assertThat(ProjectStatus.values()).containsExactly(ProjectStatus.ACTIVE, ProjectStatus.ARCHIVED,
                ProjectStatus.COMPLETED);
    }

    @Test
    @DisplayName("SearchStatus va SearchPurpose")
    void searchStatus() {
        assertThat(SearchStatus.values()).containsExactly(SearchStatus.PENDING, SearchStatus.RUNNING,
                SearchStatus.COMPLETED, SearchStatus.FAILED);
        assertThat(SearchPurpose.values()).containsExactly(SearchPurpose.INITIAL_DISCOVERY,
                SearchPurpose.GAP_VERIFICATION, SearchPurpose.EVIDENCE_SEARCH, SearchPurpose.SUPPLEMENTARY_SEARCH);
    }

    @Test
    @DisplayName("JourneyStage")
    void journeyStage() {
        assertThat(JourneyStage.values()).containsExactly(JourneyStage.IDEA_CLARIFICATION,
                JourneyStage.LITERATURE_DISCOVERY, JourneyStage.PAPER_ANALYSIS, JourneyStage.GAP_DISCOVERY,
                JourneyStage.GAP_VERIFICATION, JourneyStage.DIRECTION_SELECTION);
    }

    @Test
    @DisplayName("Trang thai bai bao trong du an")
    void paperStatuses() {
        assertThat(RelevanceStatus.values()).containsExactly(RelevanceStatus.UNREVIEWED, RelevanceStatus.SELECTED,
                RelevanceStatus.REJECTED, RelevanceStatus.NEEDS_REVIEW);
        assertThat(ReadingStatus.values()).containsExactly(ReadingStatus.UNREAD, ReadingStatus.READING,
                ReadingStatus.READ, ReadingStatus.NEEDS_REVISIT);
    }

    @Test
    @DisplayName("Trang thai phan tich bai bao")
    void analysisStatuses() {
        assertThat(AnalysisScope.values()).containsExactly(AnalysisScope.METADATA, AnalysisScope.ABSTRACT,
                AnalysisScope.FULL_TEXT, AnalysisScope.UPLOADED_PDF);
        assertThat(ExtractionStatus.values()).containsExactly(ExtractionStatus.PENDING,
                ExtractionStatus.PROCESSING, ExtractionStatus.COMPLETED, ExtractionStatus.FAILED,
                ExtractionStatus.LOW_QUALITY);
        assertThat(ReviewStatus.values()).containsExactly(ReviewStatus.PENDING, ReviewStatus.REVIEWED,
                ReviewStatus.NEEDS_REVISION, ReviewStatus.REJECTED);
    }

    @Test
    @DisplayName("Loai bang chung")
    void evidenceTypes() {
        assertThat(EvidenceType.values()).containsExactly(EvidenceType.AUTHOR_LIMITATION,
                EvidenceType.RESEARCH_FINDING, EvidenceType.METHODOLOGY, EvidenceType.DATASET,
                EvidenceType.FUTURE_WORK, EvidenceType.SUPPORTING_EVIDENCE, EvidenceType.CONTRADICTING_EVIDENCE,
                EvidenceType.CONTEXTUAL_EVIDENCE, EvidenceType.OTHER);
        assertThat(EvidenceOrigin.values()).containsExactly(EvidenceOrigin.PAPER, EvidenceOrigin.AI_INFERENCE,
                EvidenceOrigin.USER);
        assertThat(EvidenceVerificationStatus.values()).containsExactly(EvidenceVerificationStatus.UNVERIFIED,
                EvidenceVerificationStatus.VERIFIED, EvidenceVerificationStatus.REJECTED,
                EvidenceVerificationStatus.NEEDS_REVIEW);
    }

    @Test
    @DisplayName("Loai research gap")
    void gapTypes() {
        assertThat(GapType.values()).containsExactly(GapType.THEORETICAL, GapType.METHODOLOGICAL, GapType.DATASET,
                GapType.CONTEXT, GapType.POPULATION, GapType.EVALUATION, GapType.REPRODUCIBILITY,
                GapType.APPLICATION, GapType.OTHER);
        assertThat(GapOrigin.values()).containsExactly(GapOrigin.EXPLICIT_LIMITATION, GapOrigin.POTENTIAL_GAP,
                GapOrigin.USER_PROPOSED);
        assertThat(GapVerificationStatus.values()).containsExactly(GapVerificationStatus.PROPOSED,
                GapVerificationStatus.UNDER_VERIFICATION, GapVerificationStatus.EVIDENCE_SUPPORTED,
                GapVerificationStatus.UNSUPPORTED, GapVerificationStatus.CONTRADICTED,
                GapVerificationStatus.NEEDS_REVIEW);
    }

    @Test
    @DisplayName("Loai huong nghien cuu")
    void directionTypes() {
        assertThat(DirectionStatus.values()).containsExactly(DirectionStatus.PROPOSED, DirectionStatus.SELECTED,
                DirectionStatus.REJECTED, DirectionStatus.ALTERNATIVE);
    }

    @Test
    @DisplayName("Trang thai agent va tai lieu")
    void agentAndDocumentStatuses() {
        assertThat(AgentRunStatus.values()).containsExactly(AgentRunStatus.PENDING, AgentRunStatus.RUNNING,
                AgentRunStatus.COMPLETED, AgentRunStatus.FAILED, AgentRunStatus.CANCELLED,
                AgentRunStatus.WAITING_FOR_USER);
        assertThat(AgentStepStatus.values()).containsExactly(AgentStepStatus.PENDING, AgentStepStatus.RUNNING,
                AgentStepStatus.COMPLETED, AgentStepStatus.FAILED, AgentStepStatus.SKIPPED);
        assertThat(DocumentProcessingStatus.values()).containsExactly(DocumentProcessingStatus.PENDING,
                DocumentProcessingStatus.PROCESSING, DocumentProcessingStatus.COMPLETED,
                DocumentProcessingStatus.FAILED, DocumentProcessingStatus.LOW_QUALITY);
        assertThat(DocumentSource.values()).containsExactly(DocumentSource.USER_UPLOAD,
                DocumentSource.OPEN_ACCESS_URL, DocumentSource.EXTERNAL_PROVIDER, DocumentSource.OTHER);
        assertThat(ClarificationStatus.values()).containsExactly(ClarificationStatus.DRAFT,
                ClarificationStatus.IN_PROGRESS, ClarificationStatus.CLARIFIED, ClarificationStatus.NEEDS_REVIEW);
        assertThat(JourneyStatus.values()).containsExactly(JourneyStatus.NOT_STARTED, JourneyStatus.IN_PROGRESS,
                JourneyStatus.NEEDS_REVIEW, JourneyStatus.COMPLETED);
        assertThat(QuestionStatus.values()).containsExactly(QuestionStatus.PROPOSED, QuestionStatus.SELECTED,
                QuestionStatus.REJECTED, QuestionStatus.EDITED);
    }

    @Test
    @DisplayName("Do thi va nhan")
    void graphAndTagTypes() {
        assertThat(GraphNodeType.values()).containsExactly(GraphNodeType.RESEARCH_TOPIC,
                GraphNodeType.RESEARCH_PROBLEM, GraphNodeType.PAPER, GraphNodeType.METHOD, GraphNodeType.DATASET,
                GraphNodeType.RESEARCH_GAP, GraphNodeType.RESEARCH_QUESTION, GraphNodeType.RESEARCH_DIRECTION);
        assertThat(GraphOriginType.values()).containsExactly(GraphOriginType.METADATA,
                GraphOriginType.AI_INFERENCE, GraphOriginType.USER);
        assertThat(GraphRelationshipType.values()).containsExactly(
                GraphRelationshipType.INVESTIGATES_PROBLEM, GraphRelationshipType.USES_METHOD,
                GraphRelationshipType.EVALUATES_DATASET, GraphRelationshipType.SUPPORTS_GAP,
                GraphRelationshipType.CONTRADICTS_FINDING, GraphRelationshipType.SUGGESTS_QUESTION,
                GraphRelationshipType.LEADS_TO_DIRECTION, GraphRelationshipType.CITES_PAPER,
                GraphRelationshipType.RELATED_TO);
        assertThat(RelationType.values()).containsExactly(RelationType.SUPPORTING, RelationType.CONTRADICTING,
                RelationType.CONTEXTUAL);
        assertThat(NoteEntityType.values()).containsExactly(NoteEntityType.PAPER, NoteEntityType.GAP,
                NoteEntityType.QUESTION, NoteEntityType.DIRECTION, NoteEntityType.PROFILE, NoteEntityType.GENERAL);
        assertThat(TagType.values()).containsExactly(TagType.TOPIC, TagType.METHOD, TagType.RELEVANCE,
                TagType.CUSTOM);
        assertThat(ExtractionMethod.values()).containsExactly(ExtractionMethod.PDF_TEXT, ExtractionMethod.OCR,
                ExtractionMethod.HTML, ExtractionMethod.API, ExtractionMethod.MANUAL);
    }
}
