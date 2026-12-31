// Package push sends Web Push notifications (RFC 8030) with message
// encryption (RFC 8291, aes128gcm) and VAPID authentication (RFC 8292).
//
// Only the standard library is used. The payload is encrypted for the
// receiving browser: the push service (Google, Mozilla, Apple, Microsoft)
// only sees ciphertext, the endpoint and timing.
package push

import (
	"bytes"
	"context"
	"crypto/aes"
	"crypto/cipher"
	"crypto/ecdh"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/hkdf"
	"crypto/rand"
	"crypto/sha256"
	"crypto/x509"
	"encoding/base64"
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"

	"github.com/strkev/voxely/internal/store"
)

var b64 = base64.RawURLEncoding

// ── RFC 8291 message encryption ──────────────────────────────────────────────

const recordSize = 4096

// Encrypt encrypts plaintext for a subscription (uaPublic = p256dh, authSecret = auth).
func Encrypt(plaintext, uaPublic, authSecret []byte) ([]byte, error) {
	salt := make([]byte, 16)
	if _, err := rand.Read(salt); err != nil {
		return nil, err
	}
	as, err := ecdh.P256().GenerateKey(rand.Reader)
	if err != nil {
		return nil, err
	}
	return encrypt(plaintext, uaPublic, authSecret, salt, as)
}

func encrypt(plaintext, uaPublic, authSecret, salt []byte, as *ecdh.PrivateKey) ([]byte, error) {
	if len(authSecret) != 16 || len(salt) != 16 {
		return nil, errors.New("push: invalid auth secret or salt")
	}
	if len(plaintext)+17 > recordSize { // padding delimiter + GCM tag
		return nil, errors.New("push: payload too large")
	}
	ua, err := ecdh.P256().NewPublicKey(uaPublic)
	if err != nil {
		return nil, fmt.Errorf("push: invalid p256dh: %w", err)
	}
	shared, err := as.ECDH(ua)
	if err != nil {
		return nil, err
	}
	asPublic := as.PublicKey().Bytes()

	// IKM = HKDF(auth_secret, ecdh_secret, "WebPush: info" || 0x00 || ua_public || as_public, 32)
	keyInfo := append(append([]byte("WebPush: info\x00"), uaPublic...), asPublic...)
	ikm, err := hkdf.Key(sha256.New, shared, authSecret, string(keyInfo), 32)
	if err != nil {
		return nil, err
	}
	cek, err := hkdf.Key(sha256.New, ikm, salt, "Content-Encoding: aes128gcm\x00", 16)
	if err != nil {
		return nil, err
	}
	nonce, err := hkdf.Key(sha256.New, ikm, salt, "Content-Encoding: nonce\x00", 12)
	if err != nil {
		return nil, err
	}
	block, err := aes.NewCipher(cek)
	if err != nil {
		return nil, err
	}
	gcm, err := cipher.NewGCM(block)
	if err != nil {
		return nil, err
	}
	// Single record: data || 0x02 (last-record delimiter), no further padding.
	record := append(append([]byte{}, plaintext...), 0x02)

	var out bytes.Buffer
	out.Write(salt)
	_ = binary.Write(&out, binary.BigEndian, uint32(recordSize))
	out.WriteByte(byte(len(asPublic)))
	out.Write(asPublic)
	out.Write(gcm.Seal(nil, nonce, record, nil))
	return out.Bytes(), nil
}

// ── VAPID (RFC 8292) ─────────────────────────────────────────────────────────

// vapidHeader builds the Authorization header for an endpoint.
func vapidHeader(key *ecdsa.PrivateKey, endpoint, subject string, now time.Time) (string, error) {
	u, err := url.Parse(endpoint)
	if err != nil {
		return "", err
	}
	header := b64.EncodeToString([]byte(`{"typ":"JWT","alg":"ES256"}`))
	claims, _ := json.Marshal(map[string]any{
		"aud": u.Scheme + "://" + u.Host,
		"exp": now.Add(12 * time.Hour).Unix(),
		"sub": subject,
	})
	signing := header + "." + b64.EncodeToString(claims)
	digest := sha256.Sum256([]byte(signing))
	r, s, err := ecdsa.Sign(rand.Reader, key, digest[:])
	if err != nil {
		return "", err
	}
	sig := make([]byte, 64)
	r.FillBytes(sig[:32])
	s.FillBytes(sig[32:])
	return "vapid t=" + signing + "." + b64.EncodeToString(sig) + ", k=" + b64.EncodeToString(publicBytes(key)), nil
}

func publicBytes(key *ecdsa.PrivateKey) []byte {
	pub, err := key.PublicKey.ECDH()
	if err != nil {
		return nil
	}
	return pub.Bytes() // uncompressed point, 65 bytes
}

// ── Endpoint policy ──────────────────────────────────────────────────────────

// pushHosts are the push services of the browsers Voxely supports. The server
// only ever POSTs to these hosts – a subscription cannot be abused to make
// the server send requests into the local network (SSRF).
var pushHosts = []string{
	"fcm.googleapis.com",                // Chrome, Edge (Android), Opera, Samsung
	"updates.push.services.mozilla.com", // Firefox
	"push.apple.com",                    // Safari (web.push.apple.com)
	"notify.windows.com",                // Edge on Windows (*.notify.windows.com)
}

// ValidEndpoint reports whether a subscription endpoint may be used.
func ValidEndpoint(endpoint string) bool {
	if len(endpoint) > 1024 {
		return false
	}
	u, err := url.Parse(endpoint)
	if err != nil || u.Scheme != "https" || u.User != nil || u.Port() != "" || u.Host == "" {
		return false
	}
	host := strings.ToLower(u.Hostname())
	for _, h := range pushHosts {
		if host == h || strings.HasSuffix(host, "."+h) {
			return true
		}
	}
	return false
}

// ── Service ──────────────────────────────────────────────────────────────────

// Message is what the service worker receives (as JSON) and shows.
type Message struct {
	Type  string `json:"type"` // call, call-ended, invite, friend-request, friend-joined, group-active, group-message, group-mention, chat-reminder
	Title string `json:"title"`
	Body  string `json:"body"`
	Tag   string `json:"tag"` // notifications with the same tag replace each other
	URL   string `json:"url"` // opened on click (same origin, path only)
	// Type "call": who calls, for the notification's Accept and Decline buttons.
	CallerID string `json:"callerId,omitempty"`

	TTL     time.Duration `json:"-"` // how long the push service keeps it for an offline device
	Urgency string        `json:"-"` // very-low | low | normal | high
}

type Service struct {
	store   *store.Store
	key     *ecdsa.PrivateKey
	subject string
	client  *http.Client
	sem     chan struct{} // bounds concurrent deliveries
}

// New loads (or creates on first start) the VAPID key. subject is a
// mailto: or https: contact URL sent to the push services.
func New(ctx context.Context, st *store.Store, subject string) (*Service, error) {
	der, err := st.ServerKey(ctx, "vapid", func() ([]byte, error) {
		k, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
		if err != nil {
			return nil, err
		}
		return x509.MarshalECPrivateKey(k)
	})
	if err != nil {
		return nil, fmt.Errorf("vapid key: %w", err)
	}
	key, err := x509.ParseECPrivateKey(der)
	if err != nil {
		return nil, fmt.Errorf("vapid key: %w", err)
	}
	return &Service{
		store:   st,
		key:     key,
		subject: subject,
		client: &http.Client{
			Timeout: 15 * time.Second,
			CheckRedirect: func(*http.Request, []*http.Request) error {
				return http.ErrUseLastResponse
			},
		},
		sem: make(chan struct{}, 16),
	}, nil
}

// PublicKey is the applicationServerKey for PushManager.subscribe (base64url).
func (s *Service) PublicKey() string { return b64.EncodeToString(publicBytes(s.key)) }

// Notify sends m to every push subscription of the user in the background
// and returns how many devices it is sent to (0 = user cannot be reached).
func (s *Service) Notify(userID string, m Message) int {
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	subs, err := s.store.PushSubscriptions(ctx, userID)
	cancel()
	if err != nil {
		slog.Error("push: load subscriptions", "err", err)
		return 0
	}
	if m.TTL <= 0 {
		m.TTL = time.Hour
	}
	if m.Urgency == "" {
		m.Urgency = "normal"
	}
	payload, _ := json.Marshal(m)
	for _, sub := range subs {
		go s.deliver(sub, payload, m)
	}
	return len(subs)
}

// ErrGone means the subscription no longer exists at the push service.
var ErrGone = errors.New("push subscription gone")

func (s *Service) deliver(sub store.PushSubscription, payload []byte, m Message) {
	s.sem <- struct{}{}
	defer func() { <-s.sem }()
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	err := s.Send(ctx, sub, payload, m.TTL, m.Urgency, topic(m.Tag))
	if errors.Is(err, ErrGone) {
		if err := s.store.DeletePushEndpoint(ctx, sub.Endpoint); err != nil {
			slog.Error("push: delete gone subscription", "err", err)
		}
		return
	}
	if err != nil {
		slog.Warn("push: delivery failed", "host", hostOf(sub.Endpoint), "err", err)
	}
}

// Send encrypts and posts one message.
func (s *Service) Send(ctx context.Context, sub store.PushSubscription, payload []byte, ttl time.Duration, urgency, topic string) error {
	if !ValidEndpoint(sub.Endpoint) {
		return ErrGone
	}
	body, err := Encrypt(payload, sub.P256dh, sub.Auth)
	if err != nil {
		return err
	}
	auth, err := vapidHeader(s.key, sub.Endpoint, s.subject, time.Now())
	if err != nil {
		return err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, sub.Endpoint, bytes.NewReader(body))
	if err != nil {
		return err
	}
	req.Header.Set("Authorization", auth)
	req.Header.Set("Content-Encoding", "aes128gcm")
	req.Header.Set("Content-Type", "application/octet-stream")
	req.Header.Set("TTL", strconv.Itoa(int(ttl.Seconds())))
	req.Header.Set("Urgency", urgency)
	if topic != "" {
		req.Header.Set("Topic", topic)
	}
	resp, err := s.client.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 4096))
	switch {
	case resp.StatusCode == http.StatusNotFound || resp.StatusCode == http.StatusGone:
		return ErrGone
	case resp.StatusCode >= 300:
		return fmt.Errorf("push service answered %s", resp.Status)
	}
	return nil
}

// topic turns a tag into a valid Topic header (≤32 base64url chars): a newer
// message with the same topic replaces an undelivered older one.
func topic(tag string) string {
	if tag == "" {
		return ""
	}
	sum := sha256.Sum256([]byte(tag))
	return b64.EncodeToString(sum[:])[:32]
}

func hostOf(endpoint string) string {
	if u, err := url.Parse(endpoint); err == nil {
		return u.Host
	}
	return "?"
}

// decodeKey accepts base64url with or without padding (browsers differ).
func DecodeKey(s string) ([]byte, error) {
	s = strings.TrimRight(s, "=")
	return b64.DecodeString(s)
}
