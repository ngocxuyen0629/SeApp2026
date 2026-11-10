package com.seapp.controller;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.*;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import com.seapp.entity.User;
import com.seapp.security.CustomUserDetails;
import com.seapp.service.GapVerificationService;

class GapVerificationControllerTest {
    @Test void deselectionReturnsProposed() {
        var service = mock(GapVerificationService.class);
        var controller = new GapVerificationController(service);
        var user = new CustomUserDetails(User.builder().id(UUID.randomUUID()).build());
        var project = UUID.randomUUID();
        var direction = UUID.randomUUID();
        var response = controller.select(user, project, direction,
                new GapVerificationController.SelectDirectionRequest(false));
        assertThat(response.getBody().getData()).containsEntry("selection", "PROPOSED");
        verify(service).selectDirection(user.getId(), project, direction, false);
    }
}
