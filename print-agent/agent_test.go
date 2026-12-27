package main

import (
	"bytes"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
)

var testConfig = config{
	BlackAndWhite: printer{Name: "BW", TwoSided: true},
	Colour:        printer{Name: "COL", TwoSided: true},
	SumatraPath:   `C:\tools\SumatraPDF.exe`,
}

func TestParsePages(t *testing.T) {
	good := map[string]string{
		"1": "1", "1-10": "1-10", "3,7-8": "3,7-8", " 2 , 4 - 5 ": "2,4-5", "5,1-3,2": "1-3,5", "1,2,3": "1-3",
	}
	for in, want := range good {
		pages, err := parsePages(in, 10)
		if err != nil || formatPages(pages) != want {
			t.Errorf("%q: got %q, %v; want %q", in, formatPages(pages), err, want)
		}
	}
	for _, in := range []string{"", ",", "1,", "0", "-1", "1-", "a", "+3", "5-3", "11", "9-11", "1--2", "1-2-3", "1.5", "99999999999999999999", "1-999999999"} {
		if pages, err := parsePages(in, 10); err == nil {
			t.Errorf("%q: accepted as %v", in, pages)
		}
	}
}

// planText is a short form: printer:pages:c|m:copies
func planText(p plan) string {
	var parts []string
	for _, j := range p.jobs {
		mode := "m"
		if j.colour {
			mode = "c"
		}
		parts = append(parts, fmt.Sprintf("%s:%s:%s:%d", j.printer.Name, formatPages(j.pages), mode, j.copies))
	}
	return strings.Join(parts, " ")
}

func TestMakePlan(t *testing.T) {
	tests := []struct {
		name, pages, colour string
		copies              int
		duplex, split       bool
		want                string
	}{
		{"no colour", "1-10", "", 1, false, false, "BW:1-10:m:1"},
		{"no colour, copies", "1-10", "", 3, true, false, "BW:1-10:m:3"},
		{"all colour", "1-3", "1-3", 2, false, false, "COL:1-3:c:2"},
		{"mixed keeps order", "1-10", "3,7-8", 1, false, false, "COL:1-2:m:1 COL:3:c:1 COL:4-6:m:1 COL:7-8:c:1 COL:9-10:m:1"},
		{"mixed copies stay sorted", "1-3", "2", 2, false, false, "COL:1:m:1 COL:2:c:1 COL:3:m:1 COL:1:m:1 COL:2:c:1 COL:3:m:1"},
		{"duplex keeps sheets whole", "1-10", "3,7-8", 1, true, false, "COL:1-2:m:1 COL:3-4:c:1 COL:5-6:m:1 COL:7-8:c:1 COL:9-10:m:1"},
		{"duplex sheets follow selected pages", "2-5", "3", 1, true, false, "COL:2-3:c:1 COL:4-5:m:1"},
		{"odd duplex copies start on a new sheet", "1-3", "", 2, true, false, "BW:1-3:m:1 BW:1-3:m:1"},
		{"split", "1-10", "3,7-8", 2, false, true, "BW:1-2,4-6,9-10:m:2 COL:3,7-8:c:2"},
		{"split duplex", "1-10", "3,7-8", 1, true, true, "BW:1-2,5-6,9-10:m:1 COL:3-4,7-8:c:1"},
		{"split with no colour", "1-4", "", 1, false, true, "BW:1-4:m:1"},
		{"split with all colour", "1-4", "1-4", 1, false, true, "COL:1-4:c:1"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			req := request{copies: tt.copies, duplex: tt.duplex, split: tt.split}
			req.pages, _ = parsePages(tt.pages, 10)
			if tt.colour != "" {
				req.colour, _ = parsePages(tt.colour, 10)
			}
			p, err := makePlan(testConfig, req)
			if err != nil {
				t.Fatal(err)
			}
			if got := planText(p); got != tt.want {
				t.Errorf("got  %s\nwant %s", got, tt.want)
			}
		})
	}
}

func TestMakePlanRefuses(t *testing.T) {
	oneSided := testConfig
	oneSided.BlackAndWhite.TwoSided = false
	tests := map[string]struct {
		cfg config
		req request
	}{
		"colour page not selected": {testConfig, request{pages: []int{1, 2}, colour: []int{3}, copies: 1}},
		"zero copies":              {testConfig, request{pages: []int{1}}},
		"too many copies":          {testConfig, request{pages: []int{1}, copies: maxCopies + 1}},
		"no pages":                 {testConfig, request{copies: 1}},
		"no two-sided unit":        {oneSided, request{pages: []int{1, 2}, copies: 1, duplex: true}},
	}
	for name, tt := range tests {
		if p, err := makePlan(tt.cfg, tt.req); err == nil {
			t.Errorf("%s: accepted as %s", name, planText(p))
		}
	}
}

func TestDuplexWarnsAboutForcedColour(t *testing.T) {
	p, err := makePlan(testConfig, request{pages: []int{1, 2, 3, 4}, colour: []int{3}, copies: 1, duplex: true})
	if err != nil || !strings.Contains(strings.Join(p.warnings, " "), "Page(s) 4 share a sheet") {
		t.Errorf("warnings %q, err %v", p.warnings, err)
	}
}

func TestSumatraArgs(t *testing.T) {
	j := job{printer: printer{Name: `Shop "A" & co`}, pages: []int{1, 2, 5}, colour: true, copies: 2, duplex: true}
	got := sumatraArgs(j, `C:\my files\a b.pdf`, "")
	want := []string{"-print-to", `Shop "A" & co`, "-print-settings",
		"1-2,5,color,duplexlong,2x,collate,ignore-pdf-print-settings", "-silent", `C:\my files\a b.pdf`}
	if !reflect.DeepEqual(got, want) {
		t.Errorf("got  %q\nwant %q", got, want)
	}
	if _, err := outputPath(`C:\a,b`, 1); err == nil {
		t.Error("a comma in the output folder would change the print settings")
	}
}

// samplePDF writes a small valid PDF; odd pages have a red box, even pages a blue one.
func samplePDF(t *testing.T, path string, pages int) {
	t.Helper()
	var b bytes.Buffer
	var offsets []int
	object := func(body string) {
		offsets = append(offsets, b.Len())
		fmt.Fprintf(&b, "%d 0 obj\n%s\nendobj\n", len(offsets), body)
	}
	b.WriteString("%PDF-1.4\n")
	object("<< /Type /Catalog /Pages 2 0 R >>")
	var kids []string
	for i := 0; i < pages; i++ {
		kids = append(kids, fmt.Sprintf("%d 0 R", 4+2*i))
	}
	object(fmt.Sprintf("<< /Type /Pages /Count %d /Kids [%s] >>", pages, strings.Join(kids, " ")))
	object("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>")
	for i := 1; i <= pages; i++ {
		colour := "1 0 0"
		if i%2 == 0 {
			colour = "0 0 1"
		}
		content := fmt.Sprintf("%s rg 100 500 200 100 re f 0 g BT /F1 48 Tf 100 700 Td (Page %d) Tj ET", colour, i)
		object(fmt.Sprintf("<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 3 0 R >> >> /Contents %d 0 R >>", 3+2*i))
		object(fmt.Sprintf("<< /Length %d >>\nstream\n%s\nendstream", len(content), content))
	}
	xref := b.Len()
	fmt.Fprintf(&b, "xref\n0 %d\n0000000000 65535 f \n", len(offsets)+1)
	for _, offset := range offsets {
		fmt.Fprintf(&b, "%010d 00000 n \n", offset)
	}
	fmt.Fprintf(&b, "trailer\n<< /Size %d /Root 1 0 R >>\nstartxref\n%d\n%%%%EOF\n", len(offsets)+1, xref)
	if err := os.WriteFile(path, b.Bytes(), 0o600); err != nil {
		t.Fatal(err)
	}
}

// testApp never reaches a real printer: it records what would be run.
func testApp(input string) (app, *bytes.Buffer, *[][]string) {
	var out bytes.Buffer
	var sent [][]string
	return app{
		in:  strings.NewReader(input),
		out: &out,
		printers: func() ([]installedPrinter, error) {
			return []installedPrinter{{Name: "BW", Colour: "no"}, {Name: "COL", Colour: "yes"}}, nil
		},
		sumatra: func(_ string, args []string) error { sent = append(sent, args); return nil },
	}, &out, &sent
}

func TestPrintCommand(t *testing.T) {
	dir := t.TempDir()
	pdf, cfg := filepath.Join(dir, "sample file.pdf"), filepath.Join(dir, "config.json")
	samplePDF(t, pdf, 10)
	if err := saveConfig(cfg, testConfig); err != nil {
		t.Fatal(err)
	}

	a, out, sent := testApp("")
	if err := a.run([]string{"print", pdf, "--config", cfg, "--colour", "3,7-8", "--dry-run"}); err != nil {
		t.Fatal(err)
	}
	if len(*sent) != 0 {
		t.Errorf("dry run sent %q", *sent)
	}
	if !strings.Contains(out.String(), "Job 5 of 5") || !strings.Contains(out.String(), "nothing was printed") {
		t.Errorf("unexpected dry run output:\n%s", out)
	}

	a, _, sent = testApp("")
	if err := a.run([]string{"print", "--config", cfg, "--pages", "1-4", pdf}); err != nil {
		t.Fatal(err)
	}
	if len(*sent) != 1 || (*sent)[0][1] != "BW" || (*sent)[0][5] != pdf {
		t.Errorf("sent %q", *sent)
	}

	a, _, sent = testApp("")
	a.sumatra = func(_ string, args []string) error {
		*sent = append(*sent, args)
		return errors.New("driver failed")
	}
	if err := a.run([]string{"print", pdf, "--config", cfg, "--colour", "2"}); err == nil || len(*sent) != 1 {
		t.Errorf("must stop at the first failed job: err %v, %d sent", err, len(*sent))
	}

	notPDF := filepath.Join(dir, "fake.pdf")
	if err := os.WriteFile(notPDF, []byte("hello"), 0o600); err != nil {
		t.Fatal(err)
	}
	for _, args := range [][]string{
		{pdf, "--pages", "1-11"}, {pdf, "--copies", "0"}, {pdf, "--sides", "both"},
		{pdf, "--colour", "x"}, {pdf, pdf}, {}, {notPDF}, {filepath.Join(dir, "a.docx")},
	} {
		a, _, sent := testApp("")
		if err := a.run(append([]string{"print", "--config", cfg}, args...)); err == nil || len(*sent) != 0 {
			t.Errorf("%q: err %v, sent %q", args, err, *sent)
		}
	}
}

func TestSetup(t *testing.T) {
	dir := t.TempDir()
	cfg, exe := filepath.Join(dir, "config.json"), filepath.Join(dir, "SumatraPDF.exe")
	if err := os.WriteFile(exe, nil, 0o600); err != nil {
		t.Fatal(err)
	}
	run := func(input string) error {
		a, _, _ := testApp(input)
		return a.run([]string{"setup", "--config", cfg, "--sumatra", exe})
	}
	for _, input := range []string{"", "9\n", "1\nyes\n2\nno\nno\n", "1\nyes\n2\nno\nyes\nno\n"} {
		if err := run(input); err == nil {
			t.Errorf("%q: accepted", input)
		}
		if _, err := os.Stat(cfg); err == nil {
			t.Fatalf("%q: saved without confirmation", input)
		}
	}
	if err := run("1\nyes\n2\nno\nyes\nyes\n"); err != nil {
		t.Fatal(err)
	}
	got, err := loadConfig(cfg)
	want := config{BlackAndWhite: printer{"BW", true}, Colour: printer{"COL", false}, SumatraPath: exe}
	if err != nil || got != want {
		t.Errorf("got %+v, %v", got, err)
	}
}
