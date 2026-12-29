package main

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"time"
)

// testPrinter saves files instead of using paper.
const testPrinter = "Microsoft Print to PDF"

const maxPDF = 500 << 20

type serverJob struct {
	ID            int     `json:"id"`
	OrderID       int     `json:"orderId"`
	Pages         string  `json:"pages"`
	ColourPages   string  `json:"colourPages"`
	Copies        int     `json:"copies"`
	TwoSided      bool    `json:"twoSided"`
	Paper         string  `json:"paper"` // empty for normal A4
	BlackAndWhite printer `json:"blackAndWhite"`
	Colour        printer `json:"colour"`
}

type worker struct {
	app
	client    *http.Client
	url       string
	token     string
	sumatra   string
	testMode  bool
	outputDir string
}

// serve fetches paid jobs from the server and prints them, one at a time.
func (a app) serve(args []string) error {
	fs := a.flags("serve")
	envPath := fs.String("env", ".env", "file with AGENT_TOKEN and PRINT_MODE")
	url := fs.String("url", "http://localhost:8090", "address of the server")
	sumatra := fs.String("sumatra", "", "full path of SumatraPDF.exe")
	outputDir := fs.String("output-dir", "test-output", "folder for the pages in test mode")
	if extra, err := parseArgs(fs, args); err != nil {
		return err
	} else if len(extra) > 0 {
		return fmt.Errorf("unexpected argument %q", extra[0])
	}
	env, err := readEnv(*envPath)
	if err != nil {
		return err
	}
	if env["AGENT_TOKEN"] == "" {
		return fmt.Errorf("AGENT_TOKEN is missing in %s", *envPath)
	}
	testMode, err := isTestMode(env["PRINT_MODE"])
	if err != nil {
		return err
	}
	sumatraPath, err := filepath.Abs(*sumatra)
	if err != nil {
		return err
	}
	if info, err := os.Stat(sumatraPath); err != nil || info.IsDir() {
		return fmt.Errorf("SumatraPDF was not found at %s", sumatraPath)
	}
	output, err := filepath.Abs(*outputDir)
	if err != nil {
		return err
	}
	release, err := onlyInstance(*url)
	if err != nil {
		return err
	}
	defer release()

	w := worker{app: a, client: &http.Client{Timeout: 5 * time.Minute}, url: *url, token: env["AGENT_TOKEN"],
		sumatra: sumatraPath, testMode: testMode, outputDir: output}
	if testMode {
		fmt.Fprintf(a.out, "TEST MODE: pages are saved in %s. No paper is used.\n", output)
	} else {
		fmt.Fprintln(a.out, "REAL PRINTING: orders come out on paper.")
	}
	fmt.Fprintln(a.out, "Waiting for orders. Press Ctrl+C to stop.")
	online := true
	for {
		worked, err := w.next()
		if err != nil && online {
			fmt.Fprintln(a.out, "Cannot reach the server, trying again:", err)
		} else if err == nil && !online {
			fmt.Fprintln(a.out, "Connected again.")
		}
		online = err == nil
		if !worked {
			time.Sleep(2 * time.Second)
		}
	}
}

// isTestMode is true unless real printing is asked for in so many words.
func isTestMode(mode string) (bool, error) {
	switch mode {
	case "", "test":
		return true, nil
	case "real":
		return false, nil
	}
	return true, fmt.Errorf("PRINT_MODE must be test or real, not %q", mode)
}

func readEnv(path string) (map[string]string, error) {
	file, err := os.Open(path)
	if err != nil {
		return nil, err
	}
	defer file.Close()
	values := map[string]string{}
	lines := bufio.NewScanner(file)
	for lines.Scan() {
		line := strings.TrimSpace(strings.TrimPrefix(lines.Text(), "\ufeff"))
		if name, value, ok := strings.Cut(line, "="); ok && !strings.HasPrefix(line, "#") {
			values[strings.TrimSpace(name)] = strings.TrimSpace(value)
		}
	}
	return values, lines.Err()
}

// next handles at most one job. It returns whether there was one.
func (w worker) next() (bool, error) {
	installed, err := w.printers()
	if err != nil {
		return false, err
	}
	type reported struct {
		Name     string `json:"name"`
		Colour   string `json:"colour"`
		TwoSided string `json:"twoSided"`
	}
	list := []reported{}
	for _, p := range installed {
		list = append(list, reported{p.Name, p.Colour, p.TwoSided})
	}
	var claimed struct {
		Job *serverJob `json:"job"`
	}
	if err := w.call("claim", map[string]any{"testMode": w.testMode, "printers": list, "knowsPaper": true}, &claimed); err != nil {
		return false, err
	}
	if claimed.Job == nil {
		return false, nil
	}
	job := *claimed.Job
	fmt.Fprintf(w.out, "Order #%d: printing\n", job.OrderID)
	var problem *string
	if err := w.printJob(job); err != nil {
		text := err.Error()
		problem = &text
		fmt.Fprintf(w.out, "Order #%d: on hold: %s\n", job.OrderID, text)
	} else {
		fmt.Fprintf(w.out, "Order #%d: done\n", job.OrderID)
	}
	// The result must arrive: without it the server holds the order as interrupted.
	for attempt := 1; ; attempt++ {
		err := w.call(fmt.Sprintf("jobs/%d/result", job.ID), map[string]any{"problem": problem}, nil)
		var refused refusedError
		if err == nil || errors.As(err, &refused) || attempt == 60 {
			return true, err
		}
		time.Sleep(5 * time.Second)
	}
}

func (w worker) printJob(job serverJob) error {
	dir, err := os.MkdirTemp("", "print-agent-")
	if err != nil {
		return err
	}
	defer os.RemoveAll(dir) // student files do not stay on this computer
	pdf := filepath.Join(dir, fmt.Sprintf("order-%d.pdf", job.OrderID))
	if err := w.download(job.ID, pdf); err != nil {
		return fmt.Errorf("the file could not be fetched: %w", err)
	}
	count, err := countPages(pdf)
	if err != nil {
		return err
	}
	if _, known := paperKinds[job.Paper]; job.Paper != "" && !known {
		return fmt.Errorf("the print program does not know the paper size %q. Nothing was printed", job.Paper)
	}
	req := request{copies: job.Copies, duplex: job.TwoSided, paper: job.Paper}
	if req.pages, err = parsePages(job.Pages, count); err != nil {
		return err
	}
	if job.ColourPages != "" {
		if req.colour, err = parsePages(job.ColourPages, count); err != nil {
			return err
		}
	}
	p, err := makePlan(config{BlackAndWhite: job.BlackAndWhite, Colour: job.Colour}, req)
	if err != nil {
		return err
	}
	// Checked in test mode too, so a missing printer shows up there as well.
	if err := w.checkInstalled(p.jobs); err != nil {
		return err
	}
	output := ""
	if w.testMode {
		output = filepath.Join(w.outputDir, fmt.Sprintf("order-%d-print-%d", job.OrderID, job.ID))
		for i := range p.jobs {
			p.jobs[i].printer.Name = testPrinter
		}
		if err := w.checkInstalled(p.jobs); err != nil {
			return err
		}
	}
	return w.sendJobs(w.sumatra, pdf, p.jobs, output)
}

// refusedError means the server answered and said no, so a retry is pointless.
type refusedError string

func (e refusedError) Error() string { return string(e) }

func (w worker) request(method, path string, body io.Reader) (*http.Response, error) {
	req, err := http.NewRequestWithContext(context.Background(), method, w.url+"/api/agent/"+path, body)
	if err != nil {
		return nil, err
	}
	req.Header.Set("Authorization", "Bearer "+w.token)
	response, err := w.client.Do(req)
	if err != nil {
		return nil, err
	}
	if response.StatusCode == http.StatusOK {
		return response, nil
	}
	defer response.Body.Close()
	var answer struct{ Error string }
	_ = json.NewDecoder(io.LimitReader(response.Body, 10_000)).Decode(&answer)
	if response.StatusCode < 500 {
		return nil, refusedError(fmt.Sprintf("the server refused (%d): %s", response.StatusCode, answer.Error))
	}
	return nil, fmt.Errorf("server error %d: %s", response.StatusCode, answer.Error)
}

func (w worker) call(path string, body, result any) error {
	data, err := json.Marshal(body)
	if err != nil {
		return err
	}
	response, err := w.request(http.MethodPost, path, bytes.NewReader(data))
	if err != nil {
		return err
	}
	defer response.Body.Close()
	if result == nil {
		return nil
	}
	return json.NewDecoder(response.Body).Decode(result)
}

func (w worker) download(jobID int, path string) error {
	response, err := w.request(http.MethodGet, fmt.Sprintf("jobs/%d/file", jobID), nil)
	if err != nil {
		return err
	}
	defer response.Body.Close()
	file, err := os.OpenFile(path, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0o600)
	if err != nil {
		return err
	}
	size, err := io.Copy(file, io.LimitReader(response.Body, maxPDF+1))
	if closeErr := file.Close(); err == nil {
		err = closeErr
	}
	if err == nil && size > maxPDF {
		err = fmt.Errorf("it is too big")
	}
	return err
}
