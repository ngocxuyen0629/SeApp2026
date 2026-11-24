package com.seapp.dto.paper;

/** The source and excerpt behind an alias in a saved chat report. */
public record ReportEvidenceReference(String label, String title, String claim, String quote, String url) { }
