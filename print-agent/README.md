# print-agent

A small Windows program that prints PDFs on a shop's black-and-white and colour
printers. It runs directly on Windows, because a Docker container cannot reach
Windows printers. It uses SumatraPDF, unmodified, as a separate program.

## Build

With Docker running, from this folder in PowerShell (Go does not need to be installed):

```powershell
docker run --rm -v "${PWD}:/src" -w /src -e GOOS=windows -e CGO_ENABLED=0 golang:1.27 go build -trimpath -ldflags "-s -w" -o print-agent.exe .
```

## Set up

1. Get the portable version of SumatraPDF from
   https://www.sumatrapdfreader.org/download-free-pdf-viewer and unzip it into
   the project's `tools` folder.
2. Run `.\print-agent.exe printers` to see the printers.
3. Run `.\print-agent.exe setup` and answer the questions. Answer from what you
   have seen the printer do. What Windows reports can be wrong.

The answers are saved in `config.json` beside the program.

## Print

```powershell
.\print-agent.exe print notes.pdf --pages 1-10 --colour 3,7-8 --copies 2 --sides double --dry-run
```

`--dry-run` shows the jobs without printing. Remove it to print.

- No colour pages: everything goes to the black-and-white printer.
- Some colour pages: everything goes to the colour printer, in page order.
- `--split`: colour sheets go to the colour printer and the rest to the
  black-and-white printer. Someone must put the sheets back in order.
- `--output-dir FOLDER`: saves files instead of using paper. Use it only with
  a printer such as Microsoft Print to PDF.

## Print orders from the server

`print-agent serve` fetches paid orders and prints them one at a time.
`start.ps1` in the main folder starts it for you. The printers come from the
dashboard's Settings, not from `config.json`.

`PRINT_MODE` in `.env` decides what happens:

- `test` (the default): pages are saved in `test-output`. No paper is used.
- `real`: pages come out of the chosen printers.

For a paper size such as A3, the program first asks Windows if the printer has
that size. If not, nothing prints and the order goes on hold. SumatraPDF then gets
`paper=A3,fit`. Normal A4 orders name no size, so the printer uses its usual one.

If the program stops in the middle of an order, the order goes on hold. It is
not printed again by itself, because some pages may already be on paper.

## Limits

- SumatraPDF sets colour for a whole job, not for one page. A mixed document is
  sent as several jobs, one after another. Another person's job can land between
  them, so keep the printer free until all have printed.
- SumatraPDF only asks the printer for black and white, and some printer drivers
  ignore that. The server therefore removes the colour from those pages first.
  The `print` command here does not.
- Two-sided: both sides of a sheet are in the same job. If one side is colour,
  the other is printed in colour mode too. The program tells you which pages.
- Copies of a mixed document are sent one full set at a time, so each set comes
  out in order.
- "Sent" means Windows accepted the job. The program cannot see a paper jam or
  an empty tray that happens later.

## Test

Build the tests, then run them on Windows. The second command also prints to
files through Microsoft Print to PDF. It never uses paper.

```powershell
docker run --rm -v "${PWD}:/src" -w /src -e GOOS=windows -e CGO_ENABLED=0 golang:1.27 go test -c -o print-agent.test.exe .
$env:PRINT_AGENT_SUMATRA = "C:\full\path\to\SumatraPDF.exe"; .\print-agent.test.exe
```
