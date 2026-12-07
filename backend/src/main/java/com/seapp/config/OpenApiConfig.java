package com.seapp.config;

import io.swagger.v3.oas.models.Components;
import io.swagger.v3.oas.models.OpenAPI;
import io.swagger.v3.oas.models.info.Info;
import io.swagger.v3.oas.models.security.SecurityRequirement;
import io.swagger.v3.oas.models.security.SecurityScheme;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;

/**
 * OpenAPI / Swagger UI metadata.
 *
 * Adds a global HTTP bearer (JWT) security scheme so the Swagger UI "Authorize"
 * button can attach the token issued by POST /api/auth/login to every request.
 */
@Configuration
public class OpenApiConfig {

    private static final String BEARER_SCHEME = "bearerAuth";

    @Bean
    public OpenAPI seappOpenAPI() {
        return new OpenAPI()
                .info(new Info()
                        .title("Scholia API")
                        .version("0.1.0")
                        .description("Scholia - Research Discovery Platform. "
                                + "Login at POST /api/auth/login, then click Authorize and paste the token."))
                .components(new Components().addSecuritySchemes(BEARER_SCHEME,
                        new SecurityScheme()
                                .type(SecurityScheme.Type.HTTP)
                                .scheme("bearer")
                                .bearerFormat("JWT")))
                .addSecurityItem(new SecurityRequirement().addList(BEARER_SCHEME));
    }
}
