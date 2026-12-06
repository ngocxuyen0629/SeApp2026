package com.seapp.controller;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.*;
import static org.mockito.Mockito.*;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.*;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.core.MethodParameter;
import org.springframework.http.MediaType;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.request.MockHttpServletRequestBuilder;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;
import org.springframework.web.context.request.NativeWebRequest;
import org.springframework.web.method.support.HandlerMethodArgumentResolver;
import org.springframework.web.method.support.ModelAndViewContainer;
import com.seapp.entity.User;
import com.seapp.exception.GlobalExceptionHandler;
import com.seapp.security.CustomUserDetails;
import com.seapp.service.GapVerificationService;

class GapVerificationControllerTest {
    private final UUID userId = UUID.randomUUID();
    private final UUID project = UUID.randomUUID();
    private final UUID direction = UUID.randomUUID();
    private GapVerificationService service;
    private MockMvc mvc;

    @BeforeEach void setUp() {
        service = mock(GapVerificationService.class);
        mvc = MockMvcBuilders.standaloneSetup(new GapVerificationController(service))
            .setControllerAdvice(new GlobalExceptionHandler())
            .setCustomArgumentResolvers(new HandlerMethodArgumentResolver() {
                public boolean supportsParameter(MethodParameter p) { return p.getParameterType() == CustomUserDetails.class; }
                public Object resolveArgument(MethodParameter p, ModelAndViewContainer m, NativeWebRequest w,
                        org.springframework.web.bind.support.WebDataBinderFactory f) {
                    return new CustomUserDetails(User.builder().id(userId).build());
                }
            }).build();
    }

    private MockHttpServletRequestBuilder selection() {
        return post("/api/projects/" + project + "/directions/" + direction + "/selection");
    }

    private MockHttpServletRequestBuilder selection(String json) {
        return selection().contentType(MediaType.APPLICATION_JSON).content(json);
    }

    @Test void deselectionReturnsProposed() {
        var controller = new GapVerificationController(service);
        var user = new CustomUserDetails(User.builder().id(userId).build());
        var response = controller.select(user, project, direction,
                new GapVerificationController.SelectDirectionRequest(false));
        assertThat(response.getBody().getData()).containsEntry("selection", "PROPOSED");
        verify(service).selectDirection(userId, project, direction, false);
    }

    @Test void selectedTrueReturnsSelected() throws Exception {
        mvc.perform(selection("{\"selected\":true}"))
            .andExpect(status().isOk()).andExpect(jsonPath("$.data.selection").value("SELECTED"));
        verify(service).selectDirection(userId, project, direction, true);
    }

    @Test void selectedFalseReturnsProposed() throws Exception {
        mvc.perform(selection("{\"selected\":false}"))
            .andExpect(status().isOk()).andExpect(jsonPath("$.data.selection").value("PROPOSED"));
        verify(service).selectDirection(userId, project, direction, false);
    }

    @Test void emptyObjectIsRejected() throws Exception {
        mvc.perform(selection("{}"))
            .andExpect(status().isBadRequest()).andExpect(jsonPath("$.errorCode").value("VALIDATION_FAILED"))
            .andExpect(jsonPath("$.data.selected").exists());
        verifyNoInteractions(service);
    }

    @Test void nullSelectedIsRejected() throws Exception {
        mvc.perform(selection("{\"selected\":null}"))
            .andExpect(status().isBadRequest()).andExpect(jsonPath("$.errorCode").value("VALIDATION_FAILED"));
        verifyNoInteractions(service);
    }

    @Test void missingBodyIsRejected() throws Exception {
        mvc.perform(selection().contentType(MediaType.APPLICATION_JSON))
            .andExpect(status().isBadRequest()).andExpect(jsonPath("$.errorCode").value("BAD_REQUEST"));
        verifyNoInteractions(service);
    }

    @Test void selectionStatusPayloadIsRejected() throws Exception {
        mvc.perform(selection("{\"selectionStatus\":\"SELECTED\"}"))
            .andExpect(status().isBadRequest()).andExpect(jsonPath("$.errorCode").value("VALIDATION_FAILED"));
        mvc.perform(selection("{\"selectionStatus\":\"REJECTED\"}"))
            .andExpect(status().isBadRequest()).andExpect(jsonPath("$.errorCode").value("VALIDATION_FAILED"));
        verify(service, never()).selectDirection(any(), any(), any(), anyBoolean());
    }
}
