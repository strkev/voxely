// Package web embeds the built frontend (web/dist) into the Go binary.
// Run `make web` before `go build` so that dist/ is up to date.
package web

import "embed"

//go:embed all:dist
var Dist embed.FS
