// Browser Python has an in-memory filesystem. Read the data files in the
// selected folder before running a cell, without mounting the whole tree
// (which could include unrelated folders) or syncing memory back to disk.
export interface BrowserFS {
  mkdirTree(path: string): void;
  chdir(path: string): void;
  cwd(): string;
  analyzePath(path: string): { exists: boolean };
  unlink(path: string): void;
  writeFile(path: string, data: string | Uint8Array, opts?: { encoding: string }): void;
}

const ROOT = '/knuth-data';

export class DataFolder {
  private current: FileSystemDirectoryHandle | null = null;
  private files = new Map<string, File>();
  private home = '';

  private remove(fs: BrowserFS, name: string) {
    const path = ROOT + '/' + name;
    if (fs.analyzePath(path).exists) fs.unlink(path);
    this.files.delete(name);
  }

  async refresh(fs: BrowserFS, dir: FileSystemDirectoryHandle | null) {
    if (this.current !== dir) {
      for (const name of this.files.keys()) this.remove(fs, name);
      if (!this.current) this.home = fs.cwd();
      if (dir) fs.mkdirTree(ROOT);
      fs.chdir(dir ? ROOT : this.home);
      this.current = dir;
    }
    if (!dir) return;
    const missing = new Set(this.files.keys());
    for await (const entry of dir.values()) {
      const name = entry.name;
      if (entry.kind !== 'file' || !/\.(csv|tsv)$/i.test(name)) continue;
      const file = await (entry as FileSystemFileHandle).getFile();
      missing.delete(name);
      const previous = this.files.get(name);
      const path = ROOT + '/' + name;
      if (previous && previous.lastModified === file.lastModified &&
          previous.size === file.size && fs.analyzePath(path).exists) continue;
      fs.writeFile(path, new Uint8Array(await file.arrayBuffer()));
      this.files.set(name, file);
    }
    for (const name of missing) this.remove(fs, name);
  }
}
