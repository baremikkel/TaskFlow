-- TaskFlow-skema. Filen er idempotent: den køres af Docker første gang
-- og af backend'en ved hver opstart, så eksisterende databaser migreres.

CREATE TABLE IF NOT EXISTS tasks (
    id           SERIAL PRIMARY KEY,
    title        VARCHAR(255) NOT NULL CHECK (char_length(trim(title)) > 0),
    description  TEXT,
    is_completed BOOLEAN NOT NULL DEFAULT FALSE,
    created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- v2: felter assistenten bruger til at sortere og planlægge
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS due_date     DATE;
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS priority     SMALLINT NOT NULL DEFAULT 2;
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS project      VARCHAR(100);
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS tags         TEXT[] NOT NULL DEFAULT '{}';
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS source       VARCHAR(50);
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS completed_at TIMESTAMPTZ;
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS updated_at   TIMESTAMPTZ NOT NULL DEFAULT NOW();

DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'tasks_priority_range') THEN
        ALTER TABLE tasks ADD CONSTRAINT tasks_priority_range CHECK (priority BETWEEN 1 AND 3);
    END IF;
END $$;

CREATE INDEX IF NOT EXISTS tasks_open_due_idx ON tasks (due_date) WHERE NOT is_completed;
