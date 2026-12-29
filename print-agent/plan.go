package main

import "fmt"

// maxCopies catches typing slips such as 100 instead of 10.
const maxCopies = 99

type request struct {
	pages  []int // sorted
	colour []int // sorted, must be part of pages
	copies int
	duplex bool
	paper  string // such as "A3"; empty leaves it to the printer, as for normal A4
	split  bool   // send colour sheets and black-and-white sheets to different printers
}

// job is one run of SumatraPDF. Colour is a property of a whole job, because
// SumatraPDF has no per-page colour setting.
type job struct {
	printer printer
	pages   []int
	colour  bool
	copies  int
	duplex  bool
	paper   string
}

type plan struct {
	jobs     []job
	warnings []string
}

// makePlan decides which jobs to send, in order.
//
// The unit is a sheet, not a page: both sides of a sheet must be in the same
// job. A two-sided sheet holding any colour page is therefore a colour sheet.
func makePlan(cfg config, req request) (plan, error) {
	if len(req.pages) == 0 {
		return plan{}, fmt.Errorf("no pages to print")
	}
	if req.copies < 1 || req.copies > maxCopies {
		return plan{}, fmt.Errorf("copies must be from 1 to %d", maxCopies)
	}
	selected := map[int]bool{}
	for _, page := range req.pages {
		selected[page] = true
	}
	isColour := map[int]bool{}
	for _, page := range req.colour {
		if !selected[page] {
			return plan{}, fmt.Errorf("colour page %d is not one of the pages to print", page)
		}
		isColour[page] = true
	}

	perSheet := 1
	if req.duplex {
		perSheet = 2
	}
	bwPrinter := cfg.BlackAndWhite
	if len(req.colour) > 0 && !req.split {
		bwPrinter = cfg.Colour // keep the whole document on one printer
	}

	// Each run is a stretch of neighbouring sheets of the same kind.
	var runs []job
	var forced []int // black-and-white pages sharing a sheet with a colour page
	for i := 0; i < len(req.pages); i += perSheet {
		sheet := req.pages[i:min(i+perSheet, len(req.pages))]
		colour := false
		for _, page := range sheet {
			colour = colour || isColour[page]
		}
		for _, page := range sheet {
			if colour && !isColour[page] {
				forced = append(forced, page)
			}
		}
		target := bwPrinter
		if colour {
			target = cfg.Colour
		}
		if n := len(runs); n > 0 && runs[n-1].colour == colour {
			runs[n-1].pages = append(runs[n-1].pages, sheet...)
		} else {
			runs = append(runs, job{printer: target, pages: append([]int(nil), sheet...), colour: colour, duplex: req.duplex, paper: req.paper})
		}
	}

	var p plan
	if req.split && len(runs) > 1 {
		// Order between two printers cannot be kept, so use one job for each.
		bw, colour := job{}, job{}
		for _, r := range runs {
			target := &bw
			if r.colour {
				target = &colour
			}
			r.pages = append(target.pages, r.pages...)
			*target = r
		}
		for _, j := range []job{bw, colour} {
			p.jobs = append(p.jobs, repeat([]job{j}, req.copies)...)
		}
		p.warnings = append(p.warnings, "Split across two printers: the sheets must be put back in order by hand.")
	} else {
		p.jobs = repeat(runs, req.copies)
	}

	for _, j := range p.jobs {
		if j.duplex && len(j.pages) > 1 && !j.printer.TwoSided {
			return plan{}, fmt.Errorf("printer %q is not set up for two-sided printing; use one-sided or run setup again", j.printer.Name)
		}
	}
	if len(forced) > 0 {
		p.warnings = append(p.warnings, fmt.Sprintf(
			"Page(s) %s share a sheet with a colour page, so they are printed in colour mode too. Any colour in them will show.", formatPages(forced)))
	}
	if len(p.jobs) > 1 && !req.split {
		p.warnings = append(p.warnings, fmt.Sprintf(
			"This is sent as %d separate jobs. Do not send other work to this printer until all have printed, or it may land in between.", len(p.jobs)))
	}
	return p, nil
}

// repeat makes the copies. A single job lets the printer make collated copies.
// Otherwise the whole sequence is sent again for each copy: several jobs would
// come out unsorted, and an odd two-sided job could start copy 2 on the back of
// copy 1's last sheet.
func repeat(jobs []job, copies int) []job {
	if len(jobs) == 1 && !(jobs[0].duplex && len(jobs[0].pages)%2 == 1) {
		one := jobs[0]
		one.copies = copies
		return []job{one}
	}
	var all []job
	for c := 0; c < copies; c++ {
		for _, j := range jobs {
			j.copies = 1
			all = append(all, j)
		}
	}
	return all
}
