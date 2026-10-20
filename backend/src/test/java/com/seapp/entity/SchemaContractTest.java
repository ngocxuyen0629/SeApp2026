package com.seapp.entity;

import static org.assertj.core.api.Assertions.assertThat;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;

import jakarta.persistence.Column;
import jakarta.persistence.EmbeddedId;
import jakarta.persistence.Table;

/**
 * Kiem tra entity khop voi schema do Flyway tao.
 *
 * <p>Trong production, Hibernate chay {@code ddl-auto=validate}: neu entity khai bao mot cot
 * ma migration khong tao, app se KHONG START duoc. Khi dev chay bang H2 (create-drop) thi
 * loi nay bi che, nen can test nay de bat truoc khi deploy.
 */
class SchemaContractTest {

    private static final Path MIGRATIONS = Path.of("src/main/resources/db/migration");
    private static Map<String, Set<String>> schema;

    @BeforeAll
    static void loadSchema() throws IOException {
        schema = new HashMap<>();
        if (!Files.isDirectory(MIGRATIONS)) {
            return;
        }
        try (var files = Files.list(MIGRATIONS)) {
            for (Path file : files.filter(p -> p.toString().endsWith(".sql")).sorted().toList()) {
                parse(Files.readString(file, StandardCharsets.UTF_8));
            }
        }
    }

    private static void parse(String sql) {
        Matcher matcher = Pattern.compile("(?is)CREATE TABLE\\s+(?:IF NOT EXISTS\\s+)?(\\w+)\\s*\\((.*?)\\n\\s*\\);").matcher(sql);
        while (matcher.find()) {
            String table = matcher.group(1).toLowerCase();
            Set<String> columns = schema.computeIfAbsent(table, t -> new HashSet<>());
            for (String rawLine : matcher.group(2).split("\n")) {
                String line = rawLine.trim();
                if (line.isEmpty() || line.startsWith("--")) {
                    continue;
                }
                String[] parts = line.split("\\s+");
                String first = parts[0].replace("\"", "").toLowerCase();
                if (List.of("primary", "unique", "foreign", "constraint", "check").contains(first)) {
                    continue;
                }
                columns.add(first);
            }
        }
        // Cot duoc them sau bang ALTER TABLE ... ADD COLUMN ...
        Matcher alter = Pattern.compile(
                "(?is)ALTER TABLE\\s+(?:IF EXISTS\\s+)?(\\w+)\\s+ADD COLUMN\\s+(?:IF NOT EXISTS\\s+)?(\\w+)").matcher(sql);
        while (alter.find()) {
            schema.computeIfAbsent(alter.group(1).toLowerCase(), t -> new HashSet<>())
                    .add(alter.group(2).toLowerCase());
        }
    }

    private static Class<?>[] entities() {
        return new Class<?>[] {
                AgentRun.class, AgentStepLog.class, CollectionPaper.class, DirectionEvidence.class,
                DocumentChunk.class, Evidence.class, GapEvidence.class, LiteratureSearch.class,
                LiteratureSearchResult.class, Paper.class, PaperAnalysis.class, PaperCollection.class,
                ProblemProfile.class, ProjectDocument.class, ProjectPaper.class, ProjectPaperTag.class,
                ResearchDirection.class, ResearchGap.class, ResearchGraphEdge.class, ResearchGraphNode.class,
                ResearchJourneyStage.class, ResearchNote.class, ResearchProject.class, ResearchQuestion.class,
                ResearchTag.class, User.class
        };
    }

    private static String tableOf(Class<?> entity) {
        Table table = entity.getAnnotation(Table.class);
        return table != null ? table.name().toLowerCase() : entity.getSimpleName().toLowerCase();
    }

    private static List<String> columnsOf(Class<?> entity) {
        List<String> columns = new java.util.ArrayList<>();
        for (var field : entity.getDeclaredFields()) {
            Column column = field.getAnnotation(Column.class);
            if (column != null && !column.name().isEmpty()) {
                columns.add(column.name().toLowerCase());
            }
            EmbeddedId embedded = field.getAnnotation(EmbeddedId.class);
            if (embedded != null) {
                for (var embeddedField : field.getType().getDeclaredFields()) {
                    Column embeddedColumn = embeddedField.getAnnotation(Column.class);
                    if (embeddedColumn != null && !embeddedColumn.name().isEmpty()) {
                        columns.add(embeddedColumn.name().toLowerCase());
                    }
                }
            }
        }
        return columns;
    }

    @ParameterizedTest
    @ValueSource(classes = {
            AgentRun.class, AgentStepLog.class, CollectionPaper.class, DirectionEvidence.class,
            DocumentChunk.class, Evidence.class, GapEvidence.class, LiteratureSearch.class,
            LiteratureSearchResult.class, Paper.class, PaperAnalysis.class, PaperCollection.class,
            ProblemProfile.class, ProjectDocument.class, ProjectPaper.class, ProjectPaperTag.class,
            ResearchDirection.class, ResearchGap.class, ResearchGraphEdge.class, ResearchGraphNode.class,
            ResearchJourneyStage.class, ResearchNote.class, ResearchProject.class, ResearchQuestion.class,
            ResearchTag.class, User.class
    })
    @DisplayName("Bang cua entity phai duoc migration tao ra")
    void entityTableExistsInSchema(Class<?> entity) {
        String table = tableOf(entity);

        assertThat(schema).containsKey(table);
    }

    @ParameterizedTest
    @ValueSource(classes = {
            AgentRun.class, AgentStepLog.class, CollectionPaper.class, DirectionEvidence.class,
            DocumentChunk.class, Evidence.class, GapEvidence.class, LiteratureSearch.class,
            LiteratureSearchResult.class, Paper.class, PaperAnalysis.class, PaperCollection.class,
            ProblemProfile.class, ProjectDocument.class, ProjectPaper.class, ProjectPaperTag.class,
            ResearchDirection.class, ResearchGap.class, ResearchGraphEdge.class, ResearchGraphNode.class,
            ResearchJourneyStage.class, ResearchNote.class, ResearchProject.class, ResearchQuestion.class,
            ResearchTag.class, User.class
    })
    @DisplayName("Moi cot cua entity phai co trong bang cua migration")
    void entityColumnsExistInSchema(Class<?> entity) {
        String table = tableOf(entity);
        Set<String> columns = schema.get(table);
        assertThat(columns).as("bang '%s' chua duoc migration tao", table).isNotNull();

        assertThat(columnsOf(entity)).allSatisfy(column ->
                assertThat(columns).as("cot '%s.%s' khong co trong schema", table, column).contains(column));
    }

    @Test
    @DisplayName("Migration tao du cac bang ma entity can dung")
    void schemaContainsAllEntityTables() {
        assertThat(schema).isNotEmpty();
        for (Class<?> entity : entities()) {
            assertThat(schema).containsKey(tableOf(entity));
        }
    }
}
