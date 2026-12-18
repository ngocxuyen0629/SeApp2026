package com.seapp.dto;

import java.util.Map;

public record QueryAttempt(int index, String provider, String query, String status, Map<String, Object> filters) {}
