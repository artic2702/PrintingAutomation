package main

import (
	"context"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"time"
)

// Exit codes from https://www.sumatrapdfreader.org/docs/Printing
// Version 3.6.1 returns only 1, whatever went wrong.
var sumatraErrors = map[int]string{
	1: "the file, the printer or its driver has a problem",
	2: "it could not open the file",
	3: "the document does not allow printing",
	4: "the printer does not exist",
	5: "the printer driver or device failed",
	6: "printing is disabled by a policy on this computer",
}

// sumatraArgs builds the argument list. outputFile is empty for normal printing.
func sumatraArgs(j job, pdf, outputFile string) []string {
	colour, sides := "monochrome", "simplex"
	if j.colour {
		colour = "color"
	}
	if j.duplex {
		sides = "duplexlong"
	}
	settings := []string{
		formatPages(j.pages), colour, sides, fmt.Sprintf("%dx", j.copies), "collate",
		"ignore-pdf-print-settings", // the PDF must not change copies or sides
	}
	if j.paper != "" {
		settings = append(settings, "paper="+j.paper)
		// The files are nearly always A4. Without fit, they stay small on A3.
		if j.paper != "A4" {
			settings = append(settings, "fit")
		}
	}
	if outputFile != "" {
		settings = append(settings, "output="+outputFile)
	}
	return []string{"-print-to", j.printer.Name, "-print-settings", strings.Join(settings, ","), "-silent", pdf}
}

// outputPath names the file for one job when printing to files.
func outputPath(dir string, number int) (string, error) {
	if dir == "" {
		return "", nil
	}
	if strings.Contains(dir, ",") {
		return "", fmt.Errorf("the output folder must not contain a comma")
	}
	return filepath.Join(dir, fmt.Sprintf("job-%03d.pdf", number)), nil
}

func runSumatra(path string, args []string) error {
	// Far longer than handing over a big document takes. It ends a hidden or stuck dialog.
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Minute)
	defer cancel()
	err := exec.CommandContext(ctx, path, args...).Run()
	if ctx.Err() != nil {
		return errors.New("SumatraPDF did not finish within 10 minutes")
	}
	var exit *exec.ExitError
	if errors.As(err, &exit) {
		reason, known := sumatraErrors[exit.ExitCode()]
		if !known {
			reason = "unknown reason"
		}
		return fmt.Errorf("SumatraPDF failed with code %d: %s", exit.ExitCode(), reason)
	}
	return err
}

// waitForFile waits until Windows has finished writing a printed file.
// SumatraPDF exits as soon as Windows accepts the job, which is earlier. A long
// document takes minutes, so it gives up only when the file stops growing.
func waitForFile(path string, wantPages int, quiet time.Duration) error {
	size, grew := int64(-1), time.Now()
	for {
		var now int64
		if info, err := os.Stat(path); err == nil {
			now = info.Size()
		}
		if now != size {
			size, grew = now, time.Now()
		} else {
			pages, err := countPages(path)
			if err == nil && pages == wantPages {
				return nil
			}
			if time.Since(grew) > quiet {
				return fmt.Errorf("the printed file %s was not finished: %d of %d page(s), %v", path, pages, wantPages, err)
			}
		}
		time.Sleep(200 * time.Millisecond)
	}
}
