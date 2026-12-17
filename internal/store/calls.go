package store

import (
	"context"
	"errors"
	"time"

	"github.com/jackc/pgx/v5"
)

// ── Recent calls ─────────────────────────────────────────────────────────────

const (
	// CallHistoryAge is how long calls stay in the list.
	CallHistoryAge = 30 * 24 * time.Hour
	// CallListMax is how many calls a user's list keeps.
	CallListMax = 50
	// callRepeatGap: calling again this soon after an unanswered call updates
	// that entry instead of adding one, so redialling cannot flood a list.
	callRepeatGap = 2 * time.Minute
	// callRingingMax: a call still "ringing" after this was cut off by a
	// server restart and counts as missed.
	callRingingMax = 3 * time.Minute
)

// How a call ended. An unanswered, cancelled or undeliverable call is missed.
const (
	CallMissed   = "missed"
	CallDeclined = "declined"
	CallAnswered = "answered"
)

// Call is one entry of a user's recent calls, from their point of view.
type Call struct {
	ID       int64      `json:"id"`
	User     PublicUser `json:"user"` // the other side
	Incoming bool       `json:"incoming"`
	Outcome  string     `json:"outcome"`
	At       time.Time  `json:"at"`
	// Seen is false only for a missed call the user has not looked at yet.
	Seen bool `json:"seen"`
}

// StartCall records a call that starts ringing and returns its id.
func (s *Store) StartCall(ctx context.Context, callerID, calleeID string) (int64, error) {
	var id int64
	err := s.db.QueryRow(ctx, `
		UPDATE calls SET started_at = now(), outcome = 'ringing', callee_seen = false, caller_hidden = false, callee_hidden = false
		WHERE id = (SELECT id FROM calls WHERE caller_id = $1 AND callee_id = $2 ORDER BY started_at DESC LIMIT 1)
		  AND outcome IN ('ringing', 'missed') AND started_at > now() - make_interval(secs => $3)
		RETURNING id`, callerID, calleeID, callRepeatGap.Seconds()).Scan(&id)
	if errors.Is(err, pgx.ErrNoRows) {
		err = s.db.QueryRow(ctx, `INSERT INTO calls (caller_id, callee_id) VALUES ($1, $2) RETURNING id`, callerID, calleeID).Scan(&id)
	}
	return id, err
}

// FinishCall records how a ringing call ended; a call that already ended
// keeps its outcome.
func (s *Store) FinishCall(ctx context.Context, id int64, outcome string) error {
	_, err := s.db.Exec(ctx, `UPDATE calls SET outcome = $2 WHERE id = $1 AND outcome = 'ringing'`, id, outcome)
	return err
}

// Calls lists a user's recent calls, newest first, without those still ringing.
func (s *Store) Calls(ctx context.Context, userID string) ([]Call, error) {
	return s.calls(ctx, userID, false, CallListMax)
}

// calls can include what the user cleared but the other side still keeps
// (for the data export).
func (s *Store) calls(ctx context.Context, userID string, cleared bool, limit int) ([]Call, error) {
	rows, err := s.db.Query(ctx, `
		SELECT c.id, u.id::text, u.name, u.avatar_color, c.callee_id = $1,
		       CASE WHEN c.outcome = 'ringing' THEN 'missed' ELSE c.outcome END, c.started_at,
		       c.callee_id <> $1 OR c.callee_seen OR c.outcome NOT IN ('missed', 'ringing')
		FROM calls c
		JOIN users u ON u.id = CASE WHEN c.callee_id = $1 THEN c.caller_id ELSE c.callee_id END
		WHERE ((c.caller_id = $1 AND ($4 OR NOT c.caller_hidden)) OR (c.callee_id = $1 AND ($4 OR NOT c.callee_hidden)))
		  AND (c.outcome <> 'ringing' OR c.started_at < now() - make_interval(secs => $2))
		ORDER BY c.started_at DESC, c.id DESC LIMIT $3`, userID, callRingingMax.Seconds(), limit, cleared)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	calls := []Call{}
	for rows.Next() {
		var c Call
		if err := rows.Scan(&c.ID, &c.User.ID, &c.User.Name, &c.User.AvatarColor, &c.Incoming, &c.Outcome, &c.At, &c.Seen); err != nil {
			return nil, err
		}
		calls = append(calls, c)
	}
	return calls, rows.Err()
}

// MarkCallsSeen marks a user's missed calls up to an entry as looked at (a
// call missed since the list was loaded stays new).
func (s *Store) MarkCallsSeen(ctx context.Context, userID string, upTo int64) error {
	_, err := s.db.Exec(ctx, `UPDATE calls SET callee_seen = true WHERE callee_id = $1 AND id <= $2 AND NOT callee_seen AND outcome <> 'ringing'`, userID, upTo)
	return err
}

// ClearCalls empties a user's own list; the other side keeps theirs.
func (s *Store) ClearCalls(ctx context.Context, userID string) error {
	_, err := s.db.Exec(ctx, `
		UPDATE calls SET caller_hidden = caller_hidden OR caller_id = $1, callee_hidden = callee_hidden OR callee_id = $1
		WHERE (caller_id = $1 OR callee_id = $1) AND outcome <> 'ringing'`, userID)
	if err != nil {
		return err
	}
	_, err = s.db.Exec(ctx, `DELETE FROM calls WHERE (caller_id = $1 OR callee_id = $1) AND caller_hidden AND callee_hidden`, userID)
	return err
}

// PurgeCalls removes calls older than maxAge, and those neither side can see
// any more: beyond the newest CallListMax of a user's list they count as
// cleared for that user.
func (s *Store) PurgeCalls(ctx context.Context, maxAge time.Duration) (int64, error) {
	if _, err := s.db.Exec(ctx, `
		WITH ranked AS (
			SELECT id, is_caller, row_number() OVER (PARTITION BY user_id ORDER BY started_at DESC, id DESC) AS n
			FROM (
				SELECT id, started_at, caller_id AS user_id, true AS is_caller FROM calls WHERE NOT caller_hidden AND outcome <> 'ringing'
				UNION ALL
				SELECT id, started_at, callee_id, false FROM calls WHERE NOT callee_hidden AND outcome <> 'ringing'
			) sides
		), beyond AS (
			SELECT id, bool_or(is_caller) AS caller, bool_or(NOT is_caller) AS callee FROM ranked WHERE n > $1 GROUP BY id
		)
		UPDATE calls c SET caller_hidden = c.caller_hidden OR b.caller, callee_hidden = c.callee_hidden OR b.callee
		FROM beyond b WHERE c.id = b.id`, CallListMax); err != nil {
		return 0, err
	}
	tag, err := s.db.Exec(ctx, `
		DELETE FROM calls WHERE started_at < now() - make_interval(secs => $1)
		   OR (caller_hidden AND callee_hidden AND outcome <> 'ringing')`, maxAge.Seconds())
	return tag.RowsAffected(), err
}
