package main

import (
	"context"
	"fmt"
	"path/filepath"
	"strings"

	"github.com/pdfcpu/pdfcpu/pkg/api"
)

func countPages(path string) (int, error) {
	if !strings.EqualFold(filepath.Ext(path), ".pdf") {
		return 0, fmt.Errorf("only PDF files can be printed, not %s", filepath.Base(path))
	}
	api.DisableConfigDir() // do not write pdfcpu settings to the user's profile
	count, err := api.PageCountFile(context.Background(), path)
	if err != nil {
		return 0, fmt.Errorf("cannot read %s as a PDF: %w", filepath.Base(path), err)
	}
	if count < 1 {
		return 0, fmt.Errorf("%s has no pages", filepath.Base(path))
	}
	return count, nil
}
