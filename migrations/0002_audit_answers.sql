-- The audit row also keeps the answer the reader saw and how it was produced, so a review session can be checked afterwards.
-- Rows written before this migration have NULL in the new columns.
ALTER TABLE audit ADD COLUMN answer TEXT; -- the final text shown to the reader, cut to 8000 characters by the Worker
ALTER TABLE audit ADD COLUMN answered_by TEXT; -- "provider:model" of the model that answered, "data" (the tool data, no model text) or "none" (a fixed line)
ALTER TABLE audit ADD COLUMN guard TEXT; -- JSON {"result":"passed"|"blocked"|"not_run","flagged":[...]}: the number guard and the numbers it flagged
ALTER TABLE audit ADD COLUMN attempts TEXT; -- JSON: the attempts list of the response (model, ms, tokens, outcome)
ALTER TABLE audit ADD COLUMN history_len INTEGER; -- earlier turns sent with the question (their text is not stored)
CREATE INDEX IF NOT EXISTS audit_email ON audit (email, id);
