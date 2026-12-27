package main

import (
	"fmt"
	"strings"
	"syscall"
	"unsafe"
)

// onlyInstance stops a second copy on this computer from taking the same server's jobs.
func onlyInstance(url string) (release func(), err error) {
	name, err := syscall.UTF16PtrFromString("PrintingAutomationAgent " + strings.ReplaceAll(url, `\`, "/"))
	if err != nil {
		return nil, err
	}
	createMutex := syscall.NewLazyDLL("kernel32.dll").NewProc("CreateMutexW")
	handle, _, callErr := createMutex.Call(0, 0, uintptr(unsafe.Pointer(name)))
	if handle == 0 {
		return nil, callErr
	}
	if callErr == syscall.ERROR_ALREADY_EXISTS {
		syscall.CloseHandle(syscall.Handle(handle))
		return nil, fmt.Errorf("the print program is already running")
	}
	return func() { syscall.CloseHandle(syscall.Handle(handle)) }, nil
}
