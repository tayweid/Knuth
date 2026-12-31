// Desktop history brackets writes performed by either backend. The shell
// reads the actual files, including notebook JSON and binary figure output.
import type { Shell, ShellMessage } from './shell.ts';

interface Members {
  document: string;
  courseCopy: boolean;
  paths: string[];
}

export class NotebookHistory {
  enabled = false;
  private pending: Promise<void> = Promise.resolve();

  constructor(private shell: Shell | null, private message: (text: string) => void) {}

  // In particular a save of a notebook and the debounced write of its
  // figures must not capture the half-written state of one another.
  private ordered<T>(work: () => Promise<T>): Promise<T> {
    const result = this.pending.then(work);
    this.pending = result.then(() => {}, () => {});
    return result;
  }

  opened(document: string | null, members: () => Promise<Members>): Promise<void> {
    const host = this.shell;
    if (!host) return Promise.resolve();
    return this.ordered(async () => {
      const reply = await host.request<{ path: string | null; trackChanges?: boolean | string }>({ type: 'document', path: document });
      this.enabled = reply?.trackChanges === true || reply?.trackChanges === 'knuth';
      if (!document || !this.enabled) return;
      if (reply?.path !== document) {
        this.message('Track Changes could not identify the open document.');
        return;
      }
      const response = await host.request<{ error?: string }>({ type: 'knuthTrack', action: 'members', ...await members() });
      if (response?.error) this.message(`Track Changes: ${response.error}`);
    });
  }

  write<T extends { error?: string }>(
    members: (result?: T) => Promise<Members>,
    reason: string,
    write: () => Promise<T | null>,
  ): Promise<T | null> {
    const host = this.shell;
    if (!host) return write();
    return this.ordered(async () => {
      if (!this.enabled) return write();
      let token: string | undefined;
      let context: Members | undefined;
      let issue: string | undefined;
      try {
        context = await members();
        const started = await host.request<{ token?: string; error?: string }>({ type: 'knuthTrack', action: 'begin', ...context });
        token = started?.token;
        if (!token) issue = started?.error || 'The shell did not start a checkpoint.';
      } catch (error) {
        issue = String(error);
      }
      let result: T | null = null;
      try {
        result = await write();
        return result;
      } finally {
        if (token && context) {
          let done: ShellMessage = { type: 'knuthTrack', action: 'cancel', document: context.document, token };
          try {
            if (result && !result.error) done = { type: 'knuthTrack', action: 'finish', ...await members(result), token, reason };
          } catch (error) {
            issue = String(error);
          }
          const reply = await host.request<{ ok?: boolean; error?: string }>(done);
          if (!reply?.ok) issue = reply?.error || 'The shell did not confirm the checkpoint.';
        }
        if (issue) this.message(`Track Changes could not record this version — ${issue}`);
      }
    });
  }
}
