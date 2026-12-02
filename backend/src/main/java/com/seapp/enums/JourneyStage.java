package com.seapp.enums;

public enum JourneyStage {
    IDEA_CLARIFICATION("Clarify idea"),
    LITERATURE_DISCOVERY("Find papers"),
    PAPER_ANALYSIS("Compare papers"),
    GAP_DISCOVERY("Find gaps"),
    GAP_VERIFICATION("Validate gaps"),
    DIRECTION_SELECTION("Choose direction");

    private final String label;

    JourneyStage(String label) {
        this.label = label;
    }

    /** Step name shown to people; JSON and persistence keep using {@link #name()}. */
    public String label() {
        return label;
    }
}
