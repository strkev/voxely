package server

import (
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"errors"
	"log/slog"
	"net/http"
	"strings"

	"github.com/strkev/voxely/internal/auth"
	"github.com/strkev/voxely/internal/store"
)

// Browser-side password stretching.
//
// The browser stretches the password with Argon2id and splits the result
// into a login key (sent to the server in place of the password and hashed
// again here) and a wrap key (never leaves the browser; it encrypts the
// account's private keys, stored here as key_backup). The server therefore
// never sees a password and cannot open the key backup.
//
// Accounts created before this have no KDF parameters ("legacy"). Their
// browser sends the real password once more and, in the same request, the
// upgrade: login key, parameters and fresh account keys. Users notice nothing.

// Defaults a current browser uses; also what unknown names are answered with.
const (
	kdfDefaultMemory  = 64 * 1024 // KiB
	kdfDefaultTime    = 3
	kdfDefaultThreads = 1
	kdfSaltLen        = 16
	maxKeyBackupLen   = 4096
	p256PublicLen     = 65 // uncompressed point
)

type kdfJSON struct {
	Salt    string `json:"salt"`
	Memory  uint32 `json:"memory"`
	Time    uint32 `json:"time"`
	Threads uint8  `json:"threads"`
}

func kdfToJSON(k store.ClientKDF) kdfJSON {
	return kdfJSON{Salt: base64.StdEncoding.EncodeToString(k.Salt), Memory: k.Memory, Time: k.Time, Threads: k.Threads}
}

func (k kdfJSON) parse() (store.ClientKDF, bool) {
	salt, err := base64.StdEncoding.DecodeString(k.Salt)
	if err != nil || len(salt) < 16 || len(salt) > 64 {
		return store.ClientKDF{}, false
	}
	// Lower bound = OWASP minimum for Argon2id; upper bound keeps phones usable.
	if k.Memory < 19*1024 || k.Memory > 256*1024 || k.Time < 1 || k.Time > 10 || k.Threads < 1 || k.Threads > 4 {
		return store.ClientKDF{}, false
	}
	return store.ClientKDF{Salt: salt, Memory: k.Memory, Time: k.Time, Threads: k.Threads}, true
}

// credentialsJSON is what a browser sends when it sets (or changes) the
// password-derived credentials of an account.
type credentialsJSON struct {
	KDF        kdfJSON `json:"kdf"`
	KeyBackup  string  `json:"keyBackup"`
	ECDHPublic string  `json:"ecdhPublic,omitempty"` // omitted on password change: keys stay
	SignPublic string  `json:"signPublic,omitempty"`
}

// parse validates the upload. withKeys requires new public account keys.
func (c *credentialsJSON) parse(withKeys bool) (store.ClientKDF, store.AccountKeys, bool) {
	kdf, ok := c.KDF.parse()
	if !ok {
		return kdf, store.AccountKeys{}, false
	}
	backup, err := base64.StdEncoding.DecodeString(c.KeyBackup)
	if err != nil || len(backup) < 29 || len(backup) > maxKeyBackupLen { // version + IV + GCM tag at least
		return kdf, store.AccountKeys{}, false
	}
	keys := store.AccountKeys{Backup: backup}
	if c.ECDHPublic != "" || c.SignPublic != "" || withKeys {
		e, err1 := base64.StdEncoding.DecodeString(c.ECDHPublic)
		s, err2 := base64.StdEncoding.DecodeString(c.SignPublic)
		if err1 != nil || err2 != nil || len(e) != p256PublicLen || len(s) != p256PublicLen || e[0] != 4 || s[0] != 4 {
			return kdf, store.AccountKeys{}, false
		}
		keys.ECDHPublic, keys.SignPublic = e, s
	}
	return kdf, keys, true
}

// validLoginKey: the derived login key is 32 bytes, base64 encoded.
func validLoginKey(k string) bool {
	b, err := base64.StdEncoding.DecodeString(k)
	return err == nil && len(b) == 32
}

// fakeKDF answers prelogin for names that do not exist with stable, plausible
// parameters, so prelogin does not reveal which accounts exist.
func (s *Server) fakeKDF(r *http.Request, name string) (store.ClientKDF, error) {
	pepper, err := s.store.ServerKey(r.Context(), "kdf-pepper", func() ([]byte, error) {
		b := make([]byte, 32)
		_, err := rand.Read(b)
		return b, err
	})
	if err != nil {
		return store.ClientKDF{}, err
	}
	m := hmac.New(sha256.New, pepper)
	m.Write([]byte(strings.ToLower(name)))
	return store.ClientKDF{Salt: m.Sum(nil)[:kdfSaltLen], Memory: kdfDefaultMemory, Time: kdfDefaultTime, Threads: kdfDefaultThreads}, nil
}

// handlePrelogin tells the browser how to stretch the password for a name.
// legacy=true: the account has not been upgraded yet, so the browser sends the
// password itself one last time together with the upgrade.
func (s *Server) handlePrelogin(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Name string `json:"name"`
	}
	if !readJSON(w, r, &req) {
		return
	}
	name := strings.TrimSpace(req.Name)
	if name == "" || len(name) > 128 {
		writeError(w, http.StatusBadRequest, "Username is required")
		return
	}
	user, err := s.store.UserByName(r.Context(), name)
	switch {
	case err == nil && user.KDF != nil:
		writeJSON(w, http.StatusOK, map[string]any{"legacy": false, "kdf": kdfToJSON(*user.KDF)})
	case err == nil:
		writeJSON(w, http.StatusOK, map[string]any{"legacy": true})
	case errors.Is(err, store.ErrNotFound):
		fake, err := s.fakeKDF(r, name)
		if err != nil {
			s.internalError(w, "kdf pepper", err)
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{"legacy": false, "kdf": kdfToJSON(fake)})
	default:
		s.internalError(w, "prelogin lookup", err)
	}
}

// handleKeyBackup returns the encrypted account keys after a fresh password
// check (the browser needs them to re-encrypt for a new password). A session
// cookie alone is not enough: the backup is only as strong as the password.
func (s *Server) handleKeyBackup(w http.ResponseWriter, r *http.Request, u store.PublicUser, _ []byte) {
	var req struct {
		Password string `json:"password"`
	}
	if !readJSON(w, r, &req) {
		return
	}
	if s.loginUserLimit.Blocked("pw:" + u.ID) {
		writeError(w, http.StatusTooManyRequests, "Too many attempts, please try again later.")
		return
	}
	full, err := s.store.UserByID(r.Context(), u.ID)
	if err != nil {
		s.internalError(w, "load user", err)
		return
	}
	if ok, _ := auth.VerifyPassword(r.Context(), req.Password, full.PasswordHash); !ok || len(req.Password) > 256 {
		s.loginUserLimit.Penalize("pw:" + u.ID)
		writeError(w, http.StatusUnauthorized, "Password is incorrect")
		return
	}
	backup, err := s.store.KeyBackup(r.Context(), u.ID)
	if err != nil {
		s.internalError(w, "key backup", err)
		return
	}
	resp := map[string]any{"keyBackup": nil}
	if backup != nil {
		resp["keyBackup"] = base64.StdEncoding.EncodeToString(backup)
	}
	writeJSON(w, http.StatusOK, resp)
}

// applyCredentials hashes the login key and stores it with the KDF parameters
// and key backup.
func (s *Server) applyCredentials(r *http.Request, userID, loginKey string, kdf store.ClientKDF, keys store.AccountKeys) error {
	hash, err := auth.HashPassword(r.Context(), loginKey)
	if err != nil {
		return err
	}
	if err := s.store.SetClientCredentials(r.Context(), userID, hash, kdf, keys); err != nil {
		slog.Error("set client credentials", "err", err)
		return err
	}
	return nil
}
