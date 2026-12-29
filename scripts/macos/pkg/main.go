// Cross-build macOS installers without creating NTFS symlinks or losing mode bits.
package main

import (
	"archive/zip"
	"bytes"
	"compress/gzip"
	"fmt"
	"io"
	"os"
	"path"
	"path/filepath"
	"sort"
	"strings"
	"time"

	"github.com/deploymenttheory/go-macos-pkg/pkg/bom"
	"github.com/deploymenttheory/go-macos-pkg/pkg/cpio"
	"github.com/deploymenttheory/go-macos-pkg/pkg/flatpkg"
	"github.com/deploymenttheory/go-macos-pkg/pkg/xar"
)

const bundle = "com.dbsail.workbench"
const identifier = bundle + ".pkg"

func must(err error) {
	if err != nil {
		panic(err)
	}
}

func require(ok bool, detail string) {
	if !ok {
		panic(detail)
	}
}

// Read directly from the mode-preserving archive. The 14 relative framework
// links never have to be created on a Windows file system.
func component(stage, archive, version string) string {
	z, err := zip.OpenReader(archive)
	must(err)
	defer z.Close()
	entries := map[string]*zip.File{".": nil}
	for _, f := range z.File {
		key := strings.TrimSuffix(f.Name, "/")
		if !strings.HasPrefix(key, "DBSail.app/") {
			continue
		}
		require(path.Clean(key) == key && !strings.Contains(key, "\\"), key)
		_, seen := entries[key]
		require(!seen, key)
		entries[key] = f
		for dir := path.Dir(key); dir != "."; dir = path.Dir(dir) {
			if _, ok := entries[dir]; !ok {
				entries[dir] = nil
			}
		}
	}
	keys := make([]string, 0, len(entries))
	children := map[string]uint32{}
	for name := range entries {
		keys = append(keys, name)
		if name != "." {
			children[path.Dir(name)]++
		}
	}
	sort.Strings(keys)
	payload, err := os.Create(filepath.Join(stage, "payload.cpio.gz"))
	must(err)
	defer payload.Close()
	gz := gzip.NewWriter(payload)
	writer := cpio.NewWriter(gz)
	bill := bom.NewBuilder()
	now := time.Now()
	var total int64
	for i, name := range keys {
		f := entries[name]
		rel := "./" + name
		if name == "." {
			rel = "."
		}
		h := cpio.Header{Name: rel, Inode: uint64(i + 1), ModTime: now, Mode: cpio.ModeDir | 0755, NLink: children[name] + 2}
		b := bom.Entry{Path: rel, Architecture: 15, ModTime: now, Type: bom.TypeDirectory}
		if f != nil && !f.FileInfo().IsDir() {
			h.NLink = 1
			h.Size = int64(f.UncompressedSize64)
			total += h.Size
			if f.Mode()&os.ModeSymlink != 0 {
				b.Type = bom.TypeLink
				h.Mode = cpio.ModeSymlink | 0755
			} else {
				b.Type = bom.TypeFile
				h.Mode = cpio.ModeRegular | uint32(f.Mode().Perm())
			}
		}
		must(writer.WriteHeader(&h))
		b.Size = h.Size
		b.Mode = uint16(h.Mode)
		if !h.IsDir() {
			input, err := f.Open()
			must(err)
			sum := bom.NewCksum()
			var link bytes.Buffer
			dst := io.MultiWriter(writer, sum)
			if h.IsSymlink() {
				dst = io.MultiWriter(dst, &link)
			}
			n, err := io.Copy(dst, input)
			must(err)
			must(input.Close())
			require(n == h.Size, name)
			b.Checksum = sum.Sum32()
			if h.IsSymlink() {
				b.LinkTarget = link.String()
				require(!path.IsAbs(b.LinkTarget) && strings.HasPrefix(path.Join(path.Dir(name), b.LinkTarget), "DBSail.app/Contents/Frameworks/"), name)
			}
		}
		must(bill.Add(b))
	}
	must(writer.Close())
	must(gz.Close())
	_, err = payload.Seek(0, io.SeekStart)
	must(err)
	var meta bytes.Buffer
	must(bill.Build(&meta))
	ref := &flatpkg.BundleRefs{Bundles: []flatpkg.BundleRef{{ID: bundle}}}
	info := flatpkg.PackageInfo{
		FormatVersion: 2, Identifier: identifier, Version: version, Auth: "root", MinimumSystemVersion: "13.0",
		InstallLocation: "/Applications", PostinstallAction: "none",
		Relocatable: flatpkg.BoolPtr(false), OverwritePermissions: flatpkg.BoolPtr(false),
		Payload:       &flatpkg.Payload{NumberOfFiles: len(keys), InstallKBytes: int((total + 1023) / 1024)},
		Bundles:       []flatpkg.Bundle{{Path: "./DBSail.app", ID: bundle, CFBundleIdentifier: bundle, CFBundleShortVersionString: version, CFBundleVersion: version}},
		BundleVersion: &flatpkg.BundleList{Bundles: []flatpkg.Bundle{{ID: bundle}}},
		UpgradeBundle: ref, StrictIdentifier: ref, UpdateBundle: &flatpkg.BundleRefs{}, AtomicUpdateBundle: &flatpkg.BundleRefs{}, Relocate: &flatpkg.BundleRefs{},
	}
	xml, err := info.Marshal()
	must(err)
	out := filepath.Join(stage, "DBSail.pkg")
	file, err := os.Create(out)
	must(err)
	defer file.Close()
	w, err := xar.NewWriter(file, xar.WriterOptions{ChecksumAlg: xar.ChecksumSHA256, CreationTime: now, TempDir: stage})
	must(err)
	head := xar.FileHeader{Mode: 0644, User: "root", Group: "wheel", ModTime: now, ATime: now, CTime: now}
	must(w.AddFile("Bom", head, xar.EncodingGzip, &meta))
	must(w.AddFile("Payload", head, xar.EncodingNone, payload))
	must(w.AddFile("PackageInfo", head, xar.EncodingGzip, bytes.NewReader(xml)))
	must(w.Close())
	return out
}

func build(stage, archive, output, version, distribution string) {
	pkg := component(stage, archive, version)
	definition, err := os.ReadFile(distribution)
	must(err)
	file, err := os.Create(output)
	must(err)
	defer file.Close()
	_, err = flatpkg.BuildProduct(flatpkg.ProductOptions{Packages: []string{pkg}, Distribution: definition, TempDir: stage}, file)
	must(err)
}

// Reconstruct a read-only test archive for the shared Electron, signing and
// link validation. Every path, permission and body must agree with the BOM.
func verify(source, archive, version, arch string) {
	pkg, err := flatpkg.Open(source)
	must(err)
	defer pkg.Close()
	require(len(pkg.Components) == 1 && pkg.Distribution != nil && pkg.Distribution.Options != nil && pkg.Distribution.Options.HostArchitectures == arch, "distribution")
	c := pkg.Components[0]
	info := c.Info
	require(info.Identifier == identifier && info.Version == version && info.InstallLocation == "/Applications" && info.Scripts == nil, "package identity")
	require(len(info.Bundles) == 1 && info.Bundles[0].ID == bundle && info.Bundles[0].CFBundleVersion == version && info.UpgradeBundle != nil && len(info.UpgradeBundle.Bundles) == 1 && info.UpgradeBundle.Bundles[0].ID == bundle, "upgrade configuration")
	bill, err := c.Bom()
	must(err)
	entries, err := bill.Paths()
	must(err)
	remaining := map[string]bom.Entry{}
	for _, b := range entries {
		remaining[b.Path] = b
	}
	require(info.Payload != nil && len(remaining) == info.Payload.NumberOfFiles, "bill of materials")
	payload, _, closer, err := c.OpenPayloadCPIO()
	must(err)
	defer closer.Close()
	file, err := os.Create(archive)
	must(err)
	defer file.Close()
	out := zip.NewWriter(file)
	for {
		header, err := payload.Next()
		if err == io.EOF {
			break
		}
		must(err)
		entry, ok := remaining[header.Name]
		require(ok && entry.Mode == uint16(header.Mode) && header.UID == 0 && header.GID == 0, header.Name)
		delete(remaining, header.Name)
		if header.Name == "." {
			continue
		}
		name := strings.TrimPrefix(header.Name, "./")
		require(path.Clean(name) == name && (name == "DBSail.app" || strings.HasPrefix(name, "DBSail.app/")), name)
		mode := os.FileMode(header.Mode & 0777)
		if header.IsDir() {
			mode |= os.ModeDir
			name += "/"
		} else if header.IsSymlink() {
			mode |= os.ModeSymlink
		} else {
			require(header.IsRegular(), name)
		}
		fh := &zip.FileHeader{Name: name, Method: zip.Store}
		fh.SetMode(mode)
		dst, err := out.CreateHeader(fh)
		must(err)
		if !header.IsDir() {
			hasher := bom.NewCksum()
			n, err := io.Copy(io.MultiWriter(dst, hasher), payload)
			must(err)
			require(n == entry.Size && entry.Checksum == hasher.Sum32(), name)
		}
	}
	require(len(remaining) == 0, "missing payload entries")
	must(out.Close())
	fmt.Printf("Verified macOS package, %s, %d BOM entries\n", arch, len(entries))
}

func main() {
	args := os.Args[1:]
	switch {
	case len(args) == 6 && args[0] == "pack":
		build(args[1], args[2], args[3], args[4], args[5])
	case len(args) == 5 && args[0] == "verify":
		verify(args[1], args[2], args[3], args[4])
	default:
		panic("expected pack or verify")
	}
}
