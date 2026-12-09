-- Persistent, end-to-end encrypted group chat (KONZEPT_GRUPPENCHAT.md).
--
-- The server stores only ciphertext. Each group has numbered epochs; an
-- epoch key is made in a member's browser and stored wrapped for every
-- member's account ECDH key. After a membership change the current epoch is
-- stale (its key holders differ from the members) and the server refuses new
-- messages until a member's browser starts the next epoch.
-- Everything goes with the group (ON DELETE CASCADE on rooms).

CREATE TABLE chat_epochs (
    room_id         text        NOT NULL REFERENCES rooms (id) ON DELETE CASCADE,
    epoch           integer     NOT NULL,
    -- The creator's id (part of the key-wrapping info, so no foreign key: it
    -- must outlive the account) and public account keys at creation time.
    -- Members unwrap and verify with these, so an epoch stays readable after
    -- the creator's account is deleted.
    created_by      uuid        NOT NULL,
    creator_ecdh_pub bytea      NOT NULL,
    creator_sign_pub bytea      NOT NULL,
    created_at      timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (room_id, epoch),
    CONSTRAINT chat_epochs_positive CHECK (epoch > 0)
);

CREATE TABLE chat_epoch_keys (
    room_id   text    NOT NULL,
    epoch     integer NOT NULL,
    user_id   uuid    NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    wrapped   bytea   NOT NULL,   -- IV ‖ AES-256-GCM(epoch key), see web/src/lib/e2ee/group-chat.ts
    signature bytea   NOT NULL,   -- ECDSA P-256 by the creator's account key
    PRIMARY KEY (room_id, epoch, user_id),
    FOREIGN KEY (room_id, epoch) REFERENCES chat_epochs (room_id, epoch) ON DELETE CASCADE
);
CREATE INDEX chat_epoch_keys_user_idx ON chat_epoch_keys (user_id);

CREATE TABLE chat_messages (
    room_id    text        NOT NULL REFERENCES rooms (id) ON DELETE CASCADE,
    seq        bigserial   NOT NULL,   -- order and paging
    id         uuid        NOT NULL,   -- chosen by the sender, part of the AAD
    epoch      integer     NOT NULL,
    -- No foreign key: the sender is part of the AAD, so the id must stay
    -- after the sender's account is deleted (shown as "Deleted user").
    sender_id  uuid        NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    ciphertext bytea       NOT NULL,
    PRIMARY KEY (room_id, seq),
    UNIQUE (room_id, id),
    FOREIGN KEY (room_id, epoch) REFERENCES chat_epochs (room_id, epoch) ON DELETE CASCADE
);
