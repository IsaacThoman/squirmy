package browser

// OpenURL opens an HTTP(S) URL in the user's default web browser.
func OpenURL(target string) error {
	return openURLPlatform(target)
}

// OpenFolder reveals a directory in the native OS file manager.
func OpenFolder(dir string) error {
	return openFolderPlatform(dir)
}
