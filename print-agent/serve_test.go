package main

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestTestModeIsDefault(t *testing.T) {
	for mode, want := range map[string]bool{"": true, "test": true, "real": false} {
		if got, err := isTestMode(mode); err != nil || got != want {
			t.Errorf("%q: %v, %v", mode, got, err)
		}
	}
	if test, err := isTestMode("REAL"); err == nil || !test {
		t.Error("an unclear mode must be refused")
	}
}

func TestReadEnv(t *testing.T) {
	path := filepath.Join(t.TempDir(), ".env")
	os.WriteFile(path, []byte("\ufeff# note\r\nAGENT_TOKEN=a=b\r\n PRINT_MODE = test \r\n"), 0o600)
	env, err := readEnv(path)
	if err != nil || env["AGENT_TOKEN"] != "a=b" || env["PRINT_MODE"] != "test" || len(env) != 2 {
		t.Errorf("%q, %v", env, err)
	}
}

func TestWorker(t *testing.T) {
	pdf := filepath.Join(t.TempDir(), "s.pdf")
	samplePDF(t, pdf, 4)
	tests := []struct {
		name, colourPrinter string
		paper               string
		testMode            bool
		wantPrinter         string
		wantProblem         string
	}{
		{"test mode never uses the chosen printer", "COL", "", true, testPrinter, ""},
		{"real mode uses the chosen printer", "COL", "", false, "COL", ""},
		{"missing printer", "Gone", "", true, "", "was not found"},
		{"bigger paper", "COL", "A3", false, "COL", ""},
		{"the chosen printer has no such paper", "COL", "Legal", true, "", "cannot print on Legal"},
		{"unknown paper", "COL", "A3,output=x", true, "", "does not know the paper size"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			var problem *string
			reported := false
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if r.Header.Get("Authorization") != "Bearer secret" {
					t.Error("no token")
				}
				switch r.URL.Path {
				case "/api/agent/claim":
					json.NewEncoder(w).Encode(map[string]any{"job": serverJob{ID: 5, OrderID: 9, Pages: "1-3", ColourPages: "2", Copies: 1, Paper: tt.paper,
						BlackAndWhite: printer{Name: "BW"}, Colour: printer{Name: tt.colourPrinter}}})
				case "/api/agent/jobs/5/file":
					http.ServeFile(w, r, pdf)
				case "/api/agent/jobs/5/result":
					var body struct{ Problem *string }
					json.NewDecoder(r.Body).Decode(&body)
					problem, reported = body.Problem, true
				}
			}))
			defer server.Close()
			a, _, sent := testApp("")
			a.printers = func() ([]installedPrinter, error) {
				return []installedPrinter{{Name: "BW"}, {Name: "COL"}, {Name: testPrinter}}, nil
			}
			a.hasPaper = func(p installedPrinter, size string) bool { return size == "A3" }
			record := a.sumatra
			a.sumatra = func(path string, args []string) error {
				// Stand in for Microsoft Print to PDF: create the file it would save.
				for _, setting := range strings.Split(args[3], ",") {
					if file, ok := strings.CutPrefix(setting, "output="); ok {
						samplePDF(t, file, 1)
					}
				}
				return record(path, args)
			}
			w := worker{app: a, client: server.Client(), url: server.URL, token: "secret", testMode: tt.testMode, outputDir: t.TempDir()}
			if worked, err := w.next(); err != nil || !worked || !reported {
				t.Fatalf("worked %v, reported %v, err %v", worked, reported, err)
			}
			if tt.wantProblem != "" {
				if problem == nil || !strings.Contains(*problem, tt.wantProblem) || len(*sent) != 0 {
					t.Errorf("problem %v, sent %q", problem, *sent)
				}
				return
			}
			if problem != nil || len(*sent) != 3 {
				t.Fatalf("problem %v, sent %q", problem, *sent)
			}
			for _, args := range *sent {
				if args[1] != tt.wantPrinter || strings.Contains(args[3], "output=") != tt.testMode {
					t.Errorf("sent %q", args)
				}
				if strings.Contains(args[3], ",paper=A3,fit") != (tt.paper == "A3") || strings.Contains(args[3], "paper=") != (tt.paper != "") {
					t.Errorf("paper %q: sent %q", tt.paper, args)
				}
			}
		})
	}
}
