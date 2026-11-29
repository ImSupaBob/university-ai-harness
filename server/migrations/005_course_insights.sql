CREATE TABLE course_analysis_settings (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  model_id uuid REFERENCES models
);
CREATE TABLE conversation_insights (
  conversation_id uuid PRIMARY KEY REFERENCES conversations ON DELETE CASCADE,
  message_id bigint NOT NULL,
  model_id uuid NOT NULL REFERENCES models,
  items jsonb NOT NULL,
  analyzed_at timestamptz NOT NULL DEFAULT now()
);
