# Voxely – build targets. Everything ends up in one static binary.
#
#   make            frontend + binary for this machine (bin/voxely)
#   make dev        local development (scripts/dev.sh)
#   make test       Go tests (integration test needs VOXELY_TEST_DATABASE_URL)
#   make test-web   frontend tests in Node (encryption, audio helpers)
#   make test-e2e   whole calls in real browsers (Chrome, LiveKit; VOXELY_E2E_DATABASE_URL)
#   make check      vet + staticcheck + govulncheck + typecheck
#   make release    linux amd64/arm64 binaries + SHA256SUMS in bin/
#   make tools      pinned esbuild + tailwindcss into .tools/bin (linux-x64)

SHELL   := /bin/sh
VERSION ?= $(shell git describe --tags --always --dirty 2>/dev/null || echo dev)
LDFLAGS := -s -w -X main.version=$(VERSION)
GOFLAGS := -trimpath -buildvcs=false
export PATH := $(CURDIR)/.tools/bin:$(PATH)

include deploy/versions.env

.PHONY: all web build dev test test-web test-e2e check typecheck release tools clean

all: build

web:
	./web/build.sh prod

build: web
	CGO_ENABLED=0 go build $(GOFLAGS) -ldflags '$(LDFLAGS)' -o bin/voxely ./cmd/voxely

dev:
	./scripts/dev.sh

test:
	go test -race ./...

test-web: web
	./web/tests/run.sh

test-e2e: build
	./web/tests/e2e/run.sh

typecheck:
	cd web && tsc --noEmit -p tsconfig.json

check: typecheck
	go vet ./...
	go run honnef.co/go/tools/cmd/staticcheck@$(STATICCHECK_VERSION) ./...
	go run golang.org/x/vuln/cmd/govulncheck@$(GOVULNCHECK_VERSION) ./...

release: web
	@mkdir -p bin
	for arch in amd64 arm64; do \
	  CGO_ENABLED=0 GOOS=linux GOARCH=$$arch go build $(GOFLAGS) -ldflags '$(LDFLAGS)' \
	    -o bin/voxely-linux-$$arch ./cmd/voxely || exit 1; \
	done
	cd bin && sha256sum voxely-linux-amd64 voxely-linux-arm64 > SHA256SUMS 2>/dev/null \
	  || shasum -a 256 voxely-linux-amd64 voxely-linux-arm64 > SHA256SUMS

tools:
	./scripts/install-tools.sh

clean:
	rm -rf bin .dev web/dist/assets web/dist/vendor web/dist/*.html
