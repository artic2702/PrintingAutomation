package main

import (
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"os"
)

// printer holds what the shop confirmed, not what the driver claims.
type printer struct {
	Name     string `json:"name"`
	TwoSided bool   `json:"twoSided"`
}

type config struct {
	BlackAndWhite printer `json:"blackAndWhite"`
	Colour        printer `json:"colour"`
	SumatraPath   string  `json:"sumatraPath"`
}

func loadConfig(path string) (config, error) {
	var cfg config
	data, err := os.ReadFile(path)
	if errors.Is(err, fs.ErrNotExist) {
		return cfg, fmt.Errorf("no printer setup found at %s: run \"print-agent setup\" first", path)
	}
	if err != nil {
		return cfg, err
	}
	if err := json.Unmarshal(data, &cfg); err != nil {
		return cfg, fmt.Errorf("the setup file %s is damaged (%v): run setup again", path, err)
	}
	if cfg.BlackAndWhite.Name == "" || cfg.Colour.Name == "" || cfg.SumatraPath == "" {
		return cfg, fmt.Errorf("the setup file %s is incomplete: run setup again", path)
	}
	return cfg, nil
}

func saveConfig(path string, cfg config) error {
	data, err := json.MarshalIndent(cfg, "", "  ")
	if err != nil {
		return err
	}
	// Write beside, then rename, so a crash cannot leave a half-written file.
	temp := path + ".new"
	if err := os.WriteFile(temp, append(data, '\n'), 0o600); err != nil {
		return err
	}
	return os.Rename(temp, path)
}
