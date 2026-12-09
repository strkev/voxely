-- Password stretching moves into the browser, so the server never sees a
-- password again (see ARCHITECTURE.md, "Anmeldung ohne Passwort am Server").
--
-- kdf_*        Argon2id parameters the browser uses to stretch the password.
--              NULL = legacy account: the browser still sends the password,
--              and the account is upgraded silently on its next login.
-- password_hash then holds a hash of the derived login key, not of the password.
-- account_*    public halves of the account key pairs (ECDH, ECDSA P-256).
-- key_backup   the private account keys, encrypted in the browser with a key
--              derived from the password. The server cannot decrypt it.

ALTER TABLE users
    ADD COLUMN kdf_salt         bytea,
    ADD COLUMN kdf_memory       integer,
    ADD COLUMN kdf_time         integer,
    ADD COLUMN kdf_threads      integer,
    ADD COLUMN account_ecdh_pub bytea,
    ADD COLUMN account_sign_pub bytea,
    ADD COLUMN key_backup       bytea,
    ADD CONSTRAINT users_kdf_complete CHECK (
        (kdf_salt IS NULL AND kdf_memory IS NULL AND kdf_time IS NULL AND kdf_threads IS NULL AND key_backup IS NULL)
        OR (kdf_salt IS NOT NULL AND kdf_memory IS NOT NULL AND kdf_time IS NOT NULL AND kdf_threads IS NOT NULL
            AND key_backup IS NOT NULL AND account_ecdh_pub IS NOT NULL AND account_sign_pub IS NOT NULL)
    );
