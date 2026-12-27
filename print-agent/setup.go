package main

import (
	"bufio"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strconv"
	"strings"
)

func (a app) setup(args []string) error {
	fs := a.flags("setup")
	configPath := fs.String("config", defaultConfigPath(), "setup file to write")
	sumatra := fs.String("sumatra", "", "full path of SumatraPDF.exe")
	if extra, err := parseArgs(fs, args); err != nil {
		return err
	} else if len(extra) > 0 {
		return fmt.Errorf("unexpected argument %q", extra[0])
	}
	installed, err := a.printers()
	if err != nil {
		return err
	}
	if len(installed) == 0 {
		return fmt.Errorf("Windows has no printers installed")
	}
	in := bufio.NewReader(a.in)

	path := *sumatra
	if path == "" {
		if path, err = a.ask(in, "Full path of SumatraPDF.exe: "); err != nil {
			return err
		}
	}
	if path, err = filepath.Abs(strings.Trim(path, `"`)); err != nil {
		return err
	}
	if info, err := os.Stat(path); err != nil || info.IsDir() {
		return fmt.Errorf("SumatraPDF was not found at %s", path)
	}

	fmt.Fprintln(a.out, "Printers on this computer:")
	for i, p := range installed {
		fmt.Fprintf(a.out, "  %d. %s (Windows says: colour %s, two-sided %s)\n", i+1, p.Name, p.Colour, p.TwoSided)
	}
	cfg := config{SumatraPath: path}
	if cfg.BlackAndWhite, err = a.choosePrinter(in, installed, "BLACK AND WHITE"); err != nil {
		return err
	}
	if cfg.Colour, err = a.choosePrinter(in, installed, "COLOUR"); err != nil {
		return err
	}
	inColour, err := a.confirm(in, fmt.Sprintf("Have you seen %q print in colour?", cfg.Colour.Name))
	if err != nil {
		return err
	}
	if !inColour {
		return fmt.Errorf("nothing saved: choose a colour printer that you know prints in colour")
	}
	fmt.Fprintf(a.out, "Black and white: %s\nColour: %s\n", describe(cfg.BlackAndWhite), describe(cfg.Colour))
	save, err := a.confirm(in, "Save this?")
	if err != nil {
		return err
	}
	if !save {
		return fmt.Errorf("nothing saved")
	}
	if err := saveConfig(*configPath, cfg); err != nil {
		return err
	}
	fmt.Fprintln(a.out, "Saved to", *configPath)
	return nil
}

func describe(p printer) string {
	if p.TwoSided {
		return p.Name + " (two-sided)"
	}
	return p.Name + " (one-sided only)"
}

func (a app) choosePrinter(in *bufio.Reader, installed []installedPrinter, use string) (printer, error) {
	answer, err := a.ask(in, fmt.Sprintf("Number of the printer for %s: ", use))
	if err != nil {
		return printer{}, err
	}
	n, err := strconv.Atoi(answer)
	if err != nil || n < 1 || n > len(installed) {
		return printer{}, fmt.Errorf("%q is not a number from 1 to %d; nothing saved", answer, len(installed))
	}
	chosen := printer{Name: installed[n-1].Name}
	chosen.TwoSided, err = a.confirm(in, fmt.Sprintf("Does %q print on both sides by itself?", chosen.Name))
	return chosen, err
}

func (a app) confirm(in *bufio.Reader, question string) (bool, error) {
	answer, err := a.ask(in, question+" (yes/no): ")
	if err != nil {
		return false, err
	}
	switch strings.ToLower(answer) {
	case "y", "yes":
		return true, nil
	case "n", "no":
		return false, nil
	}
	return false, fmt.Errorf("please answer yes or no; nothing saved")
}

func (a app) ask(in *bufio.Reader, question string) (string, error) {
	fmt.Fprint(a.out, question)
	line, err := in.ReadString('\n')
	if err != nil && !(err == io.EOF && line != "") {
		return "", fmt.Errorf("setup was not finished; nothing saved")
	}
	return strings.TrimSpace(line), nil
}
