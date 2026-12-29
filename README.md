# PrintingAutomation

Takes print orders for a college print shop, works out the price, and prints
them once they are paid. Everything runs on one Windows computer.

![The orders screen](docs/design/built/Orders.png)

## Start

You need Docker Desktop, open and running. The first time, also download the
64-bit portable zip of SumatraPDF from
https://www.sumatrapdfreader.org/download-free-pdf-viewer and unzip it into
`tools\SumatraPDF`.

Then run this in the project folder:

```powershell
powershell -ExecutionPolicy Bypass -File .\start.ps1
```

Open http://localhost:8090. Keep the PowerShell window open: it runs the print
program. The first start takes several minutes.

To stop, press Ctrl+C in that window, then run `docker compose down`. Orders are
kept. `docker compose down -v` also deletes all orders and files.

## First use

1. Open Settings. Choose the printers, check the prices and add your UPI QR.
2. Press "Add an order", choose a file and click the pages that need colour.
   A customer at the counter does not need a name. If they pay at once, press
   "Paid, print now".
3. When a student pays later, press "Mark paid and print".
4. When the student collects it, press "Hand over". It then
   moves to Today.

Click an order to see its pages, price and other actions. Today shows the money
received and the orders handed over. Settings also has a light and a dark look,
under Appearance. Each computer remembers its own choice.

"Student messages" shows what a student will see on WhatsApp, which is not
connected yet. Send a file as the student. The shop answers with the page count,
the pages that have colour and the prices, and the student taps: colour, copies,
sides, yes, and how to pay. Only after "Customize" does the student type, for
example "1 to 3 colour, rest black, 2 copies" or "print all the pages, front page
in colour". If the shop does not understand a word, it says so and changes
nothing. The shop also answers questions about the order, prices, opening hours
and address, with the details from Settings. Other typed messages change nothing.
An order made there is a real order.

When an order is printed, check the paper and press "Ready, tell student". Only
then does the student read that it is ready, for now in the test chat only.

**Test mode is on at first.** Finished pages are saved in `test-output` and no
paper is used. To print on paper, change `PRINT_MODE=test` to `PRINT_MODE=real`
in `.env` and start again.

## Other papers

Normal A4 is always there. Add others in Settings, under Papers, such as A3,
glossy photo paper or thick card, each with its own prices. Then you can choose
the paper in "Add an order", and students are asked "Which paper?". For paper
that a student brings, choose "Other paper" in "Add an order".

An order on another paper waits until you put that paper in the printer and press
"Paper is in, print". The next normal order on that printer then waits too, until
you press "Normal A4 is in, print". So nothing prints on the wrong paper. The
other printer goes on meanwhile. Take out the paper only when the printer has
stopped: the program knows when Windows has the pages, not when they are printed.

A page is made larger or smaller to fill A3, A5, Letter or Legal paper. The
printer must be able to take that size. If Windows says it cannot, the order goes
on hold and nothing prints.

## Rules

- Rs 2 for a black-and-white page and Rs 10 for a colour page, times copies. You
  can change this in Settings. Existing orders keep their price.
- An order prints only after you mark it paid. The program does not check the
  payment itself.
- A trusted student's order up to Rs 100 prints first and is paid at collection.
- A failed print goes on hold and shows the reason.
- Files are deleted a day after collection or cancelling.

## Not ready for the internet

There is no login, so the dashboard only answers on this computer. Do not open
the port to others before a login is added.

## Parts

- `server`: orders, prices and the dashboard. Student files are opened in a
  separate container without internet.
- `docs/design`: the approved look of the dashboard. `docs/design/built` shows the
  real one, with made-up names.
- `print-agent`: the Windows print program. See [its README](print-agent/README.md).

## Test

```powershell
docker build -t printingautomation-server-test --target test server; docker run --rm --init printingautomation-server-test
```

`server/e2e/e2e.ts` checks the whole running system. The comment at its top says how.
