package com.seapp.dto;

import static org.assertj.core.api.Assertions.assertThat;

import java.util.UUID;

import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

import com.seapp.dto.auth.AuthResponse;
import com.seapp.dto.auth.UserDto;
import com.seapp.dto.paper.AnalysisFieldDto;
import com.seapp.dto.paper.EvidenceDto;
import com.seapp.dto.paper.ResearchMatrixDto;
import com.seapp.entity.User;
import com.seapp.enums.EvidenceType;
import com.seapp.enums.UserRole;

class DtoMappingTest {

    @Test
    @DisplayName("UserDto.from: lay id, email, ten hien thi va ten role")
    void userDto_fromEntity() {
        User user = User.builder()
                .id(UUID.randomUUID())
                .email("minh@seapp.dev")
                .password("hash")
                .displayName("Minh")
                .role(UserRole.ADMIN)
                .build();

        UserDto dto = UserDto.from(user);

        assertThat(dto.id()).isEqualTo(user.getId());
        assertThat(dto.email()).isEqualTo("minh@seapp.dev");
        assertThat(dto.displayName()).isEqualTo("Minh");
        assertThat(dto.role()).isEqualTo("ADMIN");
    }

    @Test
    @DisplayName("AuthResponse.of: gan tokenType la Bearer")
    void authResponse_setsBearerTokenType() {
        UserDto user = new UserDto(UUID.randomUUID(), "minh@seapp.dev", "Minh", "USER");

        AuthResponse response = AuthResponse.of("token-abc", user);

        assertThat(response.accessToken()).isEqualTo("token-abc");
        assertThat(response.tokenType()).isEqualTo("Bearer");
        assertThat(response.user()).isEqualTo(user);
    }

    @Test
    @DisplayName("AnalysisFieldDto: giu gia tri, co bao cao hay khong va danh sach bang chung")
    void analysisFieldDto_keepsState() {
        AnalysisFieldDto field = new AnalysisFieldDto("Giá trị", true, java.util.List.of());

        assertThat(field.value()).isEqualTo("Giá trị");
        assertThat(field.reported()).isTrue();
        assertThat(field.evidence()).isEmpty();
    }

    @Test
    @DisplayName("EvidenceDto: tra thong tin bang chung va vi tri trich dan")
    void evidenceDto_keepsSource() {
        EvidenceDto evidence = new EvidenceDto(UUID.randomUUID(), "methodology", "Trích dẫn", "abstract",
                EvidenceType.METHODOLOGY, com.seapp.enums.EvidenceOrigin.PAPER,
                com.seapp.enums.EvidenceVerificationStatus.UNVERIFIED, new java.math.BigDecimal("0.80"),
                UUID.randomUUID(), "Tiêu đề", "https://example.org", "10.1000/x");

        assertThat(evidence.field()).isEqualTo("methodology");
        assertThat(evidence.text()).isEqualTo("Trích dẫn");
        assertThat(evidence.location()).isEqualTo("abstract");
        assertThat(evidence.type()).isEqualTo(EvidenceType.METHODOLOGY);
        assertThat(evidence.confidence()).isEqualByComparingTo("0.80");
    }

    @Test
    @DisplayName("ResearchMatrixDto: hang matrix luu danh sach truong va cac dong")
    void researchMatrixDto_keepsRows() {
        ResearchMatrixDto matrix = new ResearchMatrixDto(java.util.List.of("methodology"),
                java.util.List.of(new ResearchMatrixDto.Row(null, false, java.util.Map.of())));

        assertThat(matrix.columns()).containsExactly("methodology");
        assertThat(matrix.rows()).hasSize(1);
        assertThat(matrix.rows().get(0).analyzed()).isFalse();
    }
}
