package com.seapp.service;

import static org.assertj.core.api.Assertions.assertThat;

import java.util.UUID;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

import com.seapp.dto.paper.PaperDto;
import com.seapp.entity.Paper;

import tools.jackson.databind.ObjectMapper;

class PaperMapperTest {

    private PaperMapper mapper;

    @BeforeEach
    void setUp() {
        mapper = new PaperMapper(new ObjectMapper());
    }

    private Paper givenPaper() {
        return Paper.builder()
                .id(UUID.randomUUID())
                .title("Bài báo")
                .doi("10.1000/abc")
                .abstractText("Tóm tắt")
                .publicationYear(2024)
                .publicationVenue("ICML")
                .sourceUrl("https://example.org")
                .sourceProvider("openalex")
                .externalId("W1")
                .authors("[\"A\",\"B\"]")
                .build();
    }

    @Test
    @DisplayName("citationCount lấy từ cột chuẩn hoá khi có")
    void toDto_usesNormalizedCitationCount() {
        Paper paper = givenPaper();
        paper.setCitationCount(42);

        PaperDto dto = mapper.toDto(paper);

        assertThat(dto.citationCount()).isEqualTo(42);
        assertThat(dto.evidenceLevel()).isEqualTo("abstract_only");
        assertThat(dto.authors()).containsExactly("A", "B");
        assertThat(dto.externalId()).isEqualTo("W1");
    }

    @Test
    @DisplayName("citationCount fallback về JSONB metadata khi cột còn null")
    void toDto_fallsBackToMetadataJson() {
        Paper paper = givenPaper();
        paper.setMetadata("{\"cited_by_count\":17}");

        assertThat(mapper.toDto(paper).citationCount()).isEqualTo(17);
    }

    @Test
    @DisplayName("citationCount đọc được cả khoá citationCount của Semantic Scholar")
    void toDto_readsSemanticScholarKey() {
        Paper paper = givenPaper();
        paper.setMetadata("{\"citationCount\":9}");

        assertThat(mapper.toDto(paper).citationCount()).isEqualTo(9);
    }

    @Test
    @DisplayName("metadata hỏng thì citationCount là null, không ném lỗi")
    void toDto_toleratesBrokenMetadata() {
        Paper paper = givenPaper();
        paper.setMetadata("{khong-hop-le");

        assertThat(mapper.toDto(paper).citationCount()).isNull();
    }

    @Test
    @DisplayName("Không có abstract thì evidenceLevel là metadata_only")
    void toDto_marksMetadataOnly() {
        Paper paper = givenPaper();
        paper.setAbstractText(null);

        assertThat(mapper.toDto(paper).evidenceLevel()).isEqualTo("metadata_only");
    }

    @Test
    @DisplayName("readStringListLenient đọc cả mảng JSON lẫn văn bản nhiều dòng (dữ liệu verify cũ)")
    void readStringListLenientAcceptsJsonAndPlainLines() {
        assertThat(mapper.readStringListLenient("[\"a\",\"b\"]")).containsExactly("a", "b");
        assertThat(mapper.readStringListLenient("Bằng chứng còn ít\n\n  Chỉ có abstract ")).containsExactly("Bằng chứng còn ít", "Chỉ có abstract");
        assertThat(mapper.readStringListLenient("[draft] not json")).containsExactly("[draft] not json");
        assertThat(mapper.readStringListLenient(null)).isEmpty();
    }
}
