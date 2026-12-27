package main

import (
	"fmt"
	"strings"
	"syscall"
	"unsafe"
)

// installedPrinter is what Windows reports. Drivers can be wrong about features.
type installedPrinter struct {
	Name, Driver, Port       string
	Colour, TwoSided, Status string
}

var (
	winspool               = syscall.NewLazyDLL("winspool.drv")
	procEnumPrinters       = winspool.NewProc("EnumPrintersW")
	procDeviceCapabilities = winspool.NewProc("DeviceCapabilitiesW")
)

const (
	enumLocal       = 0x2
	enumConnections = 0x4
	dcDuplex        = 7
	dcColorDevice   = 32
	attrWorkOffline = 0x400
)

// printerInfo2 is PRINTER_INFO_2W.
type printerInfo2 struct {
	serverName, printerName, shareName, portName, driverName *uint16
	comment, location                                        *uint16
	devMode                                                  uintptr
	sepFile, printProcessor, datatype, parameters            *uint16
	securityDescriptor                                       uintptr
	attributes, priority, defaultPriority                    uint32
	startTime, untilTime, status, jobs, averagePPM           uint32
}

func listPrinters() ([]installedPrinter, error) {
	var needed, count uint32
	var buffer []byte
	for attempt := 0; ; attempt++ {
		var start uintptr
		if len(buffer) > 0 {
			start = uintptr(unsafe.Pointer(&buffer[0]))
		}
		ok, _, err := procEnumPrinters.Call(enumLocal|enumConnections, 0, 2, start, uintptr(len(buffer)),
			uintptr(unsafe.Pointer(&needed)), uintptr(unsafe.Pointer(&count)))
		if ok != 0 {
			break
		}
		if err != syscall.ERROR_INSUFFICIENT_BUFFER || attempt == 5 {
			return nil, fmt.Errorf("Windows could not list the printers: %w", err)
		}
		buffer = make([]byte, needed)
	}
	if count == 0 {
		return nil, nil
	}
	var printers []installedPrinter
	for _, info := range unsafe.Slice((*printerInfo2)(unsafe.Pointer(&buffer[0])), count) {
		printers = append(printers, installedPrinter{
			Name:     utf16Text(info.printerName),
			Driver:   utf16Text(info.driverName),
			Port:     utf16Text(info.portName),
			Colour:   capability(info.printerName, info.portName, dcColorDevice),
			TwoSided: capability(info.printerName, info.portName, dcDuplex),
			Status:   statusText(info.status, info.attributes),
		})
	}
	return printers, nil
}

func capability(name, port *uint16, which uintptr) string {
	result, _, _ := procDeviceCapabilities.Call(uintptr(unsafe.Pointer(name)), uintptr(unsafe.Pointer(port)), which, 0, 0)
	switch int32(result) {
	case 1:
		return "yes"
	case 0:
		return "no"
	}
	return "unknown"
}

func statusText(status, attributes uint32) string {
	var words []string
	if attributes&attrWorkOffline != 0 {
		words = append(words, "set to work offline")
	}
	for _, s := range []struct {
		bit  uint32
		text string
	}{
		{0x1, "paused"}, {0x2, "error"}, {0x8, "paper jam"}, {0x10, "out of paper"}, {0x40, "paper problem"},
		{0x80, "offline"}, {0x200, "busy"}, {0x400, "printing"}, {0x1000, "not available"},
		{0x20000, "toner low"}, {0x40000, "no toner"}, {0x100000, "needs attention"}, {0x400000, "door open"},
	} {
		if status&s.bit != 0 {
			words = append(words, s.text)
		}
	}
	if len(words) == 0 {
		if status != 0 {
			return fmt.Sprintf("other (0x%x)", status)
		}
		return "ready"
	}
	return strings.Join(words, ", ")
}

func utf16Text(p *uint16) string {
	if p == nil {
		return ""
	}
	length := 0
	for ptr := p; *ptr != 0; ptr = (*uint16)(unsafe.Add(unsafe.Pointer(ptr), 2)) {
		length++
	}
	return syscall.UTF16ToString(unsafe.Slice(p, length))
}
