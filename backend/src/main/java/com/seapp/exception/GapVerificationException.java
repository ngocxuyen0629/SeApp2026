package com.seapp.exception;

import org.springframework.http.HttpStatus;

/** Safe, M6-only error contract. Never expose an upstream body or exception message. */
public class GapVerificationException extends AiServiceException {
    private final String code;
    private final HttpStatus status;
    public GapVerificationException(String code, Throwable cause) {
        super(message(code), cause);
        this.code = code;
        this.status = switch (code) {
            case "M6_TIMEOUT" -> HttpStatus.GATEWAY_TIMEOUT;
            case "M6_CONFIGURATION" -> HttpStatus.SERVICE_UNAVAILABLE;
            case "M6_PERSISTENCE_ERROR" -> HttpStatus.INTERNAL_SERVER_ERROR;
            default -> HttpStatus.BAD_GATEWAY;
        };
    }
    public String getCode() { return code; }
    public HttpStatus getStatus() { return status; }
    private static String message(String code) {
        return switch (code) {
            case "M6_TIMEOUT" -> "Gap verification deadline exceeded; retry is available";
            case "M6_CONFIGURATION" -> "Gap verification service configuration unavailable";
            case "M6_INVALID_OUTPUT" -> "Gap verification returned invalid structured output; retry is available";
            case "M6_CITATION_REQUIRED" -> "The verification report had no valid source citation after repair.";
            case "M6_PERSISTENCE_ERROR" -> "Gap verification could not save the report; retry is available";
            default -> "Gap verification provider unavailable; retry is available";
        };
    }
}
