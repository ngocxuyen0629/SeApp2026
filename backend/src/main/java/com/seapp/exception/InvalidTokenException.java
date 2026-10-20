package com.seapp.exception;

import lombok.Getter;

@Getter
public class InvalidTokenException extends RuntimeException {

    private final String errorCode;

    public InvalidTokenException(String message, String errorCode) {
        super(message);
        this.errorCode = errorCode;
    }

    public InvalidTokenException(String message) {
        this(message, "INVALID_TOKEN");
    }
}
