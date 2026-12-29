// Command print-agent prints PDFs on a shop's black-and-white and colour printers.
package main

import (
	"errors"
	"flag"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"
	"text/tabwriter"
	"time"
)

const usage = `Usage:
  print-agent printers
  print-agent setup [--sumatra PATH] [--config FILE]
  print-agent print FILE.pdf [--pages 1-10] [--colour 3,7-8] [--copies 1]
                    [--sides single|double] [--split] [--dry-run]
                    [--output-dir FOLDER] [--config FILE]
  print-agent serve --sumatra PATH [--env .env] [--url http://localhost:8090]
                    [--output-dir FOLDER]
`

type app struct {
	in       io.Reader
	out      io.Writer
	printers func() ([]installedPrinter, error)
	sumatra  func(path string, args []string) error
	hasPaper func(p installedPrinter, size string) bool
}

func main() {
	a := app{in: os.Stdin, out: os.Stdout, printers: listPrinters, sumatra: runSumatra, hasPaper: hasPaper}
	err := a.run(os.Args[1:])
	if err != nil && !errors.Is(err, flag.ErrHelp) {
		fmt.Fprintln(os.Stderr, "Error:", err)
		os.Exit(1)
	}
}

func (a app) run(args []string) error {
	if len(args) == 0 {
		fmt.Fprint(a.out, usage)
		return fmt.Errorf("choose a command")
	}
	switch args[0] {
	case "printers":
		return a.showPrinters(args[1:])
	case "setup":
		return a.setup(args[1:])
	case "print":
		return a.print(args[1:])
	case "serve":
		return a.serve(args[1:])
	case "help", "-h", "--help":
		fmt.Fprint(a.out, usage)
		return nil
	}
	return fmt.Errorf("unknown command %q", args[0])
}

func (a app) flags(name string) *flag.FlagSet {
	fs := flag.NewFlagSet(name, flag.ContinueOnError)
	fs.SetOutput(a.out)
	return fs
}

// parseArgs allows options before and after the file name.
func parseArgs(fs *flag.FlagSet, args []string) ([]string, error) {
	var positional []string
	for {
		if err := fs.Parse(args); err != nil {
			return nil, err
		}
		if fs.NArg() == 0 {
			return positional, nil
		}
		positional = append(positional, fs.Arg(0))
		args = fs.Args()[1:]
	}
}

func defaultConfigPath() string {
	exe, err := os.Executable()
	if err != nil {
		return "config.json"
	}
	return filepath.Join(filepath.Dir(exe), "config.json")
}

func (a app) showPrinters(args []string) error {
	if len(args) > 0 {
		return fmt.Errorf("printers takes no options")
	}
	installed, err := a.printers()
	if err != nil {
		return err
	}
	w := tabwriter.NewWriter(a.out, 0, 0, 2, ' ', 0)
	fmt.Fprintln(w, "NAME\tDRIVER\tPORT\tCOLOUR\tTWO-SIDED\tSTATUS")
	for _, p := range installed {
		fmt.Fprintf(w, "%s\t%s\t%s\t%s\t%s\t%s\n", p.Name, p.Driver, p.Port, p.Colour, p.TwoSided, p.Status)
	}
	if err := w.Flush(); err != nil {
		return err
	}
	fmt.Fprintln(a.out, "Colour and two-sided are what Windows reports. Check them with a real print.")
	return nil
}

func (a app) print(args []string) error {
	fs := a.flags("print")
	pagesText := fs.String("pages", "", "pages to print, such as 1-10 (default: all)")
	colourText := fs.String("colour", "", "pages to print in colour, such as 3,7-8 (default: none)")
	copies := fs.Int("copies", 1, "number of copies")
	sides := fs.String("sides", "single", "single or double")
	split := fs.Bool("split", false, "send black-and-white sheets to the black-and-white printer")
	dryRun := fs.Bool("dry-run", false, "show the jobs without printing")
	outputDir := fs.String("output-dir", "", "save each job as a file here (only for printers such as Microsoft Print to PDF)")
	configPath := fs.String("config", defaultConfigPath(), "setup file")
	files, err := parseArgs(fs, args)
	if err != nil {
		return err
	}
	if len(files) != 1 {
		return fmt.Errorf("give exactly one PDF file")
	}
	if *sides != "single" && *sides != "double" {
		return fmt.Errorf("sides must be single or double, not %q", *sides)
	}
	cfg, err := loadConfig(*configPath)
	if err != nil {
		return err
	}
	pdf, err := filepath.Abs(files[0])
	if err != nil {
		return err
	}
	pageCount, err := countPages(pdf)
	if err != nil {
		return err
	}
	req := request{copies: *copies, duplex: *sides == "double", split: *split}
	if *pagesText == "" {
		*pagesText = fmt.Sprintf("1-%d", pageCount)
	}
	if req.pages, err = parsePages(*pagesText, pageCount); err != nil {
		return err
	}
	if *colourText != "" {
		if req.colour, err = parsePages(*colourText, pageCount); err != nil {
			return err
		}
	}
	p, err := makePlan(cfg, req)
	if err != nil {
		return err
	}
	if *outputDir != "" {
		if *outputDir, err = filepath.Abs(*outputDir); err != nil {
			return err
		}
	}
	commands := make([][]string, len(p.jobs))
	for i, j := range p.jobs {
		output, err := outputPath(*outputDir, i+1)
		if err != nil {
			return err
		}
		commands[i] = sumatraArgs(j, pdf, output)
	}

	for i, j := range p.jobs {
		fmt.Fprintf(a.out, "Job %d of %d: %s\n", i+1, len(p.jobs), describeJob(j))
		if *dryRun {
			fmt.Fprintf(a.out, "  %q %q\n", cfg.SumatraPath, commands[i])
		}
	}
	for _, warning := range p.warnings {
		fmt.Fprintln(a.out, "Note:", warning)
	}
	if *dryRun {
		fmt.Fprintln(a.out, "Dry run: nothing was printed.")
		return nil
	}

	if err := a.checkInstalled(p.jobs); err != nil {
		return err
	}
	if err := a.sendJobs(cfg.SumatraPath, pdf, p.jobs, *outputDir); err != nil {
		return err
	}
	if *outputDir != "" {
		fmt.Fprintf(a.out, "%d file(s) saved in %s\n", len(p.jobs), *outputDir)
		return nil
	}
	// SumatraPDF only knows that Windows accepted the job.
	fmt.Fprintf(a.out, "%d job(s) sent to Windows. Check that the paper comes out.\n", len(p.jobs))
	return nil
}

// sendJobs prints the jobs in order and stops at the first failure. With an
// output folder it saves files there and waits until they are complete.
func (a app) sendJobs(sumatraPath, pdf string, jobs []job, outputDir string) error {
	outputs := make([]string, len(jobs))
	for i := range jobs {
		var err error
		if outputs[i], err = outputPath(outputDir, i+1); err != nil {
			return err
		}
		if outputs[i] == "" {
			continue
		}
		// An old file must not be mistaken for this job's result.
		if _, err := os.Stat(outputs[i]); err == nil {
			return fmt.Errorf("%s already exists: use an empty output folder", outputs[i])
		}
	}
	if outputDir != "" {
		if err := os.MkdirAll(outputDir, 0o700); err != nil {
			return err
		}
	}
	for i, j := range jobs {
		if err := a.sumatra(sumatraPath, sumatraArgs(j, pdf, outputs[i])); err != nil {
			return fmt.Errorf("part %d of %d was not printed: %w. Parts already sent: %d. Check the paper tray before printing again", i+1, len(jobs), err, i)
		}
	}
	for i, j := range jobs {
		if outputs[i] == "" {
			continue
		}
		if err := waitForFile(outputs[i], len(j.pages)*j.copies, 2*time.Minute); err != nil {
			return err
		}
	}
	return nil
}

func describeJob(j job) string {
	colour, sides := "black and white", "one-sided"
	if j.colour {
		colour = "colour"
	}
	if j.duplex {
		sides = "two-sided"
	}
	return fmt.Sprintf("pages %s, %s, %s, %d copy(ies), on %q", formatPages(j.pages), colour, sides, j.copies, j.printer.Name)
}

func (a app) checkInstalled(jobs []job) error {
	installed, err := a.printers()
	if err != nil {
		return err
	}
	byName := map[string]installedPrinter{}
	for _, p := range installed {
		byName[strings.ToLower(p.Name)] = p
	}
	for _, j := range jobs {
		p, found := byName[strings.ToLower(j.printer.Name)]
		if !found {
			return fmt.Errorf("printer %q was not found on this computer: choose the printer again", j.printer.Name)
		}
		// Some drivers use another size without a word, so this is checked before anything prints.
		if j.paper != "" && !a.hasPaper(p, j.paper) {
			return fmt.Errorf("the printer %q cannot print on %s, or Windows does not know that it can. Nothing was printed", j.printer.Name, j.paper)
		}
	}
	return nil
}
