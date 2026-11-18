ALTER TABLE workspace_chat_turns DROP CONSTRAINT workspace_chat_turns_section_check;
ALTER TABLE workspace_chat_turns ADD CONSTRAINT workspace_chat_turns_section_check
    CHECK (section IN ('papers', 'matrix', 'gaps', 'directions'));
