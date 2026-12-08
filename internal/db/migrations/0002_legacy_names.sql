-- Accounts imported from the old Node version (deploy/migrate-from-legacy.sh)
-- may have names of 1–50 characters. New names are still validated to 2–32
-- characters by the API; the database only enforces the outer bound so that
-- imported users keep logging in with exactly the name they know.
ALTER TABLE users DROP CONSTRAINT users_name_len;
ALTER TABLE users ADD CONSTRAINT users_name_len CHECK (char_length(name) BETWEEN 1 AND 50);
