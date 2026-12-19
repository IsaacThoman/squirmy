package supervisor

import (
	"io/fs"
	"path/filepath"

	"github.com/IsaacThoman/squirmy/apps/tray/internal/config"
)

// DiskUsage reports storage consumed by Squirmy's local data directories.
type DiskUsage struct {
	DatabaseBytes   int64 `json:"databaseBytes"`
	TranscodesBytes int64 `json:"transcodesBytes"`
	ArtworkBytes    int64 `json:"artworkBytes"`
	BackupsBytes    int64 `json:"backupsBytes"`
	TotalBytes      int64 `json:"totalBytes"`
}

// ComputeDiskUsage walks Squirmy's data subdirectories to compute byte totals.
func ComputeDiskUsage(paths config.Paths) DiskUsage {
	db := dirSize(paths.PGDataDir)
	transcodes := dirSize(filepath.Join(paths.ServerData, "transcodes"))
	artwork := dirSize(filepath.Join(paths.ServerData, "art")) + dirSize(filepath.Join(paths.ServerData, "assets"))
	backups := dirSize(paths.BackupsDir)
	return DiskUsage{
		DatabaseBytes:   db,
		TranscodesBytes: transcodes,
		ArtworkBytes:    artwork,
		BackupsBytes:    backups,
		TotalBytes:      db + transcodes + artwork + backups,
	}
}

func dirSize(root string) int64 {
	if root == "" {
		return 0
	}
	var total int64
	_ = filepath.WalkDir(root, func(_ string, d fs.DirEntry, err error) error {
		if err != nil || d == nil || d.IsDir() {
			return nil
		}
		info, err := d.Info()
		if err != nil {
			return nil
		}
		total += info.Size()
		return nil
	})
	return total
}
