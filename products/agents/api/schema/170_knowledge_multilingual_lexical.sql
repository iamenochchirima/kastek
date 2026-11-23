-- Token-exact lexical matching beside the English stemmer.
--
-- English is the only South African language with a PostgreSQL text-search configuration.
-- isiZulu, isiXhosa, Afrikaans, Sepedi, Setswana, Sesotho, Xitsonga, siSwati, Tshivenda and
-- isiNdebele have no stemmer, so the English configuration drops or mangles their tokens.
-- A simple tsvector keeps lowercased tokens unchanged; retrieval queries both indexes and
-- keeps the better rank. This is exact-token support, not stemming.
--
-- The generated column rewrites the table once. On a large deployed corpus, build the index
-- concurrently by running the CREATE INDEX statement outside the migration transaction.
ALTER TABLE agents_platform.source_chunks
  ADD COLUMN search_document_simple tsvector
  GENERATED ALWAYS AS (to_tsvector('simple', content)) STORED;

CREATE INDEX source_chunks_lexical_simple
  ON agents_platform.source_chunks USING GIN (search_document_simple);
