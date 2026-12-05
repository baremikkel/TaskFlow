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

-- v3: madplaner, som Claude laver ud fra tilbudsaviserne og brugeren godkender
CREATE TABLE IF NOT EXISTS meal_plans (
    id             SERIAL PRIMARY KEY,
    week_start     DATE NOT NULL,
    title          VARCHAR(255) NOT NULL,
    status         VARCHAR(20) NOT NULL DEFAULT 'draft'
                   CHECK (status IN ('draft', 'changes_requested', 'approved')),
    budget         NUMERIC(10, 2),
    total_estimate NUMERIC(10, 2),
    summary        TEXT,
    days           JSONB NOT NULL DEFAULT '[]',
    recipes        JSONB NOT NULL DEFAULT '[]',
    shopping       JSONB NOT NULL DEFAULT '[]',
    feedback       TEXT,
    created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    approved_at    TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS meal_plans_week_idx ON meal_plans (week_start DESC, id DESC);

-- v3: gemte opskrifter (favoritter), som genbruges i kommende madplaner
CREATE TABLE IF NOT EXISTS recipes (
    id          SERIAL PRIMARY KEY,
    name        VARCHAR(200) NOT NULL,
    url         TEXT,
    source      VARCHAR(100),
    servings    VARCHAR(50),
    ingredients TEXT,
    how         TEXT,
    notes       TEXT,
    tags        TEXT[] NOT NULL DEFAULT '{}',
    created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS recipes_url_idx ON recipes (url) WHERE url IS NOT NULL;
