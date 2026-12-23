// Pyodide runs against a private in-memory working directory. Import only
// datasets and our own outputs, and copy changed regular files back after
// a successful cell. Never mirror a Python unlink onto the student's disk.
export interface BrowserFS {
  mkdirTree(path: string): void;
  chdir(path: string): void;
  cwd(): string;
  readdir(path: string): string[];
  lstat(path: string): { mode: number; size: number; ino: number; mtime: Date };
  isDir(mode: number): boolean;
  isFile(mode: number): boolean;
  rmdir(path: string): void;
  unlink(path: string): void;
  readFile(path: string): Uint8Array<ArrayBuffer>;
  writeFile(path: string, data: string | Uint8Array, opts?: { encoding: string }): void;
}

const ROOT = '/knuth-data';
const skip = (name: string) => name.startsWith('.') || ['__pycache__', 'node_modules'].includes(name);
const sameFile = (a: File, b: File) => a.lastModified === b.lastModified && a.size === b.size;

function stamp(stat: ReturnType<BrowserFS['lstat']>) {
  return `${stat.ino}:${stat.size}:${stat.mtime.getTime()}`;
}

// lstat keeps links out of both the traversal and the writes. Map order
// puts directories before children when creating, and last when clearing.
function tree(fs: BrowserFS) {
  const entries = new Map<string, string | null>();
  function visit(prefix: string) {
    const path = ROOT + '/' + prefix;
    for (const name of fs.readdir(path)) {
      if (name === '.' || name === '..') continue;
      const stat = fs.lstat(path + name);
      const key = prefix + name;
      if (fs.isDir(stat.mode)) {
        entries.set(key, null);
        visit(key + '/');
      } else if (fs.isFile(stat.mode)) {
        entries.set(key, stamp(stat));
      } else {
        fs.unlink(path + name);
      }
    }
  }
  visit('');
  return entries;
}

interface Tracked { file: File; stamp: string }

export class DataFolder {
  private current: FileSystemDirectoryHandle | null = null;
  private files = new Map<string, Tracked>();
  private folders = new Map<string, FileSystemDirectoryHandle>();
  private home = '';

  async refresh(fs: BrowserFS, dir: FileSystemDirectoryHandle | null) {
    if (!dir && !this.current) return;
    if (!this.current) this.home = fs.cwd();
    fs.mkdirTree(ROOT);
    if (!fs.isDir(fs.lstat(ROOT).mode)) throw new Error('The Python working folder was replaced.');
    const memory = tree(fs);
    if (this.current !== dir) {
      fs.chdir(dir ? ROOT : this.home);
      this.files.clear();
      this.current = dir;
    }

    // Collect a complete listing before changing the working tree. Keep
    // empty directories too, so to_csv("results/week1.csv") works directly.
    const disk = new Map<string, File>();
    const folders = new Map<string, FileSystemDirectoryHandle>();
    const visit = async (folder: FileSystemDirectoryHandle, prefix: string) => {
      folders.set(prefix, folder);
      for await (const entry of folder.values()) {
        if (skip(entry.name)) continue;
        const key = prefix ? prefix + '/' + entry.name : entry.name;
        if (entry.kind === 'directory') {
          await visit(entry as FileSystemDirectoryHandle, key);
        } else if (/\.(csv|tsv)$/i.test(key) || this.files.has(key)) {
          disk.set(key, await (entry as FileSystemFileHandle).getFile());
        }
      }
    };
    if (dir) await visit(dir, '');
    for (const [key, value] of [...memory].reverse()) {
      const path = ROOT + '/' + key;
      if (value === null) {
        if (!folders.has(key)) {
          if (fs.cwd() === path) fs.chdir(ROOT);
          fs.rmdir(path);
        }
      } else if (!disk.has(key)) {
        fs.unlink(path);
      }
    }
    this.folders = folders;
    for (const key of folders.keys()) {
      if (key && memory.get(key) !== null) fs.mkdirTree(ROOT + '/' + key);
    }
    const tracked = new Map<string, Tracked>();
    for (const [key, file] of disk) {
      const previous = this.files.get(key);
      if (previous && sameFile(file, previous.file) && memory.get(key) === previous.stamp) {
        tracked.set(key, previous);
        continue;
      }
      const path = ROOT + '/' + key;
      fs.writeFile(path, new Uint8Array(await file.arrayBuffer()));
      tracked.set(key, { file, stamp: stamp(fs.lstat(path)) });
    }
    this.files = tracked;
  }

  async save(fs: BrowserFS) {
    if (!this.current) return;
    if (!fs.isDir(fs.lstat(ROOT).mode)) throw new Error('The Python working folder was replaced.');
    for (const [key, value] of tree(fs)) {
      const previous = this.files.get(key);
      if (previous?.stamp === value) continue;
      const slash = key.lastIndexOf('/');
      const folder = this.folders.get(key.substring(0, slash));
      const name = key.slice(slash + 1);
      if (!folder || skip(name)) continue;
      try {
        if (value === null) {
          if (!this.folders.has(key)) this.folders.set(key, await folder.getDirectoryHandle(name, { create: true }));
          continue;
        }
        const existing = await folder.getFileHandle(name).catch((error: DOMException) => {
          if (error.name !== 'NotFoundError') throw error;
          return null;
        });
        if (existing && !previous) throw new Error('A file with this name already exists. Choose a different filename.');
        if (previous && (!existing || !sameFile(previous.file, await existing.getFile()))) {
          throw new Error('The file changed on disk. Run the cell again to use the new version.');
        }
        const handle = existing ?? await folder.getFileHandle(name, { create: true });
        const writable = await handle.createWritable();
        await writable.write(fs.readFile(ROOT + '/' + key));
        await writable.close();
        this.files.set(key, { file: await handle.getFile(), stamp: value });
      } catch (error) {
        throw new Error(`${key}: ${error instanceof Error ? error.message : error}`);
      }
    }
  }
}
