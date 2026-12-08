CREATE TABLE tasks (id INTEGER PRIMARY KEY, title TEXT NOT NULL, status TEXT NOT NULL CHECK(status IN ('To do','In progress','Done')));
-- Fictional sample tasks. Applied only once per independent database.
INSERT INTO tasks(title,status) VALUES ('Plan the imaginary studio launch','In progress'),('Sketch a sample welcome page','To do'),('Choose a fictional team name','Done');
