-- Two users with different entries, for trying the MCP server locally.
-- Run it with "docker exec" as shown in README.md, so that it can only reach the
-- local Postgres container. It replaces these two users each time.
DELETE FROM users WHERE cognito_sub IN ('local-dev-user', 'local-other-user');

INSERT INTO users (cognito_sub) VALUES ('local-dev-user'), ('local-other-user');

INSERT INTO entries (
  user_id, date, goals_planned, num_goals, goals_completed, distractions,
  negative_components, positive_components, difficulty, rating, mood, motivation, notes
)
SELECT u.id, e.date::date, e.goals, e.planned, e.completed, e.distractions::text[],
       e.negative::text[], e.positive::text[], e.difficulty, e.rating, e.mood, e.motivation, e.notes
FROM users u
JOIN (VALUES
  ('local-dev-user', '2026-12-01', 'Outline the proposal, go for a run', 2, 2, '{phone}', '{}', '{exercise}', 4, 8, 8, 8, 'Strong start.'),
  ('local-dev-user', '2026-12-02', 'Write the draft, review two pull requests, read', 3, 1, '{social media,chat messages}', '{poor sleep}', '{}', 7, 5, 5, 4, 'Too many interruptions.'),
  ('local-dev-user', '2026-12-04', 'Finish the draft, prepare the demo', 2, 2, '{}', '{}', '{quiet workspace}', 6, 9, 8, 9, NULL),
  ('local-dev-user', '2026-12-14', 'Present the demo', 1, 1, '{phone}', '{nerves}', '{good preparation}', 7, 9, NULL, NULL, 'The demo went well.'),
  ('local-other-user', '2026-12-03', 'Belongs to the other user', 1, 0, '{television}', '{}', '{}', 5, 4, 4, 4, 'Must never appear for local-dev-user.')
) AS e (sub, date, goals, planned, completed, distractions, negative, positive, difficulty, rating, mood, motivation, notes)
  ON e.sub = u.cognito_sub;
