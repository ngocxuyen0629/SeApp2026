package com.seapp.dto.paper;

import java.util.Map;

/**
 * Transparent ranking of a paper inside a project. {@code score} is 0-100 and is the sum of
 * {@code breakdown}, so the UI can show exactly why a paper sits where it does.
 */
public record PaperRankDto(int rank, double score, Map<String, Double> breakdown) {
}
