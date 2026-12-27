package main

import (
	"fmt"
	"sort"
	"strconv"
	"strings"
)

// parsePages turns "1-3,7" into sorted, unique page numbers, all within 1..pageCount.
func parsePages(spec string, pageCount int) ([]int, error) {
	seen := map[int]bool{}
	for _, part := range strings.Split(spec, ",") {
		part = strings.TrimSpace(part)
		if part == "" {
			return nil, fmt.Errorf("page list %q has an empty entry", spec)
		}
		firstText, lastText, isRange := strings.Cut(part, "-")
		first, err := parsePage(firstText)
		if err != nil {
			return nil, fmt.Errorf("%q is not a page or a range like 3-7", part)
		}
		last := first
		if isRange {
			if last, err = parsePage(lastText); err != nil {
				return nil, fmt.Errorf("%q is not a page or a range like 3-7", part)
			}
		}
		if last < first {
			return nil, fmt.Errorf("range %q is backwards", part)
		}
		if last > pageCount {
			return nil, fmt.Errorf("page %d does not exist: the PDF has %d page(s)", last, pageCount)
		}
		for page := first; page <= last; page++ {
			seen[page] = true
		}
	}
	pages := make([]int, 0, len(seen))
	for page := range seen {
		pages = append(pages, page)
	}
	sort.Ints(pages)
	return pages, nil
}

func parsePage(text string) (int, error) {
	text = strings.TrimSpace(text)
	for _, r := range text {
		if r < '0' || r > '9' { // Atoi alone would accept "+3"
			return 0, fmt.Errorf("not a number")
		}
	}
	page, err := strconv.Atoi(text)
	if err != nil || page < 1 {
		return 0, fmt.Errorf("not a page number")
	}
	return page, nil
}

// formatPages is the reverse of parsePages: 1,2,3,7 becomes "1-3,7".
func formatPages(pages []int) string {
	var parts []string
	for i := 0; i < len(pages); {
		j := i
		for j+1 < len(pages) && pages[j+1] == pages[j]+1 {
			j++
		}
		if i == j {
			parts = append(parts, strconv.Itoa(pages[i]))
		} else {
			parts = append(parts, fmt.Sprintf("%d-%d", pages[i], pages[j]))
		}
		i = j + 1
	}
	return strings.Join(parts, ",")
}
