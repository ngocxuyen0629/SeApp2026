package com.seapp.service;

import java.util.UUID;

import org.springframework.stereotype.Service;

import com.seapp.entity.ResearchProject;
import com.seapp.exception.ResourceNotFoundException;
import com.seapp.repository.ResearchProjectRepository;

import lombok.RequiredArgsConstructor;

@Service
@RequiredArgsConstructor
public class ProjectAccessService {

    private final ResearchProjectRepository projectRepository;

    /** Returns the project only if it belongs to the user; otherwise behaves as if it does not exist. */
    public ResearchProject requireOwned(UUID userId, UUID projectId) {
        return projectRepository.findByIdAndUserId(projectId, userId)
                .orElseThrow(() -> new ResourceNotFoundException("Không tìm thấy dự án: " + projectId));
    }

    /** Project lookup without an owner check, for callers that already verified access in the same flow. */
    public ResearchProject requireOwnedProject(UUID projectId) {
        return projectRepository.findById(projectId)
                .orElseThrow(() -> new ResourceNotFoundException("Không tìm thấy dự án: " + projectId));
    }
}
