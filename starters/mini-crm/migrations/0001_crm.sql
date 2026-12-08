CREATE TABLE contacts(id INTEGER PRIMARY KEY, name TEXT NOT NULL, company TEXT NOT NULL, email TEXT NOT NULL);
CREATE TABLE deals(id INTEGER PRIMARY KEY, title TEXT NOT NULL, contact_id INTEGER NOT NULL REFERENCES contacts(id), value INTEGER NOT NULL CHECK(value>=0), stage TEXT NOT NULL CHECK(stage IN ('Lead','Qualified','Proposal','Won','Lost')));
-- All people, companies and deals below are fictional sample data.
INSERT INTO contacts VALUES (1,'Alex Rowan','Northstar Studio','alex@example.com'),(2,'Sam Vale','Juniper Works','sam@example.com');
INSERT INTO deals VALUES (1,'Sample website refresh',1,2400,'Proposal'),(2,'Fictional launch campaign',2,4200,'Qualified'),(3,'Sample discovery workshop',1,600,'Won');
