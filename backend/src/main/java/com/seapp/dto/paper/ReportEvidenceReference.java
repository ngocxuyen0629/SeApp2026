package com.seapp.dto.paper;

import java.util.UUID;
import com.fasterxml.jackson.annotation.JsonInclude;

/** The source and excerpt behind an alias in a saved chat report. */
public record ReportEvidenceReference(String label, String title, String claim, String quote, String url,
                                      @JsonInclude(JsonInclude.Include.NON_NULL) String protocolQuote,
                                      @JsonInclude(JsonInclude.Include.NON_NULL) String location,
                                      @JsonInclude(JsonInclude.Include.NON_NULL) UUID evidenceId) { }
