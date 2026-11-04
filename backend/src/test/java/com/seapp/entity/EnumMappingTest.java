package com.seapp.entity;

import static org.assertj.core.api.Assertions.assertThat;

import java.lang.reflect.Field;
import java.util.ArrayList;
import java.util.List;

import org.hibernate.annotations.JdbcTypeCode;
import org.hibernate.type.SqlTypes;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.config.BeanDefinition;
import org.springframework.context.annotation.ClassPathScanningCandidateComponentProvider;
import org.springframework.core.type.filter.AnnotationTypeFilter;

import jakarta.persistence.Entity;
import jakarta.persistence.Enumerated;

/**
 * The schema declares PostgreSQL enum types, so every enum column must be bound as NAMED_ENUM. A plain
 * {@code @Enumerated} binds varchar and fails on PostgreSQL ("column ... is of type x but expression is of
 * type character varying") while still passing on H2, which is what the unit tests use.
 */
class EnumMappingTest {

    @Test
    @DisplayName("Mọi field @Enumerated của entity đều dùng NAMED_ENUM (khớp enum type của PostgreSQL)")
    void everyEnumeratedFieldIsNamedEnum() throws Exception {
        ClassPathScanningCandidateComponentProvider scanner = new ClassPathScanningCandidateComponentProvider(false);
        scanner.addIncludeFilter(new AnnotationTypeFilter(Entity.class));
        List<String> offenders = new ArrayList<>();
        int checked = 0;
        for (BeanDefinition bd : scanner.findCandidateComponents("com.seapp.entity")) {
            Class<?> type = Class.forName(bd.getBeanClassName());
            for (Field f : type.getDeclaredFields()) {
                if (f.isAnnotationPresent(Enumerated.class)) {
                    checked++;
                    JdbcTypeCode code = f.getAnnotation(JdbcTypeCode.class);
                    if (code == null || code.value() != SqlTypes.NAMED_ENUM) {
                        offenders.add(type.getSimpleName() + "." + f.getName());
                    }
                }
            }
        }
        assertThat(checked).isGreaterThan(20);
        assertThat(offenders).isEmpty();
    }
}
