package com.seapp.mapper;

import java.util.Collections;
import java.util.Comparator;
import java.util.List;

import org.springframework.stereotype.Component;

import com.seapp.dto.project.ProjectResponse;
import com.seapp.dto.project.ProjectSummaryResponse;
import com.seapp.dto.project.StageResponse;
import com.seapp.entity.ResearchJourneyStage;
import com.seapp.entity.ResearchProject;

/**
 * Mapper chuyển đổi giữa Entity ResearchProject / ResearchJourneyStage và các DTO Response.
 */
@Component
public class ProjectMapper {

    public StageResponse toStageResponse(ResearchJourneyStage s) {
        if (s == null) {
            return null;
        }
        return new StageResponse(
                s.getId(),
                s.getStage(),
                s.getStatus(),
                s.getCompletionNote(),
                s.getStartedAt(),
                s.getCompletedAt()
        );
    }

    public List<StageResponse> toStageResponses(List<ResearchJourneyStage> stages) {
        if (stages == null) {
            return Collections.emptyList();
        }
        return stages.stream()
                .sorted(Comparator.comparing(ResearchJourneyStage::getStage))
                .map(this::toStageResponse)
                .toList();
    }

    public ProjectResponse toProjectResponse(ResearchProject p, List<ResearchJourneyStage> stages, int paperCount, int gapCount) {
        if (p == null) {
            return null;
        }
        return new ProjectResponse(
                p.getId(),
                p.getTitle(),
                p.getOriginalIdea(),
                p.getDomain(),
                p.getCurrentStage(),
                p.getStatus(),
                paperCount,
                gapCount,
                toStageResponses(stages),
                p.getAutomaticLiteratureProfileId() != null,
                p.getCreatedAt(),
                p.getUpdatedAt()
        );
    }

    public ProjectSummaryResponse toProjectSummaryResponse(ResearchProject p, List<ResearchJourneyStage> stages, int paperCount, int gapCount) {
        if (p == null) {
            return null;
        }
        return new ProjectSummaryResponse(
                p.getId(),
                p.getTitle(),
                p.getOriginalIdea(),
                p.getDomain(),
                p.getCurrentStage(),
                p.getStatus(),
                paperCount,
                gapCount,
                toStageResponses(stages),
                p.getCreatedAt(),
                p.getUpdatedAt()
        );
    }
}
