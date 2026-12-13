-- Group chat polls. A poll is an ordinary encrypted message (question and
-- options are in its ciphertext). Each member's vote is a separate
-- ciphertext under the epoch that was current when they voted; the server
-- learns who voted in which poll and when, never for what.

CREATE TABLE chat_poll_votes (
    room_id    text        NOT NULL,
    poll_id    uuid        NOT NULL,
    user_id    uuid        NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    epoch      integer     NOT NULL,
    ciphertext bytea       NOT NULL,
    updated_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (room_id, poll_id, user_id),
    FOREIGN KEY (room_id, poll_id) REFERENCES chat_messages (room_id, id) ON DELETE CASCADE,
    FOREIGN KEY (room_id, epoch) REFERENCES chat_epochs (room_id, epoch) ON DELETE CASCADE
);
