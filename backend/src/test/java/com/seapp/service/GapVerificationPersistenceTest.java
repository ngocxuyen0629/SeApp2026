package com.seapp.service;

import static org.assertj.core.api.Assertions.*;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.*;
import java.time.Instant;
import java.util.*;
import java.util.concurrent.*;
import org.junit.jupiter.api.*;
import org.junit.jupiter.api.condition.EnabledIfEnvironmentVariable;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import org.springframework.transaction.support.TransactionSynchronizationManager;
import org.springframework.transaction.support.TransactionTemplate;
import com.seapp.ai.AiGapVerification;
import com.seapp.client.GapVerificationClient;
import com.seapp.entity.*;
import com.seapp.enums.*;
import com.seapp.repository.*;
import com.seapp.exception.*;

/** Real PostgreSQL transactions, migration and locks; opt-in, never uses the shared DB. */
@SpringBootTest
@EnabledIfEnvironmentVariable(named = "M6_PG_TESTS", matches = "true")
class GapVerificationPersistenceTest {
    @DynamicPropertySource static void database(DynamicPropertyRegistry r) {
        r.add("spring.datasource.url", () -> "jdbc:postgresql://localhost:15432/seapp_m6");
        r.add("spring.datasource.username", () -> "seapp_m6");
        r.add("spring.datasource.password", () -> "m6-local-only");
        r.add("spring.datasource.driver-class-name", () -> "org.postgresql.Driver");
        r.add("spring.jpa.hibernate.ddl-auto", () -> "validate");
        r.add("spring.flyway.enabled", () -> "true");
        r.add("seapp.seed.users", () -> "false");
    }
    @Autowired GapVerificationService service;
    @Autowired GapDiscoveryService discovery;
    @Autowired UserRepository users;
    @Autowired ResearchProjectRepository projects;
    @Autowired ResearchGapRepository gaps;
    @Autowired ResearchDirectionRepository directions;
    @Autowired GapVerificationSnapshotRepository snapshots;
    @Autowired AgentRunRepository runs;
    @Autowired TransactionTemplate tx;
    @Autowired org.springframework.jdbc.core.JdbcTemplate jdbc;
    @MockitoBean GapVerificationClient client;
    UUID user, project, gap;

    @BeforeEach void seed() {
        user = users.save(User.builder().email("m6-" + UUID.randomUUID() + "@test.invalid").password("unused").build()).getId();
        tx.executeWithoutResult(t -> {
            var p = projects.save(ResearchProject.builder().user(users.getReferenceById(user))
                    .title("M6 integration fixture").originalIdea("Screening research").build());
            project = p.getId();
            gap = gaps.save(ResearchGap.builder().project(p).title("Gap").description("Description").build()).getId();
        });
    }
    static AiGapVerification.Response response() {
        return new AiGapVerification.Response(List.of(), List.of(), "NEEDS_REVIEW", "Insufficient",
                List.of("offline fixture"), true, null, null, null,
                List.of(new AiGapVerification.Direction("Direction", "Question?", "Reason", "Method", List.of(),
                    "Contribution", List.of(), null, null, null)), 1, "NO_SEARCH_RESULTS");
    }
    @Test void verifiedGapRemainsReadableByTheWorkspaceGapList() {
        when(client.verifyGap(any())).thenReturn(response());
        service.verify(user, project, gap);
        var listed = discovery.list(user, project);
        assertThat(listed).hasSize(1);
        assertThat(listed.getFirst().knownLimitations()).containsExactly("offline fixture");
    }
    @Test void repairsOnlyTheLegacyM6LimitationsMatchingTheLatestSnapshot() throws Exception {
        when(client.verifyGap(any())).thenReturn(response());
        service.verify(user, project, gap);
        jdbc.update("UPDATE research_gaps SET known_limitations=? WHERE id=?", "offline fixture", gap);
        UUID untouched = tx.execute(t -> gaps.save(ResearchGap.builder().project(projects.getReferenceById(project))
                .title("Unrelated row").description("Unrelated M5 boundary").knownLimitations("offline fixture").build()).getId());
        String repair = new org.springframework.core.io.ClassPathResource("db/migration/V7__repair_m6_gap_limitations.sql")
                .getContentAsString(java.nio.charset.StandardCharsets.UTF_8);
        jdbc.execute(repair);
        assertThat(gaps.findById(gap).orElseThrow().getKnownLimitations()).isEqualTo("[\"offline fixture\"]");
        assertThat(gaps.findById(untouched).orElseThrow().getKnownLimitations()).isEqualTo("offline fixture");
        jdbc.update("UPDATE research_gaps SET known_limitations=? WHERE id=?", "Later user edit", gap);
        jdbc.execute(repair);
        assertThat(gaps.findById(gap).orElseThrow().getKnownLimitations()).isEqualTo("Later user edit");
    }
    @Test void selectingM6DirectionCompletesTheEligibleJourneyStage() {
        when(client.verifyGap(any())).thenReturn(response());
        var result = service.verify(user, project, gap);
        for (JourneyStage stage : JourneyStage.values()) {
            jdbc.update("INSERT INTO research_journey_stages(project_id,stage,status) VALUES (?,?::journey_stage,?::journey_status)",
                    project, stage.name(), stage == JourneyStage.DIRECTION_SELECTION ? "IN_PROGRESS" : "COMPLETED");
        }
        jdbc.update("UPDATE research_projects SET current_stage='DIRECTION_SELECTION' WHERE id=?", project);
        service.selectDirection(user, project, result.directions().getFirst().id(), true);
        assertThat(jdbc.queryForObject("SELECT status::text FROM research_journey_stages WHERE project_id=? AND stage='DIRECTION_SELECTION'",
                String.class, project)).isEqualTo("COMPLETED");
    }
    @Test void commitsFailureAndKeepsPreviousReportWithoutHoldingTransactionAcrossAI() {
        when(client.verifyGap(any())).thenAnswer(i -> {
            assertThat(TransactionSynchronizationManager.isActualTransactionActive()).isFalse();
            return response();
        });
        var first = service.verify(user, project, gap);
        UUID selected = first.directions().getFirst().id();
        service.selectDirection(user, project, selected, true);
        when(client.verifyGap(any())).thenThrow(new IllegalStateException("private-token"));
        assertThatThrownBy(() -> service.verify(user, project, gap)).isInstanceOf(AiServiceException.class)
                .hasMessageNotContaining("private-token");
        var reload = service.getReport(user, project, gap);
        assertThat(reload.insufficientEvidence()).isTrue();
        assertThat(reload.novelty()).isNull();
        assertThat(reload.directions().getFirst().selection()).isEqualTo("SELECTED");
        var failed = snapshots.findByGapIdAndStatus(gap, "FAILED");
        assertThat(failed).hasSize(1);
        assertThat(runs.findById(failed.getFirst().getId()).orElseThrow().getStatus()).isEqualTo(AgentRunStatus.FAILED);
        doReturn(response()).when(client).verifyGap(any());
        var retry = service.verify(user, project, gap);
        assertThat(retry.directions()).hasSize(2);
        assertThat(directions.findById(selected)).isPresent();
        assertThat(snapshots.findByGapIdAndStatus(gap, "COMPLETED")).hasSize(2);
    }
    @Test void rejectsConcurrentRunAndRecoversExpiredLease() throws Exception {
        var entered = new CountDownLatch(1); var release = new CountDownLatch(1);
        when(client.verifyGap(any())).thenAnswer(i -> { entered.countDown();
            if (!release.await(10, TimeUnit.SECONDS)) throw new IllegalStateException("test deadline"); return response(); });
        try (var executor = Executors.newSingleThreadExecutor()) {
            var future = executor.submit(() -> service.verify(user, project, gap));
            try {
                assertThat(entered.await(10, TimeUnit.SECONDS)).isTrue();
                assertThatThrownBy(() -> service.verify(user, project, gap)).isInstanceOf(ApiException.class)
                        .satisfies(e -> assertThat(((ApiException)e).getStatus().value()).isEqualTo(409));
            } finally { release.countDown(); }
            future.get(10, TimeUnit.SECONDS);
        }
        tx.executeWithoutResult(t -> {
            var run = runs.save(AgentRun.builder().project(projects.getReferenceById(project))
                    .workflowType("GAP_VERIFICATION").status(AgentRunStatus.RUNNING).build());
            snapshots.save(GapVerificationSnapshot.builder().id(run.getId()).gapId(gap).status("RUNNING")
                    .startedAt(Instant.now().minusSeconds(200)).expiresAt(Instant.now().minusSeconds(1)).build());
        });
        doReturn(response()).when(client).verifyGap(any());
        service.verify(user, project, gap);
        assertThat(snapshots.findByGapIdAndStatus(gap, "RUNNING")).isEmpty();
        assertThat(snapshots.findByGapIdAndStatus(gap, "FAILED")).hasSize(1);
    }
    @Test void failedPersistenceRollsBackEvidenceAndLeavesFailedRun() {
        var c = response();
        when(client.verifyGap(any())).thenReturn(new AiGapVerification.Response(c.queries(), c.papers(),
                "NOT_A_VERDICT", c.reasoningSummary(), c.knownLimitations(), true, null, null, null,
                c.directions(), 1, "BAD"));
        assertThatThrownBy(() -> service.verify(user, project, gap)).isInstanceOf(AiServiceException.class);
        assertThat(gaps.findById(gap).orElseThrow().getVerificationStatus()).isEqualTo(GapVerificationStatus.PROPOSED);
        assertThat(snapshots.findByGapIdAndStatus(gap, "FAILED")).hasSize(1);
        assertThat(directions.findByGapId(gap)).isEmpty();
    }

    @Test void concurrentSelectionsLeaveOnlyOneSelectedDirection() throws Exception {
        doReturn(response()).when(client).verifyGap(any());
        var a = service.verify(user, project, gap).directions().getFirst().id();
        var b = service.verify(user, project, gap).directions().getFirst().id();
        try (var executor = Executors.newFixedThreadPool(2)) {
            var start = new CountDownLatch(1);
            var one = executor.submit(() -> { start.await(); service.selectDirection(user, project, a, true); return true; });
            var two = executor.submit(() -> { start.await(); service.selectDirection(user, project, b, true); return true; });
            start.countDown(); one.get(10, TimeUnit.SECONDS); two.get(10, TimeUnit.SECONDS);
        }
        assertThat(directions.findByProjectIdAndSelectionStatus(project, DirectionStatus.SELECTED)).hasSize(1);
    }

    @Test void expiredWorkerCannotOverwriteNewerReport() throws Exception {
        var entered = new CountDownLatch(1); var release = new CountDownLatch(1);
        var calls = new java.util.concurrent.atomic.AtomicInteger();
        when(client.verifyGap(any())).thenAnswer(i -> {
            if (calls.getAndIncrement() == 0) { entered.countDown();
                if (!release.await(15, TimeUnit.SECONDS)) throw new IllegalStateException("test deadline"); }
            return response();
        });
        try (var executor = Executors.newSingleThreadExecutor()) {
            var old = executor.submit(() -> service.verify(user, project, gap));
            try {
                assertThat(entered.await(10, TimeUnit.SECONDS)).isTrue();
                tx.executeWithoutResult(t -> {
                    var active = snapshots.findByGapIdAndStatus(gap, "RUNNING").getFirst();
                    active.setExpiresAt(Instant.now().minusSeconds(1)); snapshots.save(active);
                });
                service.verify(user, project, gap);
            } finally { release.countDown(); }
            assertThatThrownBy(() -> old.get(10, TimeUnit.SECONDS)).hasCauseInstanceOf(ApiException.class);
        }
        assertThat(snapshots.findByGapIdAndStatus(gap, "COMPLETED")).hasSize(1);
        assertThat(snapshots.findByGapIdAndStatus(gap, "FAILED")).hasSize(1);
    }
}
