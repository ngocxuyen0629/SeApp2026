package com.seapp.config;

import static org.assertj.core.api.Assertions.assertThat;

import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

import io.swagger.v3.oas.models.OpenAPI;

class OpenApiConfigTest {

    private final OpenApiConfig config = new OpenApiConfig();

    @Test
    @DisplayName("OpenAPI: co tieu de, bearer scheme va yeu cau bao mat")
    void openApi_containsBearerScheme() {
        OpenAPI api = config.seappOpenAPI();

        assertThat(api.getInfo().getTitle()).isEqualTo("SEApp API");
        assertThat(api.getInfo().getVersion()).isEqualTo("0.1.0");
        assertThat(api.getComponents().getSecuritySchemes()).containsKey("bearerAuth");

        var scheme = api.getComponents().getSecuritySchemes().get("bearerAuth");
        assertThat(scheme.getType().name()).isEqualTo("HTTP");
        assertThat(scheme.getScheme()).isEqualTo("bearer");
        assertThat(scheme.getBearerFormat()).isEqualTo("JWT");

        assertThat(api.getSecurity()).anySatisfy(requirement ->
                assertThat(requirement.containsKey("bearerAuth")).isTrue());
    }
}
