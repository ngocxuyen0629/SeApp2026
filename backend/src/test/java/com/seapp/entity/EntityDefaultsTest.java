package com.seapp.entity;

import static org.assertj.core.api.Assertions.assertThat;

import java.util.UUID;

import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

import com.seapp.enums.ReadingStatus;
import com.seapp.enums.RelevanceStatus;
import com.seapp.enums.SearchPurpose;
import com.seapp.enums.SearchStatus;
import com.seapp.enums.UserRole;

/**
 * Test cho gia tri mac dinh cua entity (builder + @PrePersist).
 * Giu dung nghiep ky: mot thay doi mac dinh o day se lam anh huong du lieu ghi vao DB.
 */
class EntityDefaultsTest {

    @Test
    @DisplayName("User: role USER, active, chua verify, createdAt gan luc luu")
    void user_defaults() {
        User user = User.builder().email("a@b.c").password("hash").build();

        assertThat(user.getRole()).isEqualTo(UserRole.USER);
        assertThat(user.isActive()).isTrue();
        assertThat(user.isEmailVerified()).isFalse();
        assertThat(user.getCreatedAt()).isNull();

        user.onCreate();
        assertThat(user.getCreatedAt()).isNotNull();
    }

    @Test
    @DisplayName("ProjectPaper: UNREVIEWED + UNREAD, addedAt gan luc luu")
    void projectPaper_defaults() {
        ProjectPaper link = ProjectPaper.builder()
                .project(new ResearchProject())
                .paper(new Paper())
                .build();

        assertThat(link.getRelevanceStatus()).isEqualTo(RelevanceStatus.UNREVIEWED);
        assertThat(link.getReadingStatus()).isEqualTo(ReadingStatus.UNREAD);
        assertThat(link.getRelevanceScore()).isNull();

        link.onCreate();
        assertThat(link.getAddedAt()).isNotNull();
    }

    @Test
    @DisplayName("Paper: createdAt gan luc luu")
    void paper_defaults() {
        Paper paper = Paper.builder().title("T").build();

        assertThat(paper.getCreatedAt()).isNull();

        paper.onCreate();
        assertThat(paper.getCreatedAt()).isNotNull();
    }

    @Test
    @DisplayName("LiteratureSearch: PENDING + INITIAL_DISCOVERY")
    void literatureSearch_defaults() {
        LiteratureSearch search = LiteratureSearch.builder()
                .project(new ResearchProject())
                .queryText("q")
                .build();

        assertThat(search.getStatus()).isEqualTo(SearchStatus.PENDING);
        assertThat(search.getSearchPurpose()).isEqualTo(SearchPurpose.INITIAL_DISCOVERY);
        assertThat(search.getResultCount()).isZero();
    }

    @Test
    @DisplayName("ResearchProject: status ACTIVE")
    void researchProject_defaults() {
        ResearchProject project = ResearchProject.builder()
                .id(UUID.randomUUID())
                .user(new User())
                .title("T")
                .originalIdea("I")
                .build();

        assertThat(project.getStatus().name()).isEqualTo("ACTIVE");
    }
}
