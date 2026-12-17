package com.seapp.client;

import java.util.UUID;

/** Carries the authenticated stream's run ID into internal AI requests on the same worker. */
public final class WorkflowCheckpoint implements AutoCloseable {
    private static final ThreadLocal<UUID> CURRENT = new ThreadLocal<>();
    private final UUID previous = CURRENT.get();

    public WorkflowCheckpoint(UUID runId) {
        if (runId == null) CURRENT.remove();
        else CURRENT.set(runId);
    }

    public static UUID current() {
        return CURRENT.get();
    }

    @Override
    public void close() {
        if (previous == null) CURRENT.remove();
        else CURRENT.set(previous);
    }
}
