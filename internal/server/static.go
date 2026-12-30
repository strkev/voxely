package server

import (
	"bytes"
	"crypto/sha256"
	"crypto/sha512"
	"encoding/base64"
	"encoding/hex"
	"io"
	"io/fs"
	"mime"
	"net/http"
	"path"
	"strconv"
	"strings"
	"sync"
)

// SPA routes that are rendered client-side and therefore return index.html.
var spaRoutes = []string{"/", "/login", "/register", "/dashboard", "/admin", "/guest", "/reset"}

func isSPARoute(p string) bool {
	for _, r := range spaRoutes {
		if p == r {
			return true
		}
	}
	return strings.HasPrefix(p, "/room/") && strings.Count(p, "/") == 2
}

func readFile(fsys http.FileSystem, name string) ([]byte, error) {
	f, err := fsys.Open(name)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	return io.ReadAll(f)
}

// renderIndex injects cache-busting versions and Subresource Integrity hashes
// for the entry bundle into index.html.
func renderIndex(fsys http.FileSystem) ([]byte, error) {
	tpl, err := readFile(fsys, "/index.html")
	if err != nil {
		return nil, err
	}
	out := tpl
	for _, asset := range []struct{ placeholder, file string }{
		{"{{APP_JS}}", "/assets/app.js"},
		{"{{APP_CSS}}", "/assets/app.css"},
	} {
		data, err := readFile(fsys, asset.file)
		if err != nil {
			return nil, err
		}
		v := sha256.Sum256(data)
		sri := sha512.Sum384(data)
		attr := asset.file + "?v=" + hex.EncodeToString(v[:8]) +
			`" integrity="sha384-` + base64.StdEncoding.EncodeToString(sri[:])
		out = bytes.ReplaceAll(out, []byte(asset.placeholder), []byte(attr))
	}
	return out, nil
}

func (s *Server) staticHandler() http.Handler {
	files := http.FileServer(s.web)
	var (
		once     sync.Once
		index    []byte
		indexErr error
	)
	getIndex := func() ([]byte, error) {
		if s.cfg.WebDir != "" { // development: always fresh
			return renderIndex(s.web)
		}
		once.Do(func() { index, indexErr = renderIndex(s.web) })
		return index, indexErr
	}

	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet && r.Method != http.MethodHead {
			w.Header().Set("Allow", "GET, HEAD")
			http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
			return
		}
		p := path.Clean(r.URL.Path)
		if isSPARoute(p) {
			html, err := getIndex()
			if err != nil {
				http.Error(w, "frontend not built – run `make web`", http.StatusInternalServerError)
				return
			}
			w.Header().Set("Content-Type", "text/html; charset=utf-8")
			w.Header().Set("Cache-Control", "no-cache")
			_, _ = w.Write(html)
			return
		}
		if p == "/index.html" {
			http.Redirect(w, r, "/", http.StatusMovedPermanently)
			return
		}

		// Do not serve directory listings.
		if f, err := s.web.Open(p); err == nil {
			st, err := f.Stat()
			f.Close()
			if err != nil || st.IsDir() {
				http.NotFound(w, r)
				return
			}
		} else {
			http.NotFound(w, r)
			return
		}

		switch {
		case s.cfg.WebDir != "":
			w.Header().Set("Cache-Control", "no-cache")
		case strings.HasPrefix(p, "/assets/") || strings.HasPrefix(p, "/vendor/") || strings.HasPrefix(p, "/fonts/"):
			// Content-hashed chunk names or ?v= cache busting.
			w.Header().Set("Cache-Control", "public, max-age=31536000, immutable")
		case p == "/sw.js":
			w.Header().Set("Cache-Control", "no-cache")
		default:
			w.Header().Set("Cache-Control", "public, max-age=3600")
		}
		if strings.HasSuffix(p, ".wasm") {
			w.Header().Set("Content-Type", "application/wasm")
		}
		// Pre-compressed variant from the build (web/build.sh), if the client accepts gzip.
		if s.cfg.WebDir == "" && acceptsGzip(r) {
			if f, err := s.web.Open(p + ".gz"); err == nil {
				defer f.Close()
				if st, err := f.Stat(); err == nil && !st.IsDir() {
					h := w.Header()
					if h.Get("Content-Type") == "" {
						if ct := mime.TypeByExtension(path.Ext(p)); ct != "" {
							h.Set("Content-Type", ct)
						} else {
							h.Set("Content-Type", "application/octet-stream")
						}
					}
					h.Set("Content-Encoding", "gzip")
					h.Add("Vary", "Accept-Encoding")
					http.ServeContent(w, r, p, st.ModTime(), f)
					return
				}
			}
		}
		w.Header().Add("Vary", "Accept-Encoding")
		files.ServeHTTP(w, r)
	})
}

func acceptsGzip(r *http.Request) bool {
	for _, part := range strings.Split(r.Header.Get("Accept-Encoding"), ",") {
		enc, params, _ := strings.Cut(part, ";")
		if !strings.EqualFold(strings.TrimSpace(enc), "gzip") {
			continue
		}
		if v, ok := strings.CutPrefix(strings.ReplaceAll(params, " ", ""), "q="); ok {
			q, err := strconv.ParseFloat(v, 64)
			return err == nil && q > 0
		}
		return true
	}
	return false
}

// SubFS is a small helper for embedding.
func SubFS(fsys fs.FS, dir string) (http.FileSystem, error) {
	sub, err := fs.Sub(fsys, dir)
	if err != nil {
		return nil, err
	}
	return http.FS(sub), nil
}
