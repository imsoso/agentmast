import { CodexAppServer, CodexProcessStillRunningError } from './app-server.js';
import { OwnedThreads } from './owned-threads.js';

/** Internal process ownership only: this does not enable thread or turn control. */
export class ManagedProcess {
  private closing?: Promise<void>;
  private constructor(private readonly owned: OwnedThreads, private readonly server: CodexAppServer) {}

  static async start(stateDirectory: string, executable?: string): Promise<ManagedProcess> {
    const owned = new OwnedThreads(stateDirectory);
    try {
      const server = await CodexAppServer.start({ executable, codexHome: owned.codexHome });
      return new ManagedProcess(owned, server);
    } catch (error) {
      // A live child can still write this home; preserve the lock when in doubt.
      if (!(error instanceof CodexProcessStillRunningError)) owned.close();
      throw error;
    }
  }

  close(): Promise<void> {
    this.closing ??= this.stop();
    return this.closing;
  }

  private async stop(): Promise<void> {
    await this.server.shutdown();
    this.owned.close();
  }
}
