package main

import (
	"context"
	"math"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/pdfcpu/pdfcpu/pkg/api"
	"github.com/pdfcpu/pdfcpu/pkg/pdfcpu/types"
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

	// Every size comes out as that size, and Windows says that the printer has it.
	installed, err := listPrinters()
	if err != nil {
		t.Fatal(err)
	}
	for _, p := range installed {
		if p.Name != virtual.Name {
			continue
		}
		for size, want := range map[string]types.Dim{"A3": {Width: 842, Height: 1191}, "A4": {Width: 595, Height: 842}, "A5": {Width: 420, Height: 595}, "Letter": {Width: 612, Height: 792}, "Legal": {Width: 612, Height: 1008}} {
			if !hasPaper(p, size) {
				t.Errorf("%s should have %s", p.Name, size)
			}
			path := filepath.Join(out, size+".pdf")
			if err := runSumatra(sumatra, sumatraArgs(job{printer: virtual, pages: []int{1}, copies: 1, paper: size}, pdf, path)); err != nil {
				t.Fatal(err)
			}
			if err := waitForFile(path, 1, time.Minute); err != nil {
				t.Fatal(err)
			}
			dims, err := api.PageDimsFile(context.Background(), path)
			if err != nil || math.Abs(dims[0].Width-want.Width) > 2 || math.Abs(dims[0].Height-want.Height) > 2 {
				t.Errorf("%s: %v, %v; want %v", size, dims, err, want)
			}
		}
	}

	bad := sumatraArgs(job{printer: printer{Name: "No such printer"}, pages: []int{1}, copies: 1}, pdf, "")
	if err := runSumatra(sumatra, bad); err == nil {
		t.Error("a missing printer must be reported as a failure")
	} else {
		t.Log("missing printer:", err)
	}
}

// A long document takes longer to write than the quiet time. Only a file that
// stops growing is a failed print.
func TestWaitForFile(t *testing.T) {
	const quiet = time.Second
	dir := t.TempDir()
	whole, slow, stuck := filepath.Join(dir, "whole.pdf"), filepath.Join(dir, "slow.pdf"), filepath.Join(dir, "stuck.pdf")
	samplePDF(t, whole, 10)
	data, err := os.ReadFile(whole)
	if err != nil {
		t.Fatal(err)
	}
	wrote := make(chan error, 1)
	go func() {
		f, err := os.Create(slow)
		for i := 0; i < 8 && err == nil; i++ {
			_, err = f.Write(data[len(data)*i/8 : len(data)*(i+1)/8])
			time.Sleep(400 * time.Millisecond)
		}
		f.Close()
		wrote <- err
	}()
	start := time.Now()
	if err := waitForFile(slow, 10, quiet); err != nil {
		t.Error("a file that is still growing must not fail:", err)
	}
	if err := <-wrote; err != nil {
		t.Fatal(err)
	}
	if time.Since(start) < 2*quiet {
		t.Error("the test file was written too fast to prove anything")
	}
	if err := os.WriteFile(stuck, data[:len(data)/2], 0o600); err != nil {
		t.Fatal(err)
	}
	for _, path := range []string{stuck, filepath.Join(dir, "missing.pdf")} {
		if err := waitForFile(path, 10, quiet); err == nil {
			t.Errorf("%s must be reported as not finished", filepath.Base(path))
		}
	}
}
