package main

import (
	"os"
	"path/filepath"
	"testing"
)

// TestRealSumatra runs only when PRINT_AGENT_SUMATRA holds the path of
// SumatraPDF.exe. It prints to files through Microsoft Print to PDF, never paper.
// Set PRINT_AGENT_KEEP to a folder to keep the results for a look.
func TestRealSumatra(t *testing.T) {
	sumatra := os.Getenv("PRINT_AGENT_SUMATRA")
	if sumatra == "" {
		t.Skip("PRINT_AGENT_SUMATRA is not set")
	}
	dir := os.Getenv("PRINT_AGENT_KEEP")
	if dir == "" {
		dir = t.TempDir()
	}
	pdf, cfgPath := filepath.Join(dir, "sample file.pdf"), filepath.Join(dir, "config.json")
	samplePDF(t, pdf, 10)
	virtual := printer{Name: "Microsoft Print to PDF"}
	if err := saveConfig(cfgPath, config{BlackAndWhite: virtual, Colour: virtual, SumatraPath: sumatra}); err != nil {
		t.Fatal(err)
	}
	a := app{out: os.Stdout, printers: listPrinters, sumatra: runSumatra}
	out := filepath.Join(dir, "out")
	if err := a.run([]string{"print", pdf, "--config", cfgPath, "--colour", "3,7-8", "--output-dir", out}); err != nil {
		t.Fatal(err)
	}
	for i, want := range []int{2, 1, 3, 2, 2} {
		path, _ := outputPath(out, i+1)
		if got, err := countPages(path); err != nil || got != want {
			t.Errorf("job %d: %d pages, %v; want %d", i+1, got, err, want)
		}
	}

	bad := sumatraArgs(job{printer: printer{Name: "No such printer"}, pages: []int{1}, copies: 1}, pdf, "")
	if err := runSumatra(sumatra, bad); err == nil {
		t.Error("a missing printer must be reported as a failure")
	} else {
		t.Log("missing printer:", err)
	}
}
